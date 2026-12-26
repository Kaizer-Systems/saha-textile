import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { AdminOrderDetail, Order, RupeeOrderWrite } from '@saha-textile/contracts';
import {
	CouponUsedUpError,
	orderInRupees,
	placesOf,
	rupeeOrderRefusal,
	type AdminOrderRepository,
	type CouponRepository,
	type OrderPaymentRepository,
	type PaymentRequestRepository,
	type RupeeOrderRefusal,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import {
	ADMIN_ORDER_REPOSITORY,
	COUPON_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
} from '../infra/tokens';
import { keepsStock } from '../orders/order-tree';
import { DocumentNumbersService, isOrderNumberClash } from '../orders-setup/document-numbers.service';
import {
	AdminOrdersService,
	historyEntry,
	linesSummary,
	metaOf,
	refuseOutside,
	type Actor,
} from './admin-orders.service';
import { letCouponUsesGo, takeCouponUses } from './coupon-uses';
import { OrderStock } from './order-stock';
import { PaymentRequestsService } from './payment-requests.service';

/** Core's reasons as refusals; the admin has its own words for each code (`ord_rupees_problem_…`). */
const REFUSED = {
	alreadyRupees: ['order_in_rupees', 'This order is already in rupees'],
	notWaiting: ['order_not_waiting', 'This order is no longer waiting for its payment'],
	giftCards: ['order_has_gift_cards', 'This order has gift cards on it; cancel it and make a new one'],
	moneyOnIt: ['order_has_money', 'Money has come in on this order; use Cancel and refund'],
} as const satisfies Record<RupeeOrderRefusal, readonly [code: string, message: string]>;

/**
 * "Switch to ₹" (owner, 25 Dec 2026: "Cancel it and make a new ₹ order"): an unpaid order in another currency is
 * cancelled and made again in rupees, as the shop does when a shopper changes the currency. One transaction does both:
 * the first order's pieces, coupon uses and payment link are free at the moment the new order takes them, so nothing is
 * held twice and nobody else gets a piece in between. An order's currency and rate never change once it is made, so a
 * payment that still lands on the first one is known for what it is and goes back in full.
 */
@Injectable()
export class RupeeOrderService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'create' | 'findByIdempotencyKey'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'listByOrder'>,
		@Inject(PAYMENT_REQUEST_REPOSITORY) private readonly requests: Pick<PaymentRequestRepository, 'listByOrder'>,
		@Inject(COUPON_REPOSITORY) private readonly coupons: Pick<CouponRepository, 'recordUse' | 'releaseUse'>,
		@Inject(DocumentNumbersService)
		private readonly numbers: Pick<DocumentNumbersService, 'orderNumber' | 'skipOrderNumber'>,
		@Inject(OrderStock) private readonly stock: Pick<OrderStock, 'reserve' | 'keepAgain'>,
		@Inject(AdminOrdersService)
		private readonly steps: Pick<AdminOrdersService, 'get' | 'changeStatus' | 'detail'>,
		@Inject(PaymentRequestsService)
		private readonly links: Pick<PaymentRequestsService, 'check' | 'stopAtGateway'>,
	) {}

	/**
	 * Makes the rupee order and answers with it. One new order per first order (its idempotency key), so a second press,
	 * or a second copy of the API, answers with the order the first one made.
	 */
	async switch(id: string, input: RupeeOrderWrite, actor: Actor, now = new Date()): Promise<AdminOrderDetail> {
		const key = `rupees:${id}`;
		const made = async () => {
			const order = await this.orders.findByIdempotencyKey(key);
			return order && this.steps.detail(order.id, now);
		};
		const before = await made();
		if (before) return before;
		await this.refuse(id, actor);
		const open = (await this.requests.listByOrder(id)).filter(
			(request) => request.status === 'active' || request.status === 'making',
		);
		if (open.length) {
			// The customer may have paid its link a moment ago: the gateway is asked first, and money found is recorded.
			// No answer doesn't stop the switch: a payment that turns up later goes back in full.
			for (const link of open) await this.links.check(id, link.id, actor, now).catch(() => null);
			await this.refuse(id, actor);
		}
		for (let attempt = 0; ; attempt += 1) {
			try {
				await this.steps.changeStatus(
					id,
					{
						to: 'cancelled',
						comment: null,
						shipped: null,
						delivered: null,
						cancel: { reason: 'paymentNotReceived', note: null },
						lineIds: [],
						revision: input.revision,
					},
					actor,
					now,
					{},
					undefined,
					{ madeAgain: (order, context) => this.make(order, key, actor, now, context) },
				);
				break;
			} catch (error) {
				if (isOrderNumberClash(error) && attempt < 4) {
					// B-24: the next try takes another number.
					await this.numbers.skipOrderNumber(now);
					continue;
				}
				// Another press, or another copy, made it at this very moment.
				const first = await made();
				if (first) return first;
				if (error instanceof CouponUsedUpError)
					throw new ConflictException(
						codedRefusal('coupon_used_up', 'Its coupon has no uses left for a new order', 'couponCodes'),
					);
				throw error;
			}
		}
		// Its links ended with the order; the gateway's own are stopped now, or by the round if it doesn't answer.
		await this.links.stopAtGateway(open, now).catch(() => undefined);
		return (await made()) as AdminOrderDetail;
	}

	/** Refused by name when the order can't be made again in rupees, or goes from a place this person doesn't work at. */
	private async refuse(id: string, actor: Actor): Promise<void> {
		const order = await this.steps.get(id);
		// The cancel changes every location's part of the order (OS-10).
		refuseOutside(actor, placesOf(order));
		const refusal = rupeeOrderRefusal(order, await this.payments.listByOrder(id));
		if (!refusal) return;
		const [code, message] = REFUSED[refusal];
		throw new ConflictException(codedRefusal(code, message, 'currency'));
	}

	/**
	 * The new order, inside the first one's cancel. Copied values, all kept as issued on purpose, like those of any
	 * order: who buys, where it goes, the pieces with their rupee prices, the coupons and the delivery charge of the
	 * first order. An open order is made again as an open one; any other waits for its payment link.
	 */
	private async make(
		order: Order,
		key: string,
		actor: Actor,
		now: Date,
		context: TransactionContext,
	): Promise<{ replacedBy: string; inRupees: true }> {
		const at = now.toISOString();
		const isOpen = order.status === 'open';
		const draft: Order = {
			...orderInRupees(order, at),
			id: `ord_${randomUUID()}`,
			orderNumber: await this.numbers.orderNumber(context, now),
			userId: order.userId,
			...(order.locale ? { locale: order.locale } : {}),
			shipsFromLocationId: order.shipsFromLocationId ?? null,
			promotionsApplied: order.promotionsApplied,
			status: order.status,
			statusTimeline: [{ status: order.status, at }],
			channel: 'admin',
			createdBy: actor.id,
			...(order.buyer ? { buyer: order.buyer } : {}),
			...(order.addresses ? { addresses: order.addresses } : {}),
			zone: order.zone ?? null,
			coupons: order.coupons,
			paymentStatus: 'unpaid',
			placedWith: isOpen ? 'keepOpen' : 'paymentLink',
			openedAt: isOpen ? at : null,
			closedAt: null,
			eInvoice: null,
			eWayBill: null,
			packTicks: [],
			parcelState: null,
			history: [
				historyEntry(actor, at, 'created', {
					detail: {
						method: isOpen ? 'keepOpen' : 'paymentLink',
						items: linesSummary(order.lines),
						replaces: order.orderNumber,
					},
				}),
			],
			revision: 0,
			createdAt: at,
			updatedAt: at,
		};
		const kept = await this.keep(draft, order.channel, actor, at, context);
		const saved = await this.orders.create(
			{ ...kept, lines: kept.lines.map((line) => ({ ...line, held: keepsStock(line) })) },
			key,
			context,
			metaOf(kept),
		);
		// A coupon with one use left is on the first order: its uses go back before the new order takes them.
		await letCouponUsesGo(this.coupons, order, context);
		await takeCouponUses(this.coupons, saved, context);
		return { replacedBy: saved.orderNumber, inRupees: true };
	}

	/**
	 * The pieces the first order just let go of, held for the new one at the same places. A shop order whose hold had
	 * ended may find them gone: another place that has them is used, and it is refused when the shop has too few in all.
	 */
	private async keep(
		draft: Order,
		channel: Order['channel'],
		actor: Actor,
		at: string,
		context: TransactionContext,
	): Promise<Order> {
		if (channel === 'shop') return this.stock.keepAgain(draft, actor.id, context, at);
		await this.stock.reserve(draft, draft.lines, actor.id, context, at, { guardLocation: true });
		return draft;
	}
}

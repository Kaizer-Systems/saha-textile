import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Order, ShopOrderPage, ShopOrderView } from '@saha-textile/contracts';
import {
	type GiftCardRepository,
	type OrderRepository,
	type PageQuery,
	type PaymentRequestRepository,
	roundMoney,
	type ShipmentRepository,
} from '@saha-textile/core-domain';

import { type OpenPayRequest, type OrderGiftCardMoney, shopOrderSummary, shopOrderView } from './shop-order-view';
import {
	GIFT_CARD_REPOSITORY,
	ORDER_REPOSITORY,
	PAYMENT_REQUEST_REPOSITORY,
	SHIPMENT_REPOSITORY,
} from '../infra/tokens';

/**
 * The shopper's own orders, as the shop shows them (My orders and one order's page).
 *
 * The routes this service once also served are gone, on the owner's written word of 23 Dec 2026 ("Yes, remove
 * them"; audit D-12 and B-19): the old "create an order from a bag" (no address, no tax, no stock hold; checkout
 * makes orders), the old "set any status" for staff (no status rules, stock, refund or audit; the admin's own order
 * routes move an order), and the two reads beside them that nothing called. They are listed in the end-of-project
 * clean-up record.
 */
@Injectable()
export class OrdersService {
	constructor(
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
		/** OD11: the order's parcels, for the shopper's tracking. */
		@Optional()
		@Inject(SHIPMENT_REPOSITORY)
		private readonly shipments: Pick<ShipmentRepository, 'listByOrder'> | null = null,
		/** Q2 (delivery charges brief): the order's payment requests, for the Pay button while one is open. */
		@Optional()
		@Inject(PAYMENT_REQUEST_REPOSITORY)
		private readonly paymentRequests: Pick<PaymentRequestRepository, 'listByOrder'> | null = null,
		/** Gift cards (7 Dec 2026): what the gift card balance paid on the order and what refunds gave back to it. */
		@Optional()
		@Inject(GIFT_CARD_REPOSITORY)
		private readonly giftCards: Pick<GiftCardRepository, 'entriesOfOrder'> | null = null,
	) {}

	/** A shopper's own orders, newest first, in the shape the shop shows (brief E06). */
	async shopList(userId: string, query: PageQuery): Promise<ShopOrderPage> {
		const page = await this.orders.listByUser(userId, query);
		return {
			// OD11: a shipped order's parcels, for "2 of 5 items shipped" on a split one.
			items: await Promise.all(
				page.items.map(async (order) =>
					shopOrderSummary(
						order,
						['shipped', 'out_for_delivery', 'delivered'].includes(order.status)
							? ((await this.shipments?.listByOrder(order.id)) ?? [])
							: [],
					),
				),
			),
			total: page.total,
			page: page.page,
			pageSize: page.pageSize,
		};
	}

	/** One of the shopper's own orders by its number (E05); another's is "not found", never "forbidden". */
	async shopView(userId: string, orderNumber: string): Promise<ShopOrderView> {
		// Shop addresses are lower case ("/account/order/details/st-2611-482190"); order numbers are kept upper case.
		const typed = orderNumber.trim();
		const order =
			(await this.orders.findByOrderNumber(typed)) ?? (await this.orders.findByOrderNumber(typed.toUpperCase()));
		const own = ownOrder(order, userId);
		return shopOrderView(
			own,
			(await this.shipments?.listByOrder(own.id)) ?? [],
			await this.openRequest(own),
			await this.giftCardMoney(own.id),
		);
	}

	/** The order's gift card spends (one line per payment, with its cards) and the refunds back to the balance. */
	private async giftCardMoney(orderId: string): Promise<OrderGiftCardMoney> {
		const entries = (await this.giftCards?.entriesOfOrder(orderId)) ?? [];
		const paid = new Map<string, { amountINR: number; last4s: string[] }>();
		for (const entry of entries.filter((e) => e.kind === 'spent')) {
			const key = entry.document?.id ?? orderId;
			const row = paid.get(key) ?? { amountINR: 0, last4s: [] };
			row.amountINR = roundMoney(row.amountINR + Math.abs(entry.amountINR));
			if (!row.last4s.includes(entry.last4)) row.last4s.push(entry.last4);
			paid.set(key, row);
		}
		const back = entries
			.filter((e) => e.kind === 'refund' && e.until)
			.map((e) => ({ amountINR: e.amountINR, until: e.until as string }));
		return { paid: [...paid.values()], back };
	}

	/**
	 * Q2: the payment request open now on the shopper's own order, newest first: its pay page (the link its email and SMS
	 * carry) and what it asks for. None when nothing is due, or the request has no link of ours.
	 */
	private async openRequest(order: Order): Promise<OpenPayRequest | null> {
		if (!order.balance?.dueINR) return null;
		const now = Date.now();
		const open = ((await this.paymentRequests?.listByOrder(order.id)) ?? [])
			.flatMap((request) =>
				request.status === 'active' && request.ourUrl && Date.parse(request.expiresAt) > now
					? [
							{
								url: request.ourUrl,
								amount: request.amount,
								amountINR: request.amountINR,
								currency: request.currency,
								at: request.createdAt,
							},
						]
					: [],
			)
			.sort((a, b) => b.at.localeCompare(a.at))[0];
		return open ? { url: open.url, amount: open.amount, amountINR: open.amountINR, currency: open.currency } : null;
	}
}

/**
 * The shopper's own order as the shop shows it; anyone else's is "not found". Kept out of the async method: V8
 * counted the else of an if-throw right after an await as never run (or less than never).
 */
function ownOrder(order: Order | null, userId: string): Order {
	if (!order || order.userId !== userId) throw new NotFoundException('Order not found');
	return order;
}

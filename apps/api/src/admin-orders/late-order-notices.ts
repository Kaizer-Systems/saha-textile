import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Order } from '@saha-textile/contracts';
import {
	type LateNoticeFacts,
	type OrderPaymentRepository,
	type OrderRepository,
	type PaymentAttemptRepository,
	type RefundVoucherRepository,
	type ShipmentRepository,
	type WaitingMessage,
	lateNotice,
	refundEvent,
	roundMoney,
	shipmentStatusOf,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import {
	ORDER_PAYMENT_REPOSITORY,
	ORDER_REPOSITORY,
	PAYMENT_ATTEMPT_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	SHIPMENT_REPOSITORY,
} from '../infra/tokens';
import { WaitingMessages, type WaitingMessageOutcome } from '../infra/waiting-messages';
import {
	type OrderNoticeFacts,
	type OrderNoticeNames,
	OrderNoticesService,
	parcelFactsOf,
} from './order-notices.service';

/** What `OrderNoticesService.wait` wrote down. */
const Names = z.object({
	template: z.string(),
	place: z.string(),
	shipmentId: z.string().optional(),
	paymentId: z.string().optional(),
	attemptId: z.string().optional(),
	refundVoucherId: z.string().optional(),
});

/** What a late message says, and what decides whether it is still said. */
interface AsItStands {
	says: OrderNoticeFacts;
	judgedBy: Omit<LateNoticeFacts, 'status'>;
}

/**
 * Sends an order's message that a stopped server left behind. The order, and the parcel, payment or refund the message
 * names, are read as they stand now; `lateNotice` says whether it still tells the truth. Its key in the message outbox
 * is the one the first copy would have used, so one that did go out is never sent again.
 */
@Injectable()
export class LateOrderNotices implements OnModuleInit {
	constructor(
		private readonly waiting: WaitingMessages,
		private readonly notices: OrderNoticesService,
		@Inject(ORDER_REPOSITORY) private readonly orders: Pick<OrderRepository, 'findById'>,
		@Inject(SHIPMENT_REPOSITORY) private readonly shipments: Pick<ShipmentRepository, 'listByOrder'>,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: Pick<OrderPaymentRepository, 'findById'>,
		@Inject(PAYMENT_ATTEMPT_REPOSITORY) private readonly attempts: Pick<PaymentAttemptRepository, 'listByOrder'>,
		@Inject(REFUND_VOUCHER_REPOSITORY) private readonly vouchers: Pick<RefundVoucherRepository, 'listForOrder'>,
	) {}

	onModuleInit(): void {
		this.waiting.onSend('order', (message) => this.send(message));
	}

	async send({ recordId, about }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const { template, place, ...names } = Names.parse(about);
		const order = await this.orders.findById(recordId);
		if (!order) return 'done';
		const { says, judgedBy } = await this.asItStands(order, template, names);
		const answer = lateNotice(template, { status: order.status, ...judgedBy });
		if (answer === 'later') return 'later';
		if (answer === 'drop') return 'done';
		const outcome = await this.notices.deliver(order, template, says, place);
		if (outcome === 'stopped') throw new Error(`${template} for ${order.orderNumber} was not sent`);
		return outcome;
	}

	private async asItStands(order: Order, template: string, names: OrderNoticeNames): Promise<AsItStands> {
		if (template === 'order_cancelled') return { says: await this.cancelled(order), judgedBy: {} };
		if (names.shipmentId) return this.parcel(order, names.shipmentId);
		if (names.refundVoucherId) return this.refund(order, names.refundVoucherId, names.attemptId);
		if (names.attemptId) return { says: {}, judgedBy: { paidAgain: await this.paidAgain(order, names.attemptId) } };
		if (names.paymentId) {
			const payment = await this.payments.findById(names.paymentId);
			return { says: payment ? { payment } : {}, judgedBy: { payment: payment?.state ?? null } };
		}
		return { says: {}, judgedBy: {} };
	}

	private async parcel(order: Order, shipmentId: string): Promise<AsItStands> {
		const parcels = await this.shipments.listByOrder(order.id);
		const parcel = parcels.find(({ id }) => id === shipmentId);
		return {
			says: parcelFactsOf(order, parcels, parcel),
			judgedBy: { parcel: parcel ? shipmentStatusOf(parcel) : null },
		};
	}

	/** What came back, and for a shop payment the lines that had sold out meanwhile. */
	private async refund(order: Order, voucherId: string, attemptId?: string): Promise<AsItStands> {
		const refund = (await this.vouchers.listForOrder(order.id)).find(({ id }) => id === voucherId) ?? null;
		const attempt = attemptId
			? (await this.attempts.listByOrder(order.id)).find(({ id }) => id === attemptId)
			: undefined;
		return {
			says: {
				...(refund ? { refundedINR: refund.amountINR } : {}),
				soldOutLineIds: attempt?.refund?.soldOutLineIds ?? [],
			},
			judgedBy: { refund },
		};
	}

	private async paidAgain(order: Order, attemptId: string): Promise<boolean> {
		const attempts = await this.attempts.listByOrder(order.id);
		const failed = attempts.find(({ id }) => id === attemptId);
		return !failed || attempts.some(({ createdAt }) => createdAt > failed.createdAt);
	}

	/** The cancel's own refund vouchers: what of the money is set off, and whether the buyer asked for their wallet. */
	private async cancelled(order: Order): Promise<OrderNoticeFacts> {
		const vouchers = await this.vouchers.listForOrder(order.id);
		const setOff = vouchers.filter(({ eventKey }) => eventKey === refundEvent.cancelSetOff(order.id));
		return {
			setOffINR: roundMoney(setOff.reduce((sum, { amountINR }) => sum + amountINR, 0)),
			toWalletAtRequest: vouchers.some(
				({ eventKey, how, buyerAsked }) =>
					eventKey === refundEvent.cancel(order.id) && how === 'wallet' && !!buyerAsked,
			),
		};
	}
}

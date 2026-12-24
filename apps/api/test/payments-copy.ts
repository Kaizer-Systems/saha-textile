import {
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoPaymentRequestRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { OrderSettings, type RefundVoucher } from '@saha-textile/contracts';
import {
	NOT_CONNECTED_EINVOICE,
	NOT_CONNECTED_EWAYBILL,
	refundEvent,
	type CouponRepository,
	type PaymentReport,
	type PaymentStatusQuery,
} from '@saha-textile/core-domain';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import type { OrderStock } from '../src/admin-orders/order-stock';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';

/** The bank's side of every payment attempt, shared by all API copies: what the gateway answers, and what it gave back. */
export class Bank {
	/** What it says of an attempt by its id; `null` is "no record", an `Error` is no answer. */
	readonly says = new Map<string, Partial<PaymentReport> | null | Error>();
	/** Refunds it was asked for, by our reference. */
	readonly refunds: string[] = [];

	/** Left alone, an attempt is a payment page the shopper opened and nothing more. */
	async answer(attemptId: string): Promise<PaymentReport | null> {
		const said = this.says.has(attemptId)
			? (this.says.get(attemptId) as Partial<PaymentReport> | null | Error)
			: { state: 'pending' as const, onlyOpened: true as const };
		if (said instanceof Error) throw said;
		const attempt = await new MongoPaymentAttemptRepository().findById(attemptId);
		if (!said || !attempt) return null;
		return {
			gateway: 'ccavenue',
			attemptId,
			gatewayReference: `ref-${attemptId}`,
			state: 'pending',
			amountMinor: attempt.amountMinor,
			currency: attempt.currency,
			failureReason: null,
			auditRecord: {},
			...said,
		};
	}
}

/**
 * The shop's payments as one copy of the API runs them: the real service and the real order steps over the one
 * database. The gateway is the `Bank`; receipts take plain numbers, and a refund voucher is asked of the bank at once.
 */
export function paymentsCopy(options: {
	bank: Bank;
	stock: Pick<OrderStock, 'release' | 'keepAgain' | 'unavailableLines'>;
	coupons: Pick<CouponRepository, 'keepUse' | 'releaseUse'>;
}): ShopPaymentsService {
	const { bank } = options;
	const orders = new MongoAdminOrderRepository();
	const payments = new MongoOrderPaymentRepository();
	const requests = new MongoPaymentRequestRepository();
	const transactions = new MongoTransactionManager();
	const none = { listByOrder: async () => [], courierNames: async () => [] };
	const steps = new AdminOrdersService(
		orders,
		payments,
		requests,
		none as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{} as never,
		{} as never,
		transactions,
		options.stock as never,
	);
	Reflect.set(steps, 'coupons', options.coupons);
	const gateway = {
		gateway: 'ccavenue' as const,
		createPayment: async (input: { attemptId: string }) => ({
			attemptId: input.attemptId,
			handoff: { kind: 'redirect' as const, url: `https://gateway.test/pay/${input.attemptId}` },
			auditRecord: {},
		}),
		fetchPaymentStatus: (query: PaymentStatusQuery) => bank.answer(query.attemptId),
	};
	const vouchers = new Map<string, Pick<RefundVoucher, 'id' | 'paymentId' | 'eventKey'>>();
	let receipts = 0;
	return new ShopPaymentsService(
		steps,
		options.stock as never,
		{ issue: async () => `RV/26-27/${String((receipts += 1)).padStart(6, '0')}` } as never,
		{} as never,
		{ listForShop: async () => [{ code: 'INR' }] } as never,
		{
			payments: { ccavenue: { returnUrl: 'https://api.test/payments/ccavenue/return' } },
			media: { shopOrigin: 'https://shop.test' },
		} as never,
		{ inr: gateway, paypal: null } as never,
		orders,
		new MongoPaymentAttemptRepository(),
		payments,
		requests,
		{ findByUserId: async () => null } as never,
		options.coupons as never,
		{ getSettings: async () => null } as never,
		transactions,
		null,
		null,
		{
			automatic: async (_order: unknown, payment: { id: string }, refund: { reference: string }) => {
				const made = {
					id: `rfv_${refund.reference}`,
					paymentId: payment.id,
					eventKey: refundEvent.automatic(refund.reference),
				};
				vouchers.set(made.id, made);
				return { ...made, status: 'approved' };
			},
			retry: async (id: string) => {
				bank.refunds.push(id);
				return { ...vouchers.get(id), status: 'refunded' };
			},
		} as never,
	);
}

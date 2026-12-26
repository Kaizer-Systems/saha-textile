import { randomUUID } from 'node:crypto';

import {
	MongoAdminOrderRepository,
	MongoOrderPaymentRepository,
	MongoPaymentAttemptRepository,
	MongoPaymentRequestRepository,
	MongoRefundVoucherRepository,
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
import type { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { RefundVouchersService } from '../src/returns/refund-vouchers.service';
import { ShopPaymentsService } from '../src/shop-checkout/shop-payments.service';
import type { WalletService } from '../src/wallet/wallet.service';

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
			gateway: attempt.gateway,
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
 * With `balances` the wallet and the gift cards pay too, and the refund vouchers are the real ones.
 */
export function paymentsCopy(options: {
	bank: Bank;
	stock: Pick<OrderStock, 'release' | 'keepAgain' | 'unavailableLines'>;
	coupons: Pick<CouponRepository, 'keepUse' | 'releaseUse'>;
	balances?: { wallet: WalletService; giftCards: GiftCardsService };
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
	const gatewayNamed = (gateway: 'ccavenue' | 'paypal') => ({
		gateway,
		createPayment: async (input: { attemptId: string }) => ({
			attemptId: input.attemptId,
			handoff: { kind: 'redirect' as const, url: `https://gateway.test/pay/${input.attemptId}` },
			auditRecord: {},
		}),
		fetchPaymentStatus: (query: PaymentStatusQuery) => bank.answer(query.attemptId),
		refundPayment: async ({ refundReference }: { refundReference: string }) => {
			bank.refunds.push(refundReference);
			return { outcome: 'accepted' as const, refundReference, refusalReason: null };
		},
	});
	const gateways = { inr: gatewayNamed('ccavenue'), paypal: gatewayNamed('paypal') };
	const vouchers = new Map<string, Pick<RefundVoucher, 'id' | 'paymentId' | 'eventKey'>>();
	const numbers = {
		issue: async () => `RV/26-27/${randomUUID()}`,
		refundRegistration: async () => null,
	};
	const ledger = { ensureRoleLedger: async () => 'led_balance', post: async () => ({ id: 'jv_1' }) };
	const { balances } = options;
	const refundVouchers = balances
		? new RefundVouchersService(
				steps,
				orders,
				payments,
				{ listForOrder: async () => [] } as never,
				new MongoRefundVoucherRepository(),
				{ list: async () => [] } as never,
				gateways as never,
				transactions,
				numbers as never,
				ledger as never,
				{ append: async () => undefined } as never,
				null,
				balances.wallet,
				null,
				null,
				balances.giftCards,
			)
		: {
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
			};
	return new ShopPaymentsService(
		steps,
		options.stock as never,
		numbers as never,
		{} as never,
		{ listForShop: async () => [{ code: 'INR' }] } as never,
		{
			payments: { ccavenue: { returnUrl: 'https://api.test/payments/ccavenue/return' } },
			media: { shopOrigin: 'https://shop.test' },
		} as never,
		gateways as never,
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
		refundVouchers as never,
		null,
		balances?.wallet ?? null,
		ledger as never,
		null,
		null,
		balances?.giftCards ?? null,
	);
}

import type { OrderPayment, PaymentRequest } from '@saha-textile/contracts';

/**
 * The money on an order that waits for payment, and what may still come: the one question asked before such an order is
 * cancelled, by the shop's sweep a day after Pay or for the shopper's newer order.
 *
 * - `payment`: a payment is recorded on it, received or on its way (staff's bank transfer, a gateway's payment);
 * - `link`: a payment link staff sent for it can still bring money;
 * - `atGateway`: a gateway has a payment for it, or its bank is still deciding;
 * - `unanswered`: a gateway could not be asked just now;
 * - `share`: only what the buyer's own wallet or gift card balance paid;
 * - `none`: nothing.
 */
export type MoneyOn = 'payment' | 'link' | 'atGateway' | 'unanswered' | 'share' | 'none';
/** What the records alone can say; the gateways are asked for the rest. */
export type RecordedMoneyOn = Extract<MoneyOn, 'payment' | 'link' | 'share' | 'none'>;

/** A recorded payment with nothing left on the order: every other state is money that came in, or is on its way. */
const NOTHING_LEFT: ReadonlySet<OrderPayment['state']> = new Set(['void', 'failed', 'refunded']);
/**
 * A payment link that has ended. One in any other state can still bring money, also past its time (a payment the gateway is
 * still processing).
 */
const LINK_OVER: ReadonlySet<PaymentRequest['status']> = new Set([
	'paid',
	'expired',
	'cancelled',
	'replaced',
	'failed',
]);

/** Whether a payment is a share of the buyer's own wallet or gift card balance, still whole: a cancel gives it back at once. */
export function isBalanceShare(payment: Pick<OrderPayment, 'method' | 'state'>): boolean {
	return (payment.method === 'wallet' || payment.method === 'giftCard') && payment.state === 'received';
}

/** What an order's own records say of the money on it. */
export function recordedMoneyOn(
	payments: readonly Pick<OrderPayment, 'method' | 'state'>[],
	links: readonly Pick<PaymentRequest, 'status'>[],
): RecordedMoneyOn {
	const left = payments.filter((payment) => !NOTHING_LEFT.has(payment.state));
	if (!left.every(isBalanceShare)) return 'payment';
	if (links.some((link) => !LINK_OVER.has(link.status))) return 'link';
	return left.length ? 'share' : 'none';
}

/** Whether an unpaid order may be cancelled with this money on it: a share goes back to its balance in the same step. */
export function moneyAllowsCancel(money: MoneyOn): boolean {
	return money === 'none' || money === 'share';
}

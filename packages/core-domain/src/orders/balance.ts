import type { OrderBalance, OrderPaymentStatus, PaymentRecordState } from '@saha-textile/contracts';

import { orderMoney, orderSummary } from './order-money';

/**
 * The money on an order, in rupees (open orders keep their balance in ₹, concern K10), and the
 * payment status worked out from the payment records (brief "Payment has its own status").
 */

export interface BalanceInput {
	/** Each line's total in rupees before coupons. */
	lineTotalsINR: readonly number[];
	couponINR: number;
	shippingINR: number;
	/** Delivery money taken off by a free-delivery coupon. */
	deliveryCouponINR?: number;
	/** Gift cards bought on the order (brief "Gift cards", 7 Dec 2026): in the total, never goods or coupons. */
	giftCardsINR?: number;
	payments: ReadonlyArray<{ id?: string; amountINR: number; state: PaymentRecordState; refundedINR?: number }>;
	/** The order is placed under the whole-rupee rule (`Order.wholeRupees`): its total is rounded to the rupee. */
	wholeRupees?: boolean;
}

/**
 * Goods, coupons, shipping, paid, due and paid ahead for an order that has only lines and payments yet (a cart being
 * placed, an order before any refund, credit note or left-out piece). It is the order money rule with nothing else to
 * count, so the two can never disagree; an order with any of those is worked out by `orderMoney` from all of them.
 * Pending and failed payments don't count.
 */
export function orderBalance(input: BalanceInput): OrderBalance {
	return orderSummary(
		orderMoney({
			cancelled: false,
			...(input.wholeRupees ? { wholeRupees: true } : {}),
			lines: input.lineTotalsINR.map((lineTotalINR) => ({ lineTotalINR, quantity: 1 })),
			couponINR: input.couponINR,
			shippingINR: input.shippingINR,
			...(input.deliveryCouponINR === undefined ? {} : { deliveryCouponINR: input.deliveryCouponINR }),
			...(input.giftCardsINR === undefined ? {} : { giftCardsINR: input.giftCardsINR }),
			payments: input.payments.map((payment, index) => ({ ...payment, id: payment.id ?? `payment_${index}` })),
		}),
		false,
	);
}

export interface PaymentStatusInput {
	balance: OrderBalance;
	/** The order was placed as cash on delivery and the cash isn't recorded yet. */
	cashOnDelivery: boolean;
	/** The order was placed on a business's account. */
	onAccount: boolean;
	/** A payment request is active (not paid, expired or cancelled). */
	activeRequest: boolean;
	/** A payment is pending at the bank (UPI pending, bank transfer not arrived, gateway pending). */
	pendingAtBank: boolean;
}

/** Unpaid · Request sent · Pending at the bank · Paid · Part paid · Paid ahead · Due on delivery · On account · Refunded · Part refunded. */
export function derivePaymentStatus(input: PaymentStatusInput): OrderPaymentStatus {
	const { balance } = input;
	if (balance.refundedINR > 0) return balance.refundedINR >= balance.paidINR ? 'refunded' : 'part_refunded';
	if (balance.totalINR > 0 && balance.dueINR === 0) return balance.paidAheadINR > 0 ? 'paid_ahead' : 'paid';
	if (balance.totalINR === 0 && balance.paidAheadINR > 0) return 'paid_ahead';
	if (input.pendingAtBank) return 'pending_at_bank';
	if (input.activeRequest) return 'request_sent';
	if (input.onAccount) return 'on_account';
	if (input.cashOnDelivery) return 'due_on_delivery';
	if (balance.paidINR > 0) return 'part_paid';
	return 'unpaid';
}

/** Whether the order can be placed: paid in full, or trusted (cash on delivery, on account). */
export function isPlaceable(status: OrderPaymentStatus): boolean {
	return status === 'paid' || status === 'paid_ahead' || status === 'due_on_delivery' || status === 'on_account';
}

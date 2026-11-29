import type { OrderPayment, RefundVoucher, RefundVoucherStatus } from '@saha-textile/contracts';

const paise = (rupees: number): number => Math.round(rupees * 100);

/**
 * Our own refund reference for a gateway (CCAvenue takes 1–30 letters and digits): a prefix and the
 * document's id with everything else dropped. The same document always gives the same reference, so a retry
 * never refunds twice.
 */
export function gatewayRefundReference(prefix: string, id: string): string {
	return `${prefix}${id}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 30);
}

/** What a gateway's answer means for the voucher: taken, refused, or not known yet. */
export function refundStatusOf(outcome: 'accepted' | 'duplicate' | 'refused' | null): RefundVoucherStatus {
	if (outcome === 'accepted' || outcome === 'duplicate') return 'refunded';
	if (outcome === 'refused') return 'failed';
	return 'waiting_for_gateway';
}

/** C1: the payments a cancelled order gives back, each in full: received money with its receipt. */
export function refundablePayments(payments: readonly OrderPayment[]): OrderPayment[] {
	return payments.filter((p) => p.state === 'received' && p.amountINR > 0 && !!p.receiptNumber);
}

/**
 * The refund voucher's posting (posting rules, "Refund voucher (no invoice yet)"): the customer's advance comes
 * off, against the gateway clearing account or the bank it was paid from.
 */
export function refundVoucherPosting(
	amountINR: number,
	paidFrom: { role: string } | { id: string },
	chargeINR = 0,
): { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] {
	const rows: { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] = [
		{ ledger: { role: 'customer_advances' }, debitPaise: paise(amountINR) + paise(chargeINR) },
		{ ledger: paidFrom, creditPaise: paise(amountINR) },
	];
	// The 6% kept on a cancelled PayPal order (owner, 29 Nov): income; its GST treatment waits for the CA (A2.7).
	if (paise(chargeINR) > 0) rows.push({ ledger: { role: 'other_income' }, creditPaise: paise(chargeINR) });
	return rows;
}

/**
 * FX8 (owner, 27 Nov: "What they paid"): money goes back in the currency the payment came in. A refund of the whole
 * payment returns exactly what was paid; a part returns the same share of it (the rupees refunded over the rupees the
 * payment counted for), never a fresh conversion at today's rate. We absorb any difference in rupees (A2.5 books it).
 * `fits` is false when the rupees are more than the payment counted for, or the amount is more than is still left on
 * the payment after its earlier refunds: the rest is paid another way, never by stretching this payment.
 */
export function refundInPaymentCurrency(
	payment: Pick<OrderPayment, 'currency' | 'amount' | 'amountINR'>,
	refundINR: number,
	alreadyRefundedMinor = 0,
): { currency: string; amountMinor: number; fits: boolean } {
	const paidMinor = paise(payment.amount);
	const whole = refundINR >= payment.amountINR;
	const amountMinor = whole ? paidMinor : Math.round((refundINR / payment.amountINR) * paidMinor);
	const fits = paise(refundINR) <= paise(payment.amountINR) && amountMinor <= paidMinor - alreadyRefundedMinor;
	return { currency: payment.currency, amountMinor, fits };
}

/**
 * OD11 Q2: what is still left to give back on one payment after the vouchers already made on it, in rupees and in the
 * payment's own currency (minor units), and how many there were. A part refund (pieces cancelled) leaves the rest;
 * cancelling the order later gives back only what is left, never the whole payment again.
 */
export function refundLeft(
	payment: Pick<OrderPayment, 'id' | 'amountINR' | 'amount'>,
	vouchers: readonly (Pick<RefundVoucher, 'paymentId' | 'amountINR' | 'amount'> & { chargeINR?: number })[],
): { inrPaise: number; minor: number; count: number } {
	const own = vouchers.filter((voucher) => voucher.paymentId === payment.id);
	// A cancelled PayPal order's kept charge (owner, 29 Nov) is settled too: it never comes back later.
	return {
		inrPaise:
			paise(payment.amountINR) -
			own.reduce((sum, voucher) => sum + paise(voucher.amountINR) + paise(voucher.chargeINR ?? 0), 0),
		minor: paise(payment.amount) - own.reduce((sum, voucher) => sum + paise(voucher.amount), 0),
		count: own.length,
	};
}

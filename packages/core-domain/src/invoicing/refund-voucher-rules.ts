import type { OrderPayment, RefundVoucher, RefundVoucherStatus, RefundWayHow } from '@saha-textile/contracts';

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
 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026): which way a payment can go back. Its own way only for
 * its own kind: a gateway refund for money a gateway took (with the gateway's reference), a card machine refund for a card
 * payment, UPI back for UPI money. A bank transfer, cash or the buyer's shop wallet (at the buyer's request, checked on
 * its own) suit any rupee payment. Null when it fits, else the refusal.
 */
export function refundWayRefusal(
	payment: Pick<OrderPayment, 'method' | 'gateway'>,
	how: RefundWayHow,
): 'refund_payment_not_by_gateway' | 'refund_card_machine_not_card' | 'refund_upi_not_upi' | null {
	if (how === 'gateway')
		return payment.method === 'gateway' && payment.gateway?.reference ? null : 'refund_payment_not_by_gateway';
	if (how === 'card_machine') return payment.method === 'card' ? null : 'refund_card_machine_not_card';
	if (how === 'upi') return payment.method === 'upi' ? null : 'refund_upi_not_upi';
	return null;
}

/**
 * The ledger money paid back by hand leaves from: UPI from one of our bank accounts, cash from a cash ledger, a bank
 * transfer from a cash or bank ledger (as before). Null when it fits, else the refusal.
 */
export function refundLedgerRefusal(
	how: 'upi' | 'bank_transfer' | 'cash',
	kind: 'cash' | 'bank' | 'other',
): 'refund_needs_cash_or_bank' | 'refund_upi_needs_bank' | 'refund_cash_needs_cash_ledger' | null {
	if (kind === 'other') return 'refund_needs_cash_or_bank';
	if (how === 'upi' && kind !== 'bank') return 'refund_upi_needs_bank';
	if (how === 'cash' && kind !== 'cash') return 'refund_cash_needs_cash_ledger';
	return null;
}

/**
 * The refund voucher's posting (posting rules, "Refund voucher (no invoice yet)"): the customer's advance comes
 * off, against the gateway clearing account or the bank it was paid from.
 */
export function refundVoucherPosting(
	amountINR: number,
	paidFrom: { role: string } | { id: string },
	chargeINR = 0,
	/** Owner, 30 Nov (CA A2.10): the PayPal mark-up given back on top, a cost we bear, when the fault is ours. */
	markup: { ledger: { role: string } | { id: string }; amountINR: number } | null = null,
): { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] {
	const extra = markup ? paise(markup.amountINR) : 0;
	const rows: { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] = [
		{ ledger: { role: 'customer_advances' }, debitPaise: paise(amountINR) + paise(chargeINR) },
		...(markup && extra > 0 ? [{ ledger: markup.ledger, debitPaise: extra }] : []),
		{ ledger: paidFrom, creditPaise: paise(amountINR) + extra },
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

/**
 * Wallet brief Q5 A (approved 29 Nov 2026; CA A2.1–A2.2 (b)): a refund of an order paid in more than one way is shared
 * in the same proportion as the order was paid, and each part goes back where it came from (the wallet's share to the
 * wallet, a card's to the card). Each payment's part is capped at what can still go back through it; what a cap leaves
 * over goes to the others in turn, so the parts add up to `backPaise` unless every payment is full. Paise throughout;
 * a rounding paisa goes to the payment that paid the most. Parts of nothing are left out.
 */
export function proRataParts(
	payments: readonly { id: string; paidPaise: number; leftPaise: number }[],
	backPaise: number,
): { id: string; paise: number }[] {
	const open = payments.filter((p) => p.leftPaise > 0 && p.paidPaise > 0);
	const paidTotal = open.reduce((sum, p) => sum + p.paidPaise, 0);
	const want = Math.max(0, backPaise);
	const parts = open.map((p) => ({
		id: p.id,
		paise: Math.floor((want * p.paidPaise) / paidTotal),
		left: p.leftPaise,
	}));
	let rest = want - parts.reduce((sum, p) => sum + p.paise, 0);
	const biggest = [...open].sort((a, b) => b.paidPaise - a.paidPaise)[0];
	const first = parts.find((p) => p.id === biggest?.id);
	if (first) {
		first.paise += rest;
		rest = 0;
	}
	for (const part of parts) {
		const over = part.paise - part.left;
		if (over > 0) {
			part.paise = part.left;
			rest += over;
		}
	}
	for (const part of parts) {
		if (rest <= 0) break;
		const room = part.left - part.paise;
		const take = Math.min(room, rest);
		part.paise += take;
		rest -= take;
	}
	return parts.filter((p) => p.paise > 0).map(({ id, paise }) => ({ id, paise }));
}

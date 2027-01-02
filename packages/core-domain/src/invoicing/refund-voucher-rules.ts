import type {
	CreditNote,
	CreditNoteRefundClaim,
	OrderPayment,
	RefundVoucher,
	RefundVoucherStatus,
	RefundWayHow,
} from '@saha-textile/contracts';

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
 * This is a part by itself; what a refund really gives also minds what is left on the payment (`refundPart`).
 */
export function refundInPaymentCurrency(
	payment: Pick<OrderPayment, 'currency' | 'amount' | 'amountINR'>,
	refundINR: number,
): { currency: string; amountMinor: number } {
	const paidMinor = paise(payment.amount);
	const whole = refundINR >= payment.amountINR;
	const amountMinor = whole ? paidMinor : Math.round((refundINR / payment.amountINR) * paidMinor);
	return { currency: payment.currency, amountMinor };
}

/** What a refund took of a payment: a refund voucher as it stands, or a credit note's part of it (`creditNotesTook`). */
export type RefundTaken = Pick<RefundVoucher, 'paymentId' | 'amountINR' | 'amount'> & { chargeINR?: number };

/**
 * OD11 Q2: what is still left to give back on one payment after the refunds already made on it, in rupees and in the
 * payment's own currency (minor units), and how many there were. A part refund (pieces cancelled) leaves the rest;
 * cancelling the order later gives back only what is left, never the whole payment again.
 */
export function refundLeft(
	payment: Pick<OrderPayment, 'id' | 'amountINR' | 'amount'>,
	refunds: readonly RefundTaken[],
): { inrPaise: number; minor: number; count: number } {
	const own = refunds.filter((refund) => refund.paymentId === payment.id);
	// A cancelled PayPal order's kept charge (owner, 29 Nov) is settled too: it never comes back later.
	return {
		inrPaise:
			paise(payment.amountINR) -
			own.reduce((sum, refund) => sum + paise(refund.amountINR) + paise(refund.chargeINR ?? 0), 0),
		minor: paise(payment.amount) - own.reduce((sum, refund) => sum + paise(refund.amount), 0),
		count: own.length,
	};
}

/**
 * What a credit note's refund takes of a payment in the payment's own currency (minor units): what its gateway is asked
 * for, as the claim keeps it; a part that goes another way (the wallet, a card machine) counts as its share.
 */
export function claimMinor(
	payment: Pick<OrderPayment, 'currency' | 'amount' | 'amountINR'>,
	claim: Pick<CreditNoteRefundClaim, 'paise' | 'amountMinor'>,
): number {
	return claim.amountMinor ?? refundInPaymentCurrency(payment, claim.paise / 100).amountMinor;
}

/**
 * What credit notes' refunds have taken of one payment, as `refundLeft` counts it. A refund made or being sent says in
 * its claims how much it took of each payment; a refund undone holds none, so it takes nothing. A refund made before
 * claims were kept says what it gave back in the payment's own currency: its rupees are the same share of the payment's.
 */
export function creditNotesTook(
	payment: Pick<OrderPayment, 'id' | 'currency' | 'amount' | 'amountINR'>,
	notes: readonly Pick<CreditNote, 'refund'>[],
): RefundTaken[] {
	return notes.flatMap(({ refund }): RefundTaken[] => {
		if (!refund) return [];
		const claims = refund.sending?.claims ?? refund.claims;
		if (claims)
			return claims
				.filter((claim) => claim.paymentId === payment.id)
				.map((claim) => ({
					paymentId: payment.id,
					amountINR: claim.paise / 100,
					amount: claimMinor(payment, claim) / 100,
				}));
		return (refund.parts ?? [refund]).flatMap(({ paymentId, amount }) =>
			paymentId === payment.id && amount !== null
				? [{ paymentId, amountINR: paise((amount / payment.amount) * payment.amountINR) / 100, amount }]
				: [],
		);
	});
}

/**
 * One part of a payment given back, in the payment's own currency (FX8). The part that takes all the rupees still left
 * on the payment takes all that is left of its own currency too, so the parts together give back exactly what was paid;
 * any other part is its share of what was paid, never more than is left. Refund vouchers and credit notes' refunds both
 * work by this. `fits` is false when the payment has fewer rupees left, or nothing of its own currency: the rest is paid
 * another way, never by stretching this payment.
 */
export function refundPart(
	payment: Pick<OrderPayment, 'currency' | 'amount' | 'amountINR'>,
	refundPaise: number,
	left: Pick<ReturnType<typeof refundLeft>, 'inrPaise' | 'minor'>,
): { currency: string; amountMinor: number; fits: boolean } {
	const share = refundInPaymentCurrency(payment, refundPaise / 100).amountMinor;
	const amountMinor = Math.max(0, refundPaise >= left.inrPaise ? left.minor : Math.min(share, left.minor));
	return { currency: payment.currency, amountMinor, fits: refundPaise <= left.inrPaise && amountMinor > 0 };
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
		leftPaise: p.leftPaise,
	}));
	const rest = want - parts.reduce((sum, p) => sum + p.paise, 0);
	const biggest = [...open].sort((a, b) => b.paidPaise - a.paidPaise)[0];
	const first = parts.find((p) => p.id === biggest?.id);
	if (first) first.paise += rest;
	return withinLeft(parts)
		.parts.filter((p) => p.paise > 0)
		.map(({ id, paise }) => ({ id, paise }));
}

/**
 * Shares of a refund kept within what each payment still has left: what is over goes to the others in turn, as far as
 * they have room. `over` is what no payment has room for.
 */
function withinLeft<Part extends { paise: number; leftPaise: number }>(
	shares: readonly Part[],
): { parts: Part[]; over: number } {
	const parts = shares.map((share) => ({ ...share, paise: Math.min(share.paise, Math.max(0, share.leftPaise)) }));
	let over = shares.reduce((sum, { paise }) => sum + paise, 0) - parts.reduce((sum, { paise }) => sum + paise, 0);
	for (const part of parts) {
		const take = Math.min(Math.max(0, part.leftPaise) - part.paise, over);
		part.paise += take;
		over -= take;
	}
	return { parts, over };
}

/** A payment a credit note's refund goes back to, in paise: what it paid, and what refunds have not claimed of it yet. */
export interface RefundSharePayment {
	id: string;
	paidPaise: number;
	leftPaise: number;
}

/**
 * How a credit note's refund is shared over the order's payments (wallet brief Q5 A): first between the groups (the
 * wallet's, the gift cards', an earlier set-off's, and the rest), then inside each, in the proportion they paid, to the
 * paisa; a payment with less left than its share gives what it has left, and the others give the rest in turn
 * (audit R1-14). What no payment has room for stays on the first one, whose own claim then refuses it.
 */
export function creditNoteRefundShares(
	pays: Record<'rest' | 'wallet' | 'giftCard' | 'setOff', readonly RefundSharePayment[]>,
	backPaise: number,
): Map<string, number> {
	const paid = (list: readonly RefundSharePayment[]) => list.reduce((sum, p) => sum + p.paidPaise, 0);
	const paidOut = [...pays.wallet, ...pays.giftCard, ...pays.rest];
	const setOffPaise = paidOut.length
		? Math.round((backPaise * paid(pays.setOff)) / paid([...pays.setOff, ...paidOut]))
		: backPaise;
	// What the rounding leaves goes to the last group that paid, and inside a group to its last payment.
	const groups = [pays.wallet, pays.giftCard, pays.rest];
	const last = groups.findLastIndex((group) => group.length > 0);
	let waiting = backPaise - setOffPaise;
	const [wallet, giftCard, rest] = groups.map((group, index) => {
		const share = index === last ? waiting : Math.round(((backPaise - setOffPaise) * paid(group)) / paid(paidOut));
		waiting -= share;
		return spreadAsPaid(group, share);
	}) as [Shared[], Shared[], Shared[]];
	const { parts, over } = withinLeft([...rest, ...wallet, ...giftCard, ...spreadAsPaid(pays.setOff, setOffPaise)]);
	return new Map(parts.map(({ id, paise }, index) => [id, index === 0 ? paise + over : paise]));
}

type Shared = RefundSharePayment & { paise: number };

/** An amount spread over payments in the proportion they paid, the last one taking what rounding leaves. */
export function spreadAsPaid<Pay extends Pick<RefundSharePayment, 'id' | 'paidPaise'>>(
	pays: readonly Pay[],
	paise: number,
): (Pay & { paise: number })[] {
	const total = pays.reduce((sum, p) => sum + p.paidPaise, 0);
	let waiting = paise;
	return pays.map((pay, index) => {
		const share = index === pays.length - 1 ? waiting : Math.round((paise * pay.paidPaise) / total);
		waiting -= share;
		return { ...pay, paise: share };
	});
}

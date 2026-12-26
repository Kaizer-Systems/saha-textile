import type { LedgerEntry, ManualPaymentMethod, OrderPayment, ReceiptUndoWay } from '@saha-textile/contracts';

/**
 * "Cheque bounced" and "Receipt entered wrongly" (audit A-31, C-03; owner, 23 Dec 2026). Pure rules: which payments
 * can be taken back, which day a bounce may carry, and what a bounced receipt still settles (the TDS its customer
 * deducted). The API applies them inside one transaction; the screens offer only what they allow.
 */

const paise = (inr: number): number => Math.round(inr * 100);

/**
 * The methods a person types in on the order page (contracts `ManualPaymentMethod`): a record over that list, so a
 * method added there fails the build here until it is said whether it can be taken back this way.
 */
const TYPED_BY_HAND: Readonly<Record<ManualPaymentMethod, true>> = {
	upi: true,
	bankTransfer: true,
	cashOnDelivery: true,
	card: true,
};

type Undoable = Pick<OrderPayment, 'state' | 'method' | 'refundedINR' | 'refundClaimedINR'>;

/**
 * Why a payment can't be bounced or taken back as entered wrongly, or null when it can.
 * - Only a payment that still counts as received: one already void, failed or pending has nothing to take back.
 * - Never one a refund has claimed or paid from: that money has gone out again, and the refund would have no payment
 *   left under it. The refund is dealt with first.
 * - On the order page, only a payment a person typed in (UPI, bank transfer, cash on delivery, a card machine). A
 *   gateway's, a wallet's, a gift card's or a set-off's money never bounces this way, and a receipt's share of an
 *   order on account (`onAccount`) is taken back with its receipt, on the business's account.
 * - A set-off's payment only with the set-off itself, on the business's page.
 */
export function paymentUndoRefusal(
	payment: Undoable,
	from: 'order' | 'receipt' | 'setOff',
): 'payment_not_received' | 'payment_refunded' | 'payment_not_by_hand' | null {
	if (payment.state === 'refunded' || payment.state === 'partRefunded') return 'payment_refunded';
	if (payment.state !== 'received') return 'payment_not_received';
	if (paise(payment.refundedINR ?? 0) > 0 || paise(payment.refundClaimedINR ?? 0) > 0) return 'payment_refunded';
	const own = {
		order: Object.hasOwn(TYPED_BY_HAND, payment.method),
		receipt: payment.method === 'onAccount',
		setOff: payment.method === 'setOff',
	};
	return own[from] ? null : 'payment_not_by_hand';
}

/** Why a bounce can't carry a day, or null: the bank's return day is never after today and never before the receipt. */
export function bounceDayRefusal(
	returnedOn: string,
	receivedOn: string,
	today: string,
): 'bounce_in_future' | 'bounce_before_receipt' | null {
	if (returnedOn > today) return 'bounce_in_future';
	return returnedOn < receivedOn ? 'bounce_before_receipt' : null;
}

/** The ways of paying a receipt's note begins with, on rows saved before the row kept its own. */
const NOTED_WAYS = ['upi', 'bankTransfer', 'cash', 'cheque'] as const;

/** How a receipt's money came and, when it was marked against a Payment methods row, that row. */
export interface ReceiptWay {
	method: NonNullable<LedgerEntry['method']>;
	methodId?: string;
	instrumentId?: string | null;
}

/**
 * How a business's receipt came, by its own row: what its money's bank or clearing is found by. Null when the row doesn't
 * say: nothing of it can be booked then, as its bank would be a guess. A card's row must name its machine.
 */
export function receiptWay(row: Pick<LedgerEntry, 'method' | 'note' | 'landsBy'>): ReceiptWay | null {
	const method = row.method ?? NOTED_WAYS.find((name) => (row.note ?? '').split(' · ')[0] === name);
	return method && (method !== 'card' || row.landsBy) ? { method, ...row.landsBy } : null;
}

/** The words a bounced receipt's row on the account begins with, and the return day read back from them. */
export const bouncedNote = (returnedOn: string, reason: string): string => `Returned on ${returnedOn}: ${reason}`;
export function returnedOnOf(rows: readonly Pick<LedgerEntry, 'kind' | 'note'>[]): string | null {
	const note = rows.find((row) => row.kind === 'receiptBounced')?.note;
	return /^Returned on (\d{4}-\d{2}-\d{2}): /.exec(note ?? '')?.[1] ?? null;
}

/** How a business's receipt was taken back, by its own rows on the account; null while it stands. */
export function receiptTakenBack(rows: readonly Pick<LedgerEntry, 'kind'>[]): ReceiptUndoWay | null {
	if (rows.some((row) => row.kind === 'receiptBounced')) return 'bounced';
	return rows.some((row) => row.kind === 'receiptReversed') ? 'entered_wrongly' : null;
}

/**
 * What a bounced receipt still settles: the TDS its customer deducted, which stands (the tax was deducted and is
 * ours to claim) while the money is owed again. The receipt's shares are un-allocated exactly as they were
 * allocated, and the TDS is put back on the same orders in the same order (oldest first, as the receipt settled
 * them), each up to what the receipt had settled on it. Whatever TDS no share takes stays on the account, as money a
 * receipt leaves over does. Amounts in rupees, worked in paise.
 */
export function tdsKeptShares(
	shares: readonly { orderId: string; amountINR: number }[],
	tdsINR: number,
): { orderId: string; amountINR: number }[] {
	let left = paise(tdsINR);
	const kept: { orderId: string; amountINR: number }[] = [];
	for (const share of shares) {
		if (left <= 0) break;
		const take = Math.min(left, paise(share.amountINR));
		if (take <= 0) continue;
		kept.push({ orderId: share.orderId, amountINR: take / 100 });
		left -= take;
	}
	return kept;
}

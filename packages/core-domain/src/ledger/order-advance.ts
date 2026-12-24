import type { JournalVoucher } from '@saha-textile/contracts';

/**
 * How an entry counts for one order's Customer advance. Most entries move the advance once (`net`). Money held on one
 * order and used on another is one voucher with a debit and a credit on the same ledger: the order it came to counts
 * its credit (`in`), the order it left counts its debit (`out`).
 */
export type AdvanceCount = 'net' | 'in' | 'out';

export interface AdvanceKey {
	key: string;
	counts: AdvanceCount;
	/** The key of an undo saved before undos were linked to what they undo; read only while the entry isn't reversed. */
	undoneApart: string | null;
}

/** The documents of one order whose entries move its Customer advance. */
export interface OrderAdvanceDocuments {
	orderId: string;
	payments: readonly { id: string; method: string }[];
	/** Payments on other orders that used money held on this one. */
	usedOnPaymentIds: readonly string[];
	invoiceIds: readonly string[];
	refundIds: readonly string[];
	disputeIds: readonly string[];
	debitNoteIds: readonly string[];
	giftCardIds: readonly string[];
}

/** The keys of every entry that moves an order's Customer advance, each with how it counts for this order. */
export function orderAdvanceKeys(order: OrderAdvanceDocuments): AdvanceKey[] {
	const net = (key: string): AdvanceKey => ({ key, counts: 'net', undoneApart: null });
	const receipt = (id: string, counts: AdvanceCount): AdvanceKey => ({
		key: `receipt:${id}`,
		counts,
		undoneApart: `receipt:${id}:void`,
	});
	return [
		...order.payments.map((p) => receipt(p.id, p.method === 'heldMoney' ? 'in' : 'net')),
		...order.usedOnPaymentIds.map((id) => receipt(id, 'out')),
		...order.invoiceIds.map((id) => net(`taxInvoice:${id}`)),
		...order.refundIds.map((id) => net(`refundVoucher:${id}`)),
		// A refund made in PayPal for a cancelled order still holding its payment, and a lost dispute settled from the
		// advance: both take the advance off, so a later invoice never uses it again.
		net(`paypalRefund:cancellation:${order.orderId}`),
		...order.disputeIds.map((id) => net(`paymentDispute:${id}:lost`)),
		// An extra charge's debit note takes the advance as an invoice does.
		...order.debitNoteIds.map((id) => net(`debitNote:${id}`)),
		// A gift card sold on the order moves its money to Gift cards outstanding, and back if its buyer has it refunded.
		...order.giftCardIds.flatMap((id) => [net(`giftCardSale:${id}`), net(`giftCardSale:${id}:undone`)]),
	];
}

type Entry = Pick<JournalVoucher, 'lines'> & Partial<Pick<JournalVoucher, 'reversedById'>>;

const side = (entry: Entry, ledgerId: string, take: 'debitPaise' | 'creditPaise'): number =>
	entry.lines.filter((line) => line.ledgerId === ledgerId).reduce((sum, line) => sum + line[take], 0);

/** What an entry put into the advance when it was posted (below zero: what it took out), in paise. */
export function advanceMoved(entry: Entry, counts: AdvanceCount, ledgerId: string): number {
	const [debit, credit] = [side(entry, ledgerId, 'debitPaise'), side(entry, ledgerId, 'creditPaise')];
	if (counts === 'in') return credit;
	return counts === 'out' ? -debit : credit - debit;
}

/**
 * What an entry still leaves in the advance. Whether it counts is read from the entry itself: once it is reversed it
 * leaves nothing, whichever action reversed it (voided, bounced, entered wrongly) and whatever key that reversal has.
 * An undo from before undos were linked isn't named on the entry; its own lines are taken off.
 */
export function advanceStanding(
	entry: Entry | null,
	undoneApart: Entry | null,
	counts: AdvanceCount,
	ledgerId: string,
): number {
	if (!entry || entry.reversedById) return 0;
	const moved = advanceMoved(entry, counts, ledgerId);
	if (!undoneApart) return moved;
	if (counts === 'in') return moved - side(undoneApart, ledgerId, 'debitPaise');
	if (counts === 'out') return moved + side(undoneApart, ledgerId, 'creditPaise');
	return moved + advanceMoved(undoneApart, 'net', ledgerId);
}

/** One entry of an order as the books took it, in the order they were posted. */
export interface AdvanceStep {
	number: string;
	/** `uses`: a tax invoice or debit note, which takes the advance held. `pays`: a receipt. `other`: anything else. */
	what: 'uses' | 'pays' | 'other';
	/** What it put into the advance (below zero: took out), in paise. */
	movedPaise: number;
	/** What it credited to Debtors, in paise (a receipt after the invoice). */
	toDebtorsPaise: number;
}

/**
 * The entries of one order that read its advance wrongly, found by adding the entries up again as they were posted:
 * an invoice or debit note that took more than was held, and a receipt put against Debtors while the advance was
 * already overdrawn (it fills that first).
 */
export function advanceReadWrongly(steps: readonly AdvanceStep[]): { number: string; paise: number }[] {
	const wrong: { number: string; paise: number }[] = [];
	let held = 0;
	for (const step of steps) {
		const paise =
			step.what === 'uses'
				? -step.movedPaise - Math.max(0, held)
				: step.what === 'pays'
					? Math.min(Math.max(0, -(held + step.movedPaise)), step.toDebtorsPaise)
					: 0;
		if (paise > 0) wrong.push({ number: step.number, paise });
		held += step.movedPaise;
	}
	return wrong;
}

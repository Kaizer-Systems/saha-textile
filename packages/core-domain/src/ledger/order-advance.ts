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
	payments: readonly { id: string; method: string; state?: string }[];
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

/**
 * What a receipt taken back left owed in Customers after its money was used, one entry for each day the debt arose on
 * (`debtLeftByTakeBack`), numbered from 1. An order's advance counts these entries with the rest: they stand for good,
 * so a later receipt is put against Customers.
 */
export const owedAgainKey = (paymentId: string, nth: number): string => `receipt:${paymentId}:owed:${nth}`;
/** Whether an entry is one of those, by its key. */
export const isOwedAgain = (key: string | null | undefined, paymentId: string): boolean =>
	!!key?.startsWith(`receipt:${paymentId}:owed:`);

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

/** What one standing entry leaves on a ledger at one place, on its own day (below zero: took out), in paise. */
export interface AdvanceMove {
	date: string;
	locationId: string;
	paise: number;
}

/** How an order's entries are read: one by its key, and the entries one payment posted. */
export interface AdvanceReader {
	byKey(key: string): Promise<JournalVoucher | null>;
	ofPayment(paymentId: string): Promise<JournalVoucher[]>;
}

/**
 * Every entry of an order that still stands on a ledger (its Customer advance, or Customers), place by place: what its
 * receipts, invoices, refunds, disputes, debit notes and gift cards left there, and what a receipt taken back left owed.
 * One read after the other: inside a posting's transaction these reads join its session, which takes one at a time.
 */
export async function advanceMoves(
	order: OrderAdvanceDocuments,
	read: AdvanceReader,
	ledgerId: string,
): Promise<AdvanceMove[]> {
	const moves: AdvanceMove[] = [];
	const add = (entry: JournalVoucher, apart: JournalVoucher | null, counts: AdvanceCount) => {
		for (const locationId of new Set(entry.lines.map((line) => line.locationId))) {
			const here = (one: JournalVoucher) => ({
				reversedById: one.reversedById,
				lines: one.lines.filter((line) => line.locationId === locationId),
			});
			const paise = advanceStanding(here(entry), apart ? here(apart) : null, counts, ledgerId);
			if (paise) moves.push({ date: entry.date, locationId, paise });
		}
	};
	for (const { key, counts, undoneApart } of orderAdvanceKeys(order)) {
		const entry = await read.byKey(key);
		if (entry && !entry.reversedById) add(entry, undoneApart ? await read.byKey(undoneApart) : null, counts);
	}
	// Only a payment taken back can have left a debt behind it.
	for (const payment of order.payments.filter(({ state }) => state === 'void'))
		for (const entry of await read.ofPayment(payment.id))
			if (isOwedAgain(entry.idempotencyKey, payment.id)) add(entry, null, 'net');
	return moves;
}

/** One entry to post for a receipt taken back: what the customer owes again from this day, place by place. */
export interface OwedAgain {
	date: string;
	places: { locationId: string; paise: number }[];
}

/**
 * A receipt taken back after its money was used (its order's invoice took it from the advance, a gift card was sold with
 * it, it was passed on to another order) leaves the order's advance below nothing. That is no advance: the customer owes
 * it again, on Customers. This says how much, from which day and at which places.
 *
 * - How much: what the advance is short of now, never more than the receipt had put into it (`putInPaise`). A shortage
 *   from before, or money of another receipt still held, is not this receipt's.
 * - From which day: the day it is taken back (`on`), or a later day on which its money was used (a cheque the bank
 *   returned before the invoice, entered after it): nothing was owed before that.
 * - Where: the places whose advance is below nothing, the one that used money last first, as money received pays the
 *   earliest invoice first.
 */
export function debtLeftByTakeBack(moves: readonly AdvanceMove[], on: string, putInPaise: number): OwedAgain[] {
	const total = (rows: readonly AdvanceMove[]) => rows.reduce((sum, row) => sum + row.paise, 0);
	const later = moves.map((move) => move.date).filter((date) => date > on);
	const days = [on, ...[...new Set(later)].sort()].map((date) => ({
		date,
		held: total(moves.filter((move) => move.date <= date)),
	}));
	// What is short on a day and on every day after it is owed from that day.
	const owed = days.map(({ date }, nth) => ({
		date,
		paise: Math.min(putInPaise, Math.max(0, -Math.max(...days.slice(nth).map((day) => day.held)))),
	}));
	const short = [...new Set(moves.map((move) => move.locationId))]
		.map((locationId) => {
			const here = moves.filter((move) => move.locationId === locationId);
			const used = here.filter((move) => move.paise < 0).map((move) => move.date);
			return { locationId, paise: -total(here), usedOn: used.sort().at(-1) };
		})
		.filter((place) => place.paise > 0)
		.sort((one, two) => String(two.usedOn).localeCompare(String(one.usedOn)));
	return owed
		.map(({ date, paise }, nth) => ({ date, paise: paise - (owed[nth - 1]?.paise ?? 0) }))
		.reverse()
		.map(({ date, paise }) => {
			let left = paise;
			const places = short.map((place) => {
				const here = Math.min(left, place.paise);
				left -= here;
				place.paise -= here;
				return { locationId: place.locationId, paise: here };
			});
			return { date, places: places.filter((place) => place.paise > 0) };
		})
		.filter(({ places }) => places.length > 0)
		.reverse();
}

/**
 * What each payment taken back on an order left on an advance that is short, the earliest first: at most what it had put
 * in, and together at most what is short. The customer owes it, and nothing says so on Customers yet. What is short for
 * another reason (a receipt saved before the books and never posted) is nobody's here.
 */
export function takenBackDebts<T extends { putInPaise: number }>(
	moves: readonly AdvanceMove[],
	taken: readonly T[],
): { from: T; owedPaise: number }[] {
	let shortPaise = -moves.reduce((sum, move) => sum + move.paise, 0);
	const owed: { from: T; owedPaise: number }[] = [];
	for (const from of taken) {
		const owedPaise = Math.min(from.putInPaise, Math.max(0, shortPaise));
		if (owedPaise > 0) owed.push({ from, owedPaise });
		shortPaise -= owedPaise;
	}
	return owed;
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

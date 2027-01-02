import type { GstReturnCredit } from '@saha-textile/contracts';

import { anyHead, eachHead, HEADS, nilHeads, wholeTax } from './credit-moves';
import type { BooksBill, TaxHeads } from './gstr2b-rules';

/**
 * Which bill of ours a supplier's credit or debit note is on, when our books don't say (no note of ours to the supplier
 * it settled, and none recorded on an expense bill). Pure; amounts are paise.
 *
 * A credit note and the void of the entry it cancels are one event: the credit claimed goes back once. So a credit note
 * is set against credit our books dropped (a claimed bill whose entry was voided, or entered again with less tax) where
 * it can be nothing else. Any other note waits until a person says which bill it is on, or that it is on none of them.
 */

/** A bill a note may be on. */
export interface NoteBill {
	billId: string;
	number: string;
	date: string;
	/** Its entry was voided or cancelled after a return claimed it. */
	gone: boolean;
}

/** What is known of a note's bill. */
export interface NoteTie {
	/** Null: on none of our bills, or not known (`how` null). */
	billId: string | null;
	/** `said` by a person; `only`: nothing else fits; null while nobody knows. */
	how: 'said' | 'only' | null;
	/** Nothing was recorded for the note either: the month's return waits for the answer. */
	asks: boolean;
	choices: NoteBill[];
}

export interface NoteCandidate extends NoteBill {
	supplierGstin: string;
	/** The most tax a note on it can carry. */
	whole: TaxHeads;
	/** The tax our books dropped after it was claimed, as claimed and as the supplier stated it; empty when none was. */
	dropped: readonly TaxHeads[];
}

/** Two amounts of tax are the same when each is within ₹1, as a bill and its 2B line are. */
const ROUNDING_PAISE = 100;
const same = (a: TaxHeads, b: TaxHeads) => HEADS.every((head) => Math.abs(a[head] - b[head]) <= ROUNDING_PAISE);

/**
 * The bills notes may be on: our posted ones, and those a return claimed that our books no longer hold. `idOf` is the
 * bill a claimed document is today, and `stated` its tax on the supplier's own 2B line.
 */
export function noteCandidates(input: {
	bills: readonly BooksBill[];
	claimed: readonly GstReturnCredit[];
	idOf: (one: GstReturnCredit) => string;
	stated: (one: { supplierGstin: string; number: string; date: string }) => TaxHeads | null;
}): NoteCandidate[] {
	const claims = new Map<string, { one: GstReturnCredit; tax: TaxHeads }>();
	for (const one of input.claimed) {
		const id = input.idOf(one);
		const had = claims.get(id)?.tax ?? nilHeads();
		claims.set(id, { one, tax: eachHead((head) => had[head] + one.tax[head]) });
	}
	const most = (...taxes: (TaxHeads | null | undefined)[]) =>
		eachHead((head) => Math.max(0, ...taxes.map((tax) => tax?.[head] ?? 0)));
	const posted = input.bills
		.filter((bill) => !bill.reverseCharge)
		.map((bill): NoteCandidate => {
			const claimed = claims.get(bill.entryId)?.tax;
			const dropped = eachHead((head) => Math.max(0, (claimed?.[head] ?? 0) - bill[head]));
			const document = { supplierGstin: bill.supplierGstin, number: bill.billNumber, date: bill.billDate };
			return {
				...document,
				billId: bill.entryId,
				gone: false,
				whole: most(wholeTax(bill), claimed, input.stated(document)),
				dropped: anyHead(dropped) ? [dropped] : [],
			};
		});
	const held = new Set(input.bills.map((bill) => bill.entryId));
	const gone = [...claims]
		.filter(([id]) => !held.has(id))
		.map(([billId, { one, tax }]): NoteCandidate => {
			const { supplierGstin, number, date } = one;
			const stated = input.stated(one);
			return {
				supplierGstin,
				number,
				date,
				billId,
				gone: true,
				whole: most(tax, stated),
				dropped: stated ? [tax, stated] : [tax],
			};
		});
	return [...gone, ...posted];
}

/** The bills one note can be on: its supplier's, dated by its day, with at least its tax on them. */
export function billsForNote(
	note: TaxHeads & { supplierGstin: string; date: string },
	candidates: readonly NoteCandidate[],
): NoteCandidate[] {
	return candidates.filter(
		(one) =>
			one.supplierGstin.toUpperCase() === note.supplierGstin.toUpperCase() &&
			one.date <= note.date &&
			HEADS.every((head) => note[head] <= one.whole[head] + ROUNDING_PAISE),
	);
}

/**
 * The bill a credit note can only be on, among those it can be on (`billsForNote`): one whose dropped credit is the
 * note's own amount, when no bill still standing is of that amount; or, for a part of a bill, a voided one when every
 * bill it can be on is voided, or the single bill there is when our books dropped credit on it. `taken`: the bills
 * other notes are on already.
 */
export function onlyBillOf(
	note: TaxHeads,
	among: readonly NoteCandidate[],
	taken: ReadonlySet<string>,
): NoteCandidate | null {
	const standing = among.some((one) => !one.dropped.length && same(one.whole, note));
	const exact = among.find((one) => !taken.has(one.billId) && one.dropped.some((tax) => same(tax, note)));
	if (exact && !standing) return exact;
	const [first] = among;
	if (!first) return null;
	return among.every((one) => one.gone) || (among.length === 1 && first.dropped.length) ? first : null;
}

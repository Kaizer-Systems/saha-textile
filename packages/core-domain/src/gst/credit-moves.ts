import type { GstReturnCredit } from '@saha-textile/contracts';

import type { TaxHeads } from './gstr2b-rules';
import { monthEnd, monthPlus } from '../days/days';

/**
 * What a GSTR-3B does to the credit of each supplier's document, and what stands on a document after the returns that
 * touched it. Pure; amounts are paise. A return's own list (`GstReturnCredit`) says what it really claimed and took back,
 * bill by bill, so a later return never works that out again from the books as they are by then:
 *
 * - credit is taken back for an unpaid bill (rule 37) only as far as it was claimed, and comes back on payment only as
 *   far as it was taken back;
 * - a bill cancelled, or entered again with less tax, after its credit was claimed gives the difference back, once.
 */

export const HEADS = ['igst', 'cgst', 'sgst'] as const;
export const nilHeads = (): TaxHeads => ({ igst: 0, cgst: 0, sgst: 0 });
export const eachHead = (of: (head: keyof TaxHeads) => number): TaxHeads => ({
	igst: of('igst'),
	cgst: of('cgst'),
	sgst: of('sgst'),
});
export const anyHead = (tax: TaxHeads): boolean => HEADS.some((head) => tax[head] !== 0);
/** A bill's whole GST, as its supplier reports it: what may be claimed, and the part that never can (s.17(5)). */
export const wholeTax = (bill: TaxHeads & { blocked?: TaxHeads }): TaxHeads =>
	eachHead((head) => bill[head] + (bill.blocked?.[head] ?? 0));

/** A posted bill as rule 37 looks at it (paise). */
export interface Rule37Bill {
	entryId: string;
	billDate: string;
	totalPaise: number;
	/** Credit and debit notes against it, which lower what is owed. */
	creditedPaise: number;
	payments: readonly { paidOn: string; paise: number }[];
	/** The day its unpaid limit ends (core `unpaidLimitDay` over the RS-GST rule set: the bill's date plus its days). */
	dueOn: string;
}

/** A bill's credit rule 37 takes back in the month, and the day its unpaid limit ended (paise). */
export interface Rule37Reversal {
	entryId: string;
	dueOn: string;
	tax: TaxHeads;
}

/**
 * Rule 37(2), as amended from 1 October 2022: a bill not paid in full by the day its unpaid limit ends (`dueOn`) has the
 * credit on the part unpaid then taken back in the return for the month after the one the limit ends in (4B(2)). Paying
 * it later brings that credit back (4A(5), shown in 4D(1)): in the reversal month for what was paid from the day after to
 * its end, then in the month paid. `credit` is the credit standing on the bill, `held` what earlier returns took back of
 * it and did not yet give again; a payment turned round later takes its part back once more.
 */
export function unpaidCredit(
	bill: Rule37Bill,
	credit: TaxHeads,
	held: TaxHeads,
	month: string,
): { taken: TaxHeads; back: TaxHeads } {
	const reverseIn = monthPlus(bill.dueOn.slice(0, 7), 1);
	if (reverseIn > month || bill.totalPaise <= 0) return { taken: nilHeads(), back: { ...held } };
	const owedOn = (day: string) =>
		Math.max(
			0,
			bill.totalPaise -
				bill.creditedPaise -
				bill.payments.filter((p) => p.paidOn <= day).reduce((sum, p) => sum + p.paise, 0),
		);
	const part = (owed: number) => eachHead((head) => Math.round((credit[head] * owed) / bill.totalPaise));
	const stays = part(owedOn(monthEnd(month)));
	if (reverseIn === month && !anyHead(held)) {
		const taken = part(owedOn(bill.dueOn));
		return { taken, back: eachHead((head) => taken[head] - stays[head]) };
	}
	return {
		taken: eachHead((head) => Math.max(0, stays[head] - held[head])),
		back: eachHead((head) => Math.max(0, held[head] - stays[head])),
	};
}

/**
 * One document's credit in a month's return, after what 2B gave it: rule 37's part, and what the return gives back
 * because our books hold less tax for the document than was claimed (`books`: the bill's tax today, null once it is
 * cancelled). Credit rule 37 already took back is not given back a second time: the two are set against each other.
 */
export function settleDocument(input: {
	claimed: TaxHeads;
	held: TaxHeads;
	books: TaxHeads | null;
	unpaid: Rule37Bill | null;
	month: string;
}): { changed: TaxHeads; taken: TaxHeads; back: TaxHeads } {
	const books = input.books ?? nilHeads();
	const standing = eachHead((head) => Math.min(input.claimed[head], books[head]));
	const rule = input.unpaid
		? unpaidCredit(input.unpaid, standing, input.held, input.month)
		: { taken: nilHeads(), back: { ...input.held } };
	const over = eachHead((head) => Math.max(0, input.claimed[head] - books[head]));
	const both = eachHead((head) => Math.min(rule.back[head], over[head]));
	return {
		changed: eachHead((head) => over[head] - both[head]),
		taken: rule.taken,
		back: eachHead((head) => rule.back[head] - both[head]),
	};
}

/**
 * What the approved returns' lists leave standing on one bill, all heads together, and the return that first claimed it:
 * what cancelling the bill gives back in the next return, less what a supplier's note set against it took back already.
 * The part that is never credit (s.17(5)) was taken back in the return that showed it. Null when nothing stands.
 */
export function claimedOnBill(
	returns: readonly { months: readonly string[]; credit: readonly GstReturnCredit[] }[],
	billId: string,
): { month: string; tax: number } | null {
	const rows = returns.flatMap(({ months, credit }) =>
		credit
			.filter((one) => one.billId === billId && one.why !== 'blocked')
			.map((one) => ({ month: [...months].sort().at(-1) as string, tax: one.tax, why: one.why })),
	);
	const tax = rows.reduce((sum, row) => sum + row.tax.igst + row.tax.cgst + row.tax.sgst, 0);
	const claims = rows.filter(({ why }) => why === 'claimed').map(({ month }) => month);
	return tax > 0 && claims.length ? { month: claims.sort()[0] as string, tax } : null;
}

/** A return's credit list added up, by head: 2B's claims and notes, and what it took back and gave again. */
export function creditTotals(credit: readonly GstReturnCredit[]): {
	/** 4(A)(5) from 2B: bills claimed, less (or with) the suppliers' notes. */
	from2b: TaxHeads;
	/** Tax that is never credit (s.17(5)): in 4(A)(5) with what 2B gives, and out again in 4(B)(1). */
	blocked: TaxHeads;
	/** Given back because a claimed bill was cancelled or changed. */
	changed: TaxHeads;
	/** Rule 37: taken back on unpaid bills, and claimed again on paying them. */
	unpaid: TaxHeads;
	paid: TaxHeads;
} {
	const of = (why: readonly GstReturnCredit['why'][], sign: 1 | -1) =>
		eachHead((head) =>
			credit.filter((one) => why.includes(one.why)).reduce((sum, one) => sum + sign * one.tax[head], 0),
		);
	return {
		from2b: of(['claimed', 'note'], 1),
		blocked: of(['blocked', 'note_blocked'], 1),
		changed: of(['changed'], -1),
		unpaid: of(['unpaid'], -1),
		paid: of(['paid'], 1),
	};
}

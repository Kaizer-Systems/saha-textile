import { unpaidCredit, type Rule37Bill, type Rule37Reversal } from '../src/gst/credit-moves';
import type { TaxHeads } from '../src/gst/gstr2b-rules';

/** A bill whose whole credit an earlier return claimed. */
export type ClaimedBill = Rule37Bill & { tax: TaxHeads };

const add = (a: TaxHeads, b: TaxHeads, sign = 1): TaxHeads => ({
	igst: a.igst + sign * b.igst,
	cgst: a.cgst + sign * b.cgst,
	sgst: a.sgst + sign * b.sgst,
});
const total = (tax: TaxHeads) => tax.igst + tax.cgst + tax.sgst;
const nil = (): TaxHeads => ({ igst: 0, cgst: 0, sgst: 0 });
const nextMonth = (month: string) =>
	new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7);

/** Rule 37 in one month's return over bills claimed in full, each month's return before it made in its turn. */
export function rule37(bills: readonly ClaimedBill[], month: string) {
	let reversed = nil();
	let reclaimed = nil();
	const entries: { entryId: string; reversed: number; reclaimed: number }[] = [];
	const reversals: Rule37Reversal[] = [];
	for (const bill of bills) {
		let held = nil();
		let now = { taken: nil(), back: nil() };
		for (let at = bill.dueOn.slice(0, 7); at <= month; at = nextMonth(at)) {
			now = unpaidCredit(bill, bill.tax, held, at);
			held = add(add(held, now.taken), now.back, -1);
		}
		if (!total(now.taken) && !total(now.back)) continue;
		reversed = add(reversed, now.taken);
		reclaimed = add(reclaimed, now.back);
		entries.push({ entryId: bill.entryId, reversed: total(now.taken), reclaimed: total(now.back) });
		if (total(now.taken)) reversals.push({ entryId: bill.entryId, dueOn: bill.dueOn, tax: now.taken });
	}
	return { reversed, reclaimed, entries, reversals };
}

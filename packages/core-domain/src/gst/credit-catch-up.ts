import type { GstReturnCredit, TaxRuleEntry } from '@saha-textile/contracts';

import { eachHead, HEADS, nextMonth, nilHeads, type Rule37Bill } from './credit-moves';
import { creditNotAsFiled } from './filed-outside';
import { match2b, type BooksBill, type CreditByReturn, type Match2bInput, type TaxHeads } from './gstr2b-rules';
import { reversalGrounds } from './gstr3b-rules';

/**
 * The credit list of a GSTR-3B approved before returns kept one (release step 0103): worked out again from the bills as
 * they stood when it was approved, with the rules of that day, and compared with the figures the return holds. Pure;
 * amounts are paise. Those rules differ from today's in four places, so that the list says what was really filed:
 *
 * - a bill booked after its month's return was claimed whole in the return of the month its claim voucher is dated;
 * - a bill counted from its own day, whenever its goods came;
 * - rule 37 took back, and gave again on payment, the credit of every unpaid bill, claimed or not;
 * - a supplier's note tied to no bill counted as accepted, and was not asked about.
 */

const add = (a: TaxHeads, b: TaxHeads, sign: 1 | -1 = 1): TaxHeads => eachHead((head) => a[head] + sign * b[head]);
const lastDay = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** A return as it was approved, as far as its bills' credit goes. */
interface ApprovedReturn {
	month: string;
	portal: Readonly<Record<string, unknown>>;
	adjustments: readonly (TaxHeads & { table: string; reversal?: string | null })[];
}

/** One row of the portal file's table 4, in paise. */
function tableRow(portal: Readonly<Record<string, unknown>>, list: string, ty: string): TaxHeads {
	const rows = (portal['itc_elg'] as Record<string, { ty: string; iamt: number; camt: number; samt: number }[]>)?.[
		list
	];
	const found = rows?.find((one) => one.ty === ty);
	const paise = (inr: number | undefined) => Math.round((inr ?? 0) * 100);
	return { igst: paise(found?.iamt), cgst: paise(found?.camt), sgst: paise(found?.samt) };
}

/** What a return's own figures say its suppliers' bills gave: 4(A)(5) less 4(B)(2), without the lines typed on it. */
export function billCreditOf(draft: ApprovedReturn, rules: readonly TaxRuleEntry[]): TaxHeads {
	const rowOf = new Map(reversalGrounds(draft.month, rules).map((ground) => [ground.code, ground.row]));
	const typed = draft.adjustments.reduce((sum, one) => {
		if (one.table === '4A' || one.table === '4D1') return add(sum, one);
		return one.table === '4B' && rowOf.get(one.reversal ?? '') === 2 ? add(sum, one, -1) : sum;
	}, nilHeads());
	const net = add(tableRow(draft.portal, 'itc_avl', 'OTH'), tableRow(draft.portal, 'itc_rev', 'OTH'), -1);
	return add(net, typed, -1);
}

/** Rule 37 as those returns counted it: the credit taken back on a bill in a month, and the credit given again. */
function rule37OnEveryBill(bill: Rule37Bill, tax: TaxHeads, month: string): { taken: TaxHeads; back: TaxHeads } {
	const none = { taken: nilHeads(), back: nilHeads() };
	const reverseIn = nextMonth(bill.dueOn.slice(0, 7));
	if (reverseIn > month || bill.totalPaise <= 0) return none;
	const paid = (after: string, by: string) =>
		bill.payments.filter((p) => p.paidOn > after && p.paidOn <= by).reduce((sum, p) => sum + p.paise, 0);
	const owedAtDue = Math.max(0, bill.totalPaise - bill.creditedPaise - paid('', bill.dueOn));
	const part = (amount: number) => eachHead((head) => Math.round((tax[head] * amount) / bill.totalPaise));
	const here = reverseIn === month;
	const before = here ? bill.dueOn : lastDay(previous(month));
	const earlier = here ? 0 : paid(bill.dueOn, before);
	return {
		taken: here ? part(owedAtDue) : none.taken,
		back: part(Math.max(0, Math.min(paid(before, lastDay(month)), owedAtDue - earlier))),
	};
}
const previous = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};

export function creditOfApprovedReturn(
	input: Omit<Match2bInput, 'month' | 'returns' | 'unpaid'> & {
		/** The months the return covers, and what the returns before it did. */
		months: readonly string[];
		earlier: readonly CreditByReturn[];
		draft: ApprovedReturn;
		/** Each bill booked late whose credit its claim voucher moved: the voucher's day and the tax. */
		late: readonly { billId: string; date: string; tax: TaxHeads }[];
		/** Rule 37's view of every bill with credit whose unpaid limit has ended by the return's last day. */
		unpaid: ReadonlyMap<string, Rule37Bill>;
	},
): { credit: GstReturnCredit[]; differs: TaxHeads | null } {
	const { months, earlier, draft, late, unpaid, ...match } = input;
	/** Each month's own list: the later months of a quarter start from the earlier ones'. */
	const done: { months: string[]; credit: GstReturnCredit[] }[] = [];
	const bills = input.bills.map((bill) => ({ ...bill, creditFrom: bill.billDate }));
	const lateIds = new Set(late.map(({ billId }) => billId));
	const billById = new Map(input.bills.map((bill) => [bill.entryId, bill]));
	const row = (why: GstReturnCredit['why'], bill: BooksBill, tax: TaxHeads): GstReturnCredit[] =>
		HEADS.some((head) => tax[head] !== 0)
			? [
					{
						why,
						supplierGstin: bill.supplierGstin,
						supplierName: bill.supplierName,
						number: bill.billNumber,
						date: bill.billDate,
						billId: bill.entryId,
						tax,
					},
				]
			: [];
	for (const month of [...months].sort()) {
		const found = match2b({
			...match,
			bills,
			imports: input.imports.filter((one) => one.month <= month),
			month,
			returns: [...earlier, ...done],
			tieNotes: false,
		}).credit;
		const credit = found.filter((one) => one.why === 'note' || !lateIds.has(one.billId ?? ''));
		for (const claim of late) {
			const bill = billById.get(claim.billId);
			if (bill && claim.date.slice(0, 7) === month) credit.push(...row('claimed', bill, claim.tax));
		}
		for (const [id, bill] of unpaid) {
			const books = billById.get(id);
			if (!books || books.reverseCharge) continue;
			const { taken, back } = rule37OnEveryBill(bill, books, month);
			const given = eachHead((head) => 0 - taken[head]);
			credit.push(...row('unpaid', books, given), ...row('paid', books, back));
		}
		done.push({ months: [month], credit });
	}
	const credit = done.flatMap((one) => one.credit);
	return { credit, differs: creditNotAsFiled(billCreditOf(draft, input.rules ?? []), credit) };
}

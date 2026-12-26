import type {
	TaxRuleEntry,
	TdsChallan,
	TdsDeduction,
	TdsFiledChange,
	TdsFiledReturn,
	TdsFiling,
} from '@saha-textile/contracts';

import { istDay, monthEnd, monthPlus } from '../days/days';
import { roundMoney } from '../pricing/money';
import { incomeTaxYearOf } from '../templates/law-values';
import { entryInForce } from '../templates/rule-lookup';
import { tdsDueOn } from './tds-due-rules';

/**
 * A quarter's TDS return once it is filed (approved "TDS return filed", 26 December 2026). Filing never shuts the
 * quarter: a payment that comes to light later is entered on its own day, and a deduction or a challan can still be
 * undone. The return keeps what it held; whatever came after it is listed for the next correction statement.
 */

/** A quarter's deductions, undone ones too, and the challans of its months for the sections it deducted under. */
export interface TdsQuarterPapers {
	deductions: readonly TdsDeduction[];
	challans: readonly TdsChallan[];
}

/** The challans that belong in a quarter's return: salary TDS has a return of its own, so its section is left out. */
export function challansOfReturn(
	deductions: readonly Pick<TdsDeduction, 'code'>[],
	challans: readonly TdsChallan[],
	quarter: { from: string; to: string },
): TdsChallan[] {
	const codes = new Set(deductions.map((d) => d.code));
	const [first, last] = [quarter.from.slice(0, 7), quarter.to.slice(0, 7)];
	return challans.filter((c) => codes.has(c.code) && c.month >= first && c.month <= last);
}

const enteredBy = (at: string, day: string) => istDay(new Date(at)) <= day;

/**
 * What a return filed on a day held: the deductions and challans entered by the end of that day and not undone by then.
 * A deduction undone before the moment of undoing was kept counts as undone before the return.
 */
export function tdsReturnOn(
	{ deductions, challans }: TdsQuarterPapers,
	day: string,
): Pick<TdsFiledReturn, 'count' | 'amountINR' | 'deductionIds' | 'challanIds'> {
	const held = deductions.filter(
		(d) => enteredBy(d.createdAt, day) && (!d.reversed || (!!d.undone && !enteredBy(d.undone.at, day))),
	);
	return {
		count: held.length,
		amountINR: roundMoney(held.reduce((sum, d) => sum + d.amountINR, 0)),
		deductionIds: held.map((d) => d.id),
		challanIds: challans
			.filter((c) => enteredBy(c.createdAt, day) && (!c.undone || !enteredBy(c.undone.at, day)))
			.map((c) => c.id),
	};
}

/** A change after the filing, with the id of who made it; the name is the reader's to find. */
export type TdsChangeAfter = Omit<TdsFiledChange, 'by'> & { by: string | null };

/**
 * What changed in a quarter after what was filed last, oldest first: deductions that stand and weren't in it, and
 * deductions and challans that were in it and have been undone. Read each time from the papers themselves, never kept:
 * one entered and undone again before the correction is on no list, because the portal never saw it.
 */
export function changedAfterFiling(
	{ deductions, challans }: TdsQuarterPapers,
	filed: Pick<TdsFiledReturn, 'deductionIds' | 'challanIds'>,
): TdsChangeAfter[] {
	const held = new Set(filed.deductionIds);
	const paid = new Set(filed.challanIds);
	const deducted = deductions.flatMap((d): TdsChangeAfter[] => {
		const about = {
			id: d.id,
			number: d.source.number,
			day: d.date,
			partyName: d.partyName,
			amountINR: d.amountINR,
		};
		if (!held.has(d.id))
			return d.reversed ? [] : [{ ...about, kind: 'deduction', at: d.createdAt, by: d.createdBy }];
		return d.undone ? [{ ...about, kind: 'deduction_undone', at: d.undone.at, by: d.undone.by }] : [];
	});
	const undone = challans.flatMap((c): TdsChangeAfter[] =>
		c.undone && paid.has(c.id)
			? [
					{
						id: c.id,
						kind: 'challan_undone',
						at: c.undone.at,
						number: c.cin,
						day: c.paidOn,
						partyName: null,
						amountINR: c.amountINR,
						by: c.undone.by,
					},
				]
			: [],
	);
	return [...deducted, ...undone].sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * The last day a correction of a quarter's return is taken: the law's count of years (`tds_correction_years`, in force
 * on the quarter's last day) from the end of the income-tax year in which the return fell due. Null when the rule sets
 * hold no limit, due day or income-tax year for the quarter: no day is then guessed.
 */
export function tdsCorrectionUntil(
	lawYears: readonly TaxRuleEntry[],
	dueRules: readonly TaxRuleEntry[],
	quarterEnd: string,
): string | null {
	const years = entryInForce(lawYears, 'tds_correction_years', quarterEnd)?.count?.value;
	const due = tdsDueOn(dueRules, 'TDS-RETURN', quarterEnd.slice(0, 7));
	const year = due ? incomeTaxYearOf(lawYears, due) : null;
	return years && year ? monthEnd(monthPlus(year.to.slice(0, 7), years * 12)) : null;
}

/** What the portal holds of a quarter: its last correction, else its return. */
export const standingReturn = (filing: Pick<TdsFiling, 'returns'>): TdsFiledReturn =>
	filing.returns.at(-1) as TdsFiledReturn;

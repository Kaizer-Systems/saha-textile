import type { CommissionPayWhen } from '@saha-textile/contracts';

import { addDays } from '../purchasing/fiscal-year';
import { monthPlus } from '../days/days';

/**
 * When a commission is paid (decision S6, owner 23 Dec 2026): earned on the bill; the pay date is the sale date plus
 * the rule's delay ("in the month of the sale" is no delay), never earlier than the end of the return window (the
 * line's own window when it has one, else the shop's). The payroll run of the month the pay date falls in takes it;
 * when that month's run is already approved, the next run that isn't.
 */
export function commissionPayDate(saleDate: string, pay: CommissionPayWhen, returnWindowDays: number): string {
	const delay = pay.after === 'days' ? (pay.days ?? 0) : 0;
	const byRule = addDays(saleDate, delay);
	const windowEnds = addDays(saleDate, returnWindowDays);
	return byRule > windowEnds ? byRule : windowEnds;
}

/**
 * The payroll month a pay date reaches: its own month, or the first month after it whose run isn't approved yet (an
 * entry is never paid twice and never lost).
 */
export function payrollMonthOf(payDate: string, approvedMonths: ReadonlySet<string>): string {
	let month = payDate.slice(0, 7);
	while (approvedMonths.has(month)) month = monthPlus(month, 1);
	return month;
}

/**
 * Shares a whole number of paise over weights by largest remainder, so the shares add up to the total exactly (a cap
 * per bill spread over the bill's lines). Weights of nothing share nothing.
 */
export function sharePaise(totalPaise: number, weights: readonly number[]): number[] {
	const sum = weights.reduce((s, w) => s + w, 0);
	if (sum <= 0) return weights.map(() => 0);
	const raw = weights.map((w) => (totalPaise * w) / sum);
	const floors = raw.map((r) => Math.floor(r));
	let left = totalPaise - floors.reduce((s, f) => s + f, 0);
	const order = raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
	for (const { i } of order) {
		if (left <= 0) break;
		floors[i] = (floors[i] as number) + 1;
		left -= 1;
	}
	return floors;
}

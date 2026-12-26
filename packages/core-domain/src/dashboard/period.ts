import type { DashboardMonthlyQuery, DashboardPeriodQuery, DashboardRange } from '@saha-textile/contracts';

import { addDays, dayBefore, firstMomentAfter, firstMomentOf, istDay, monthEnd, monthPlus } from '../days/days';
import { weekStart } from '../insights/periods';
import { financialYearOfDay } from '../purchasing/fiscal-year';

function range(from: Date | string, to: Date | string): DashboardRange {
	return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/**
 * Turns a period choice into the exact instants to read: `from` inclusive, `to` exclusive.
 *
 * `last_12_months` is this calendar month and the eleven before it, so the Total Revenue tile
 * and the Monthly Revenue chart add up to the same figure. Quarters are calendar quarters and
 * a week starts on Monday. Periods that are still running end at `now`.
 */
export function resolveDashboardPeriod(query: DashboardPeriodQuery, now: Date): DashboardRange {
	const today = istDay(now);
	const month = today.slice(0, 7);
	const quarterStart = monthPlus(month, -((Number(month.slice(5, 7)) - 1) % 3));
	const monthStarts = (which: string) => firstMomentOf(`${which}-01`);

	switch (query.period) {
		case 'custom':
			// The contract refuses a custom period without both days.
			return range(firstMomentOf(query.from as string), firstMomentAfter(query.to as string));
		case 'last_30_days':
			return range(firstMomentOf(addDays(today, -29)), now);
		case 'last_month':
			return range(monthStarts(monthPlus(month, -1)), monthStarts(month));
		case 'last_quarter':
			return range(monthStarts(monthPlus(quarterStart, -3)), monthStarts(quarterStart));
		case 'current_quarter':
			return range(monthStarts(quarterStart), now);
		case 'today':
			return range(firstMomentOf(today), now);
		case 'last_week': {
			const thisMonday = weekStart(today);
			return range(firstMomentOf(addDays(thisMonday, -7)), firstMomentOf(thisMonday));
		}
		case 'this_year':
			return range(monthStarts(`${today.slice(0, 4)}-01`), now);
		case 'last_12_months':
			return range(monthStarts(monthPlus(month, -11)), now);
	}
}

/** The twelve `YYYY-MM` months of the chart, oldest first, ending with this month in India. */
export function dashboardChartMonths(now: Date): string[] {
	const month = istDay(now).slice(0, 7);
	return Array.from({ length: 12 }, (_, index) => monthPlus(month, index - 11));
}

/** Every `YYYY-MM` from the first month to the last, both included. */
function monthsFrom(first: string, last: string): string[] {
	const months: string[] = [];
	for (let month = first; month <= last; month = monthPlus(month, 1)) months.push(month);
	return months;
}

/**
 * The Monthly Revenue chart's period (da-period, 19 Dec 2026): the exact instants to read and the months to draw,
 * oldest first. The financial years start on the 1st of `yearStartMonth`, the company's own setting, so none is
 * assumed here; this one is running and ends now, the last one is whole. A custom period draws every month it touches.
 */
export function resolveDashboardMonths(
	query: DashboardMonthlyQuery,
	now: Date,
	yearStartMonth: number,
): { range: DashboardRange; months: string[] } {
	const today = istDay(now);
	const thisYear = financialYearOfDay(today, yearStartMonth);
	switch (query.period) {
		case 'custom': {
			// The contract refuses a custom period without both days.
			const from = query.from as string;
			const to = query.to as string;
			return {
				range: range(firstMomentOf(from), firstMomentAfter(to)),
				months: monthsFrom(from.slice(0, 7), to.slice(0, 7)),
			};
		}
		case 'this_fy':
			return {
				range: range(firstMomentOf(thisYear.from), now),
				months: monthsFrom(thisYear.from.slice(0, 7), today.slice(0, 7)),
			};
		case 'last_fy': {
			const lastYear = financialYearOfDay(dayBefore(thisYear.from), yearStartMonth);
			return {
				range: range(firstMomentOf(lastYear.from), firstMomentOf(thisYear.from)),
				months: monthsFrom(lastYear.from.slice(0, 7), lastYear.to.slice(0, 7)),
			};
		}
		case 'last_12_months':
			return {
				range: resolveDashboardPeriod({ period: 'last_12_months' }, now),
				months: dashboardChartMonths(now),
			};
	}
}

/** The same month a year earlier: `2026-05` → `2025-05`. */
export function monthAYearEarlier(month: string): string {
	return `${Number(month.slice(0, 4)) - 1}${month.slice(4)}`;
}

/**
 * The whole months a year before the chart's months (da-line, "the same month last year"): from the first one's
 * first day to the day after the last one, in India. A running month is compared with the whole of last year's.
 */
export function yearEarlierRange(months: readonly string[]): DashboardRange {
	const first = monthAYearEarlier(months[0] as string);
	const last = monthAYearEarlier(months[months.length - 1] as string);
	return range(firstMomentOf(`${first}-01`), firstMomentAfter(monthEnd(last)));
}

import { addDays, dayAfter, dayBefore, monthEnd, monthPlus, yearBefore } from '@saha-textile/core-domain/days';
import { financialYearOfDay, istDay } from '@saha-textile/core-domain/purchasing';

import { yearStartMonth } from '@core/accounts/company-year';

import type { PeriodChoice, PeriodPreset } from '@shared/ui/period-picker/period-picker';

/**
 * The India days a period covers on the accounts lists (accounts brief A). This and last financial year are the
 * company's books years, from Settings › Company's year start as `/me` sent it (owner lock, 12 Dec 2026: no month
 * written here); the quarters are the calendar's.
 */
export function accountsRange(
	choice: PeriodChoice,
	now = new Date(),
	startMonth = yearStartMonth(),
): { from: string; to: string } {
	const today = istDay(now);
	const month = today.slice(0, 7);
	const year = financialYearOfDay(today, startMonth);
	const quarter = monthPlus(month, -((Number(month.slice(5)) - 1) % 3));
	switch (choice.period) {
		case 'custom':
			return { from: choice.from ?? today, to: choice.to ?? today };
		case 'today':
			return { from: today, to: today };
		case 'last_7_days':
			return { from: addDays(today, -6), to: today };
		case 'last_30_days':
			return { from: addDays(today, -29), to: today };
		case 'this_month':
			return { from: `${month}-01`, to: today };
		case 'last_month':
			return { from: `${monthPlus(month, -1)}-01`, to: monthEnd(monthPlus(month, -1)) };
		case 'current_quarter':
			return { from: `${quarter}-01`, to: today };
		case 'last_quarter':
			return { from: `${monthPlus(quarter, -3)}-01`, to: monthEnd(monthPlus(quarter, -1)) };
		case 'this_fy':
			return { from: year.from, to: today };
		case 'last_fy': {
			const last = financialYearOfDay(dayBefore(year.from), startMonth);
			return { from: last.from, to: last.to };
		}
		default:
			return { from: dayAfter(yearBefore(today)), to: today };
	}
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "24 Oct – 23 Nov 2026", "1 Apr 2025 – 31 Mar 2026": the days a period covers, as the period menu shows them. */
export function rangeText(range: { from: string; to: string }): string {
	const [fy, fm, fd] = range.from.split('-').map(Number) as [number, number, number];
	const [ty, tm, td] = range.to.split('-').map(Number) as [number, number, number];
	const to = `${td} ${MONTHS[tm - 1]} ${ty}`;
	if (range.from === range.to) return to;
	return `${fd} ${MONTHS[fm - 1]}${fy === ty ? '' : ` ${fy}`} – ${to}`;
}

/** The period menu's hint beside each choice (none beside Custom range, which shows its own). */
export function accountsHint(preset: PeriodPreset, now = new Date()): string | null {
	return preset === 'custom' ? null : rangeText(accountsRange({ period: preset }, now));
}

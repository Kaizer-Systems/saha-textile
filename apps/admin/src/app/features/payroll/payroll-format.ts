import { booksRefusalKey } from '@core/accounts/books-refusal';
import { apiIssueParams, apiProblem, rupees } from '@core/purchasing/purchasing-format';
import { monthName } from '@features/accounts/accounts-overview';

import type { StatutoryReturn } from '@saha-textile/contracts';

/** "November 2026" for 2026-11, in the reader's language (digits stay English). */
export function monthLabel(month: string, lang: string): string {
	return `${monthName(month, lang)} ${month.slice(0, 4)}`;
}

/** K2 A: "Nov 2026", a month's short name for a toolbar short of room (digits stay English). */
export function monthShortLabel(month: string, lang: string): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString(lang === 'bn' ? 'bn-IN' : 'en-GB', {
		month: 'short',
		timeZone: 'UTC',
	});
	return `${name} ${month.slice(0, 4)}`;
}

/** A return's period: its month, or a TDS quarter as "October 2026 – December 2026". */
export function periodLabel(r: Pick<StatutoryReturn, 'period' | 'periodTo'>, lang: string): string {
	return r.period === r.periodTo
		? monthLabel(r.period, lang)
		: `${monthLabel(r.period, lang)} – ${monthLabel(r.periodTo, lang)}`;
}

/**
 * Why a payroll step was refused, in words, with the figures the answer names: an amount in rupees, a month by name. A
 * refusal of the books themselves (cash that is not there, the day's cash limit, a locked month) keeps their words.
 */
export function payrollRefusal(
	error: unknown,
	translate: (key: string, params: Record<string, string>) => string,
	lang: string,
): string {
	const code = apiProblem(error, 'failed');
	const values = apiIssueParams(error);
	const books = booksRefusalKey(code, values);
	if (books) return translate(books.key, books.params);
	const params = Object.entries(values).map(([key, value]) => [
		key,
		key.endsWith('INR') ? rupees(Number(value)) : key === 'month' ? monthLabel(String(value), lang) : String(value),
	]);
	return translate(`payroll_problem_${code}`, Object.fromEntries(params));
}

/** Due returns first (ready, then later), then filed ones, each in due order. */
export function splitReturns(rows: readonly StatutoryReturn[]): { due: StatutoryReturn[]; filed: StatutoryReturn[] } {
	return { due: rows.filter((r) => r.status !== 'filed'), filed: rows.filter((r) => r.status === 'filed') };
}

import { isRealDay } from '@saha-textile/core-domain/days';
import { lostCodeOf } from '@saha-textile/http-transport';

import { booksRefusalKey, refusalCode } from '@core/accounts/books-refusal';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { apiIssueParams, rupees } from '@core/purchasing/purchasing-format';
import { monthName } from '@features/accounts/accounts-overview';
import { BookOnDeclined } from '@features/accounts/book-on';
import { saidRefusalKey } from '@shared/util/said-refusals';

import type { TranslocoService } from '@jsverse/transloco';
import type { StatutoryReturn } from '@saha-textile/contracts';

/** "November 2026" for 2026-11, in the reader's language (digits stay English). */
export function monthLabel(month: string, lang: string): string {
	return `${monthName(month, lang)} ${month.slice(0, 4)}`;
}

/**
 * `monthLabel` for a month of a saved record. One there isn't, saved before it was refused, is said by its number
 * ("Month 13 of 2026"): a browser would call it January.
 */
export function savedMonth(month: string, transloco: Pick<TranslocoService, 'translate' | 'getActiveLang'>): string {
	if (isRealDay(`${month}-01`)) return monthLabel(month, transloco.getActiveLang());
	const [year, number] = month.split('-');
	return transloco.translate('old_days_month', { month: Number(number), year });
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

/** A return's name, with the form the law names it by for its period when it has one: "TDS on salary · Form 138". */
export function returnName(
	r: { kind: string; form?: string | undefined },
	transloco: Pick<TranslocoService, 'translate'>,
): string {
	const name = transloco.translate(`payroll_return_${r.kind}`);
	return r.form ? `${name} · ${transloco.translate('tds_form', { form: r.form })}` : name;
}

/**
 * Why a payroll step was refused, in words, with the figures the answer names: an amount in rupees, a month by name. A
 * day the date rules refuse is said as every other date is, with the days that would work, and a refusal of the books
 * themselves (cash that is not there, the day's cash limit, a locked month) keeps their words. An
 * answer with no words here (a field check's sentence, a code of a newer server) says that it didn't go through: a key
 * is never shown. `error`: what the API answered, or the code it gives one row of several.
 */
export function payrollRefusal(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate' | 'getActiveLang'>,
): string {
	// "Book it on <day>?" answered with no: nothing is posted, and it says why its own month couldn't take it.
	if (error instanceof BookOnDeclined) return transloco.translate(error.message);
	const lost = lostCodeOf(error);
	if (lost) return transloco.translate(lost);
	const dated = dateRefusal(error, (key, params) => transloco.translate(key, params));
	if (dated) return dated;
	const refused = typeof error === 'string' ? error : refusalCode(error);
	const values = apiIssueParams(error);
	// What follows a colon is a value: the column a machine's report lacks.
	const [code, column] = refused.split(':');
	const params = Object.entries({ ...(column ? { column } : {}), ...values }).map(([key, value]) => [
		key,
		key.endsWith('INR')
			? rupees(Number(value))
			: key === 'month'
				? monthLabel(String(value), transloco.getActiveLang())
				: String(value),
	]);
	const say = (key: string, named: Record<string, string>) => {
		const words: string = transloco.translate(key, named);
		return words === key ? null : words;
	};
	const books = booksRefusalKey(refused, values);
	return (
		(books && say(books.key, books.params)) ??
		say(`payroll_problem_${code}`, Object.fromEntries(params)) ??
		transloco.translate(saidRefusalKey(error) ?? 'payroll_problem_failed')
	);
}

/** Due returns first (ready, then later), then filed ones, each in due order. */
export function splitReturns(rows: readonly StatutoryReturn[]): { due: StatutoryReturn[]; filed: StatutoryReturn[] } {
	return { due: rows.filter((r) => r.status !== 'filed'), filed: rows.filter((r) => r.status === 'filed') };
}

import { dayOf, isDateValue } from '@saha-textile/core-domain/date-rules';
import { financialYearOfDay } from '@saha-textile/core-domain/purchasing';

import { dateWords } from '@core/i18n/date-language';
import { shortDate } from '@core/purchasing/purchasing-format';

import type { DateGrain } from '@saha-textile/contracts';

/**
 * How the calendar and the refusals write a value of any grain, always India's: a day as "8 May 2026", a moment as
 * "8 May 2026, 10:25 am", a month as "May 2026", a financial year as it is named.
 */

const at = (day: string) => new Date(`${day}T12:00:00Z`);
const part = (day: string, options: Intl.DateTimeFormatOptions) =>
	dateWords(at(day).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' }));

/** The grain a value is written in, read off the value: a refusal says it for every field alike. */
export const grainOf = (value: string): DateGrain =>
	(['day', 'moment', 'month'] as const).find((grain) => isDateValue(value, grain)) ?? 'year';

/** "10:25 am" of a moment, in India. */
export const timeText = (moment: string): string =>
	new Date(moment)
		.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
		.toLowerCase();

/** "May 2026" of a day, a moment or a month; a financial year stays as it is named. */
export const monthText = (value: string): string =>
	grainOf(value) === 'year' ? value : part(`${dayOf(value).slice(0, 7)}-01`, { month: 'long', year: 'numeric' });

/** "November": the month a day or a month lies in, where the sentence around it names the year. */
export const monthNameText = (value: string): string => part(`${value.slice(0, 7)}-01`, { month: 'long' });

/** "31 March": a day of every year. */
export const dayMonthText = (day: string): string => part(day, { day: 'numeric', month: 'long' });

/** "Mon, 4 May 2026"; without its year, "Mon, 4 May". */
export function weekdayText(day: string, year = true): string {
	const date = shortDate(day);
	return `${part(day, { weekday: 'short' })}, ${year ? date : date.replace(/\s\d{4}$/, '')}`;
}

/** A value of any grain as a sentence writes it. A text that is no value at all stays as it was sent. */
export function dateText(value: string): string {
	const grain = grainOf(value);
	if (grain === 'month') return monthText(value);
	if (grain === 'day') return shortDate(value);
	return grain === 'moment' ? `${shortDate(dayOf(value))}, ${timeText(value)}` : value;
}

/** A span of days: "4 May – 8 May 2026", the first one's year only when it is another. */
export function spanText(first: string, last: string): string {
	const [from, to] = [dateText(first), dateText(last)];
	const sameYear = grainOf(first) !== 'year' && first.slice(0, 4) === last.slice(0, 4);
	return `${sameYear ? from.replace(/\s\d{4}(?=,|$)/, '') : from} – ${to}`;
}

/** The financial year a day or a month lies in, by the day or month such a year ends on ("2025-26"). */
export function yearText(value: string, yearEnd: string): string {
	if (grainOf(value) === 'year' || grainOf(yearEnd) === 'year') return value;
	const startMonth = (Number(dayOf(yearEnd).slice(5, 7)) % 12) + 1;
	return financialYearOfDay(grainOf(value) === 'month' ? `${value}-01` : dayOf(value), startMonth).label;
}

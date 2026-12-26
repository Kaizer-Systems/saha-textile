import type { DateGrain } from '@saha-textile/contracts';

import { plusMonths } from '../gift-cards/gift-card-basics';
import { addDays, financialYearOfDay, istDay, istDayBounds } from '../purchasing/fiscal-year';

/**
 * Days, moments, months and years as the date rules compare them. A day is India's `YYYY-MM-DD`, a moment a UTC
 * instant, a month `YYYY-MM`, a financial year its name (`2026-27`): each compares as text once written one way.
 */

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const YEAR = /^\d{4}(-\d{2})?$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Whether the text is a day the calendar has: no 30 February, no 29 February outside a leap year. */
export const isRealDay = (text: string): boolean => DAY.test(text) && addDays(text, 0) === text;

/** Whether the text is a value of the grain at all. */
export function isDateValue(text: string, grain: DateGrain): boolean {
	if (grain === 'day') return isRealDay(text);
	if (grain === 'month') return MONTH.test(text);
	if (grain === 'year') return YEAR.test(text);
	return MOMENT.test(text) && isRealDay(text.slice(0, 10)) && !Number.isNaN(Date.parse(text));
}

/** A value written the one way it compares by: a moment as its UTC instant, anything else as it is. */
export const comparable = (value: string, grain: DateGrain): string =>
	grain === 'moment' ? new Date(value).toISOString() : value;

/** India's day of a day or a moment. */
export const dayOf = (on: string): string => (on.includes('T') ? istDay(on) : on);

/**
 * A day or a moment as a limit of a field of this grain. A day limits a moment from its first moment (`first`) or to
 * its last (`last`), both India's.
 */
export function atGrain(on: string, grain: DateGrain, edge: 'first' | 'last', yearStartMonth: number): string {
	if (grain === 'moment') {
		if (on.includes('T')) return new Date(on).toISOString();
		const [from, after] = istDayBounds(on, on);
		return edge === 'first' ? from : new Date(Date.parse(after) - 1).toISOString();
	}
	const day = dayOf(on);
	if (grain === 'day') return day;
	return grain === 'month' ? day.slice(0, 7) : financialYearOfDay(day, yearStartMonth).label;
}

/** The value just before (`-1`) or just after (`1`) one of the grain. */
export function beside(value: string, grain: DateGrain, step: 1 | -1): string {
	if (grain === 'day') return addDays(value, step);
	if (grain === 'month') return plusMonths(`${value}-01`, step).slice(0, 7);
	if (grain === 'moment') return new Date(Date.parse(value) + step).toISOString();
	const start = Number(value.slice(0, 4)) + step;
	return value.length === 4 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** The last day of a `YYYY-MM` month. */
export const lastDayOfThe = (month: string): string => addDays(plusMonths(`${month}-01`, 1), -1);

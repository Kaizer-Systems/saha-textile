import type { DateBounds, DateStamp } from '@saha-textile/contracts';

import { addMonths, daysBetween } from '../days/days';
import { asDays, openNear } from './check';
import type { DateField } from './fields';
import { atGrain, dayOf } from './values';

/** What is recorded as having happened, or written on a paper: the days that can be keyed late. */
const HAPPENED: readonly DateField['meaning'][] = ['event', 'ourdoc', 'theirdoc'];

/**
 * The day a write recorded and how late it was keyed, counted in India's days; null for a field that is a plan, a period
 * or a fact. The write puts it into its own audit row; nothing is kept on the record.
 */
export function dateStamp(field: DateField, value: string, today: string): DateStamp | null {
	if (!HAPPENED.includes(field.meaning)) return null;
	const date = dayOf(value);
	return { date, keyedLate: Math.max(0, daysBetween(date, today)), kind: field.late ?? null };
}

/** Where an empty box opens its calendar: today, or the field's own years back, moved into the nearest days that work. */
export function opensOn(field: DateField, bounds: DateBounds, today: string, yearStartMonth: number): string {
	const days = asDays(bounds);
	const back = addMonths(today, -12 * (field.opensYearsBack ?? 0));
	const wanted = atGrain(back, days.grain, 'first', yearStartMonth);
	const open = openNear(days, wanted);
	if (open?.first && wanted < open.first) return open.first;
	return open?.last && wanted > open.last ? open.last : wanted;
}

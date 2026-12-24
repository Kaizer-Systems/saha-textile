import type { RecurringEntry } from '@saha-textile/contracts';

/**
 * Rent and recurring entries (accounts brief R5). Pure: the days a schedule falls on. A schedule falls on a day of the
 * month (1–28, so every month has it) or on the month's last day.
 */

const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const iso = (year: number, month: number, day: number) =>
	`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** The schedule's day in a month (`YYYY-MM`). */
export function dayInMonth(every: 'monthDay' | 'monthEnd', day: number, month: string): string {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return iso(y, m, every === 'monthEnd' ? lastDay(y, m) : day);
}

/** The first day the schedule falls on, on or after `from`. */
export function firstOnOrAfter(every: 'monthDay' | 'monthEnd', day: number, from: string): string {
	const here = dayInMonth(every, day, from.slice(0, 7));
	if (here >= from) return here;
	const [y, m] = from.split('-').map(Number) as [number, number];
	return dayInMonth(every, day, new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7));
}

/** The day after `on` the schedule next falls on. */
export function nextAfter(every: 'monthDay' | 'monthEnd', day: number, on: string): string {
	const next = new Date(Date.parse(`${on}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
	return firstOnOrAfter(every, day, next);
}

/**
 * The next day an entry makes a draft on, picked again on `today` (the entry was changed, or stood still): the first
 * day of its schedule from the later of today and its start, and never a day up to the last one a draft was made for.
 */
export function nextDayToMake(
	entry: Pick<RecurringEntry, 'every' | 'day' | 'startOn' | 'lastMadeOn'>,
	today: string,
): string {
	const from = [entry.startOn, today, ...(entry.lastMadeOn ? [dayAfter(entry.lastMadeOn)] : [])].sort();
	return firstOnOrAfter(entry.every, entry.day, from.at(-1) as string);
}

/**
 * The days of an entry's schedule before `today` that no draft was made for: from the day it stands on, within its end.
 * A paused entry misses none.
 */
export function daysMissed(
	entry: Pick<RecurringEntry, 'active' | 'every' | 'day' | 'endOn' | 'nextOn' | 'lastMadeOn'>,
	today: string,
): string[] {
	const missed: string[] = [];
	if (!entry.active) return missed;
	const last = entry.endOn && entry.endOn < today ? dayAfter(entry.endOn) : today;
	for (let day = entry.nextOn; day < last; day = nextAfter(entry.every, entry.day, day))
		if (!entry.lastMadeOn || day > entry.lastMadeOn) missed.push(day);
	return missed;
}

/** The days missed with more added, each once, oldest first. */
export function withDaysMissed(entry: Pick<RecurringEntry, 'missedOn'>, days: readonly string[]): string[] {
	return [...new Set([...entry.missedOn, ...days])].sort();
}

/** The day after a day (a reversal the next morning). */
export function dayAfter(on: string): string {
	return new Date(Date.parse(`${on}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

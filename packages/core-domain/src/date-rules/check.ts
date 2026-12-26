import type { DateBounds, DateEvent, DateLimit, DateStretch, DateWhy } from '@saha-textile/contracts';

import { plusMonths } from '../gift-cards/gift-card-basics';
import { atGrain, beside, comparable, dayOf, isDateValue, lastDayOfThe } from './days';

/**
 * A day against its limits (`DateBounds`). The API judges what was sent, and the admin's calendar greys its days, with
 * these same functions. Nothing here reads a clock or the books: `dateBounds` did, and wrote the limits down.
 */

/** Minutes between two times of the admin's time list. */
export const DATE_STEP_MINUTES = 15;

/** Another thing's day that limits this one; one that hasn't come yet limits nothing. */
export interface DateThing {
	event: DateEvent;
	on: string | null | undefined;
}

/** The days around a date: what it follows, what it must come before, and the other end of its own range. */
export interface DateNeighbours {
	follows?: readonly DateThing[];
	precedes?: readonly DateThing[];
	/** This date is the end of a range that starts here. */
	start?: string | null;
	/** This date is the start of a range that ends here. */
	end?: string | null;
}

export interface DateProblem {
	why: DateWhy;
	/** The value sent, or the saved one when that is the end that can't change (`leaves`). */
	sent: string;
	/** The limit it crossed. */
	boundary: string | null;
	event?: DateEvent;
	/** The saved day lies in a shut month, so the record can't leave it. */
	leaves?: true;
	/** The days that would work nearest to the one sent (null at an end: no limit there); null when none does. */
	works: OpenDays | null;
}

export interface OpenDays {
	first: string | null;
	last: string | null;
}

/** Latest first day, earliest last day. At a tie the one named first stays: the thing followed says more than a number. */
export const latest = (limits: readonly DateLimit[]): DateLimit | null =>
	limits.reduce<DateLimit | null>((kept, limit) => (kept && kept.on >= limit.on ? kept : limit), null);
export const earliest = (limits: readonly DateLimit[]): DateLimit | null =>
	limits.reduce<DateLimit | null>((kept, limit) => (kept && kept.on <= limit.on ? kept : limit), null);

/** The limits a date's neighbours set, at the field's grain. */
export function neighbourLimits(
	around: DateNeighbours,
	grain: DateBounds['grain'],
	yearStartMonth: number,
): { first: DateLimit[]; last: DateLimit[] } {
	const things = (list: readonly DateThing[] = [], edge: 'first' | 'last', why: DateWhy): DateLimit[] =>
		list.flatMap(({ event, on }) => (on ? [{ on: atGrain(on, grain, edge, yearStartMonth), why, event }] : []));
	const end = (on: string | null | undefined, edge: 'first' | 'last', why: DateWhy): DateLimit[] =>
		on ? [{ on: atGrain(on, grain, edge, yearStartMonth), why }] : [];
	return {
		first: [...things(around.follows, 'first', 'before_event'), ...end(around.start, 'first', 'before_start')],
		last: [...things(around.precedes, 'last', 'after_event'), ...end(around.end, 'last', 'after_end')],
	};
}

/**
 * The limits with the days typed in the other boxes of the same form, which the server hasn't seen yet. `yearStartMonth`
 * matters only to a field that holds a financial year.
 */
export function withForm(bounds: DateBounds, around: DateNeighbours, yearStartMonth = 1): DateBounds {
	const near = neighbourLimits(around, bounds.grain, yearStartMonth);
	return {
		...bounds,
		first: latest([...near.first, ...(bounds.first ? [bounds.first] : [])]),
		last: earliest([...near.last, ...(bounds.last ? [bounds.last] : [])]),
	};
}

/** A day-and-time field's limits as days, for its calendar: a day is open when any moment of it is. */
export function asDays(bounds: DateBounds): DateBounds {
	if (bounds.grain !== 'moment') return bounds;
	const day = (limit: DateLimit | null) => limit && { ...limit, on: dayOf(limit.on) };
	return {
		...bounds,
		grain: 'day',
		first: day(bounds.first),
		last: day(bounds.last),
		shut: bounds.shut.map((row) => ({ ...row, from: dayOf(row.from), to: dayOf(row.to) })),
		posts: bounds.posts.map((row) => ({ ...row, from: dayOf(row.from), to: dayOf(row.to) })),
	};
}

/** The runs of days that can be chosen, in order. */
export function openDays(bounds: DateBounds): OpenDays[] {
	const { grain } = bounds;
	const last = bounds.last?.on ?? null;
	const open: OpenDays[] = [];
	let from = bounds.first?.on ?? null;
	for (const row of [...bounds.shut].sort((a, b) => a.from.localeCompare(b.from))) {
		if (last !== null && row.from > last) break;
		if (from !== null && row.to < from) continue;
		if (from === null || row.from > from) open.push({ first: from, last: beside(row.from, grain, -1) });
		from = beside(row.to, grain, 1);
	}
	if (last === null || from === null || from <= last) open.push({ first: from, last });
	return open;
}

/** The run a day would be moved into: the one that holds it, else the next one, else the last there is (no day: the last). */
export function openNear(bounds: DateBounds, value: string | null): OpenDays | null {
	const open = openDays(bounds);
	const next = value === null ? undefined : open.find((run) => run.last === null || run.last >= value);
	return next ?? open.at(-1) ?? null;
}

const stretchOf = (bounds: DateBounds, value: string): DateStretch | undefined =>
	bounds.shut.find((row) => row.from <= value && value <= row.to);

/** "Now" stays good for one step of the time list: a form takes a while to fill in. */
const stillNow = (value: string, first: DateLimit): boolean =>
	first.why === 'before_now' &&
	value.includes('T') &&
	Date.parse(first.on) - Date.parse(value) <= DATE_STEP_MINUTES * 60_000;

/**
 * Why a value can't be saved, or null when it can. A value equal to the saved one always can: limits judge a change. A
 * changed one is judged at both ends, the day it goes to and the day it leaves.
 */
export function dateProblem(value: string, bounds: DateBounds, saved?: string | null): DateProblem | null {
	const { grain, first, last } = bounds;
	if (!isDateValue(value, grain))
		return { why: 'not_a_day', sent: value, boundary: null, works: openNear(bounds, null) };
	const sent = comparable(value, grain);
	const before = saved ? comparable(saved, grain) : null;
	if (sent === before) return null;
	const held = before === null ? undefined : stretchOf(bounds, before);
	if (before !== null && held)
		return { why: held.why, sent: before, boundary: held.to, leaves: true, works: openNear(bounds, sent) };
	const crossed = (limit: DateLimit): DateProblem => ({
		why: limit.why,
		sent,
		// A month still running opens on its own last day, not on the last day of the month that has ended.
		boundary: limit.why === 'not_ended' && grain === 'month' ? lastDayOfThe(sent) : limit.on,
		...(limit.event ? { event: limit.event } : {}),
		works: openNear(bounds, sent),
	});
	if (last && sent > last.on) return crossed(last);
	if (first && sent < first.on && !stillNow(sent, first)) return crossed(first);
	const shut = stretchOf(bounds, sent);
	return shut ? { why: shut.why, sent, boundary: shut.to, works: openNear(bounds, sent) } : null;
}

export interface DateRange {
	from: string | null;
	to: string | null;
}

/**
 * Why a range can't be saved, and which of its ends says so. Each end keeps the "unchanged stays" rule for its own
 * limits; the order of the two is judged even when only one of them changed, and named on the end that changed.
 */
export function rangeProblem(
	range: DateRange,
	bounds: { from: DateBounds; to: DateBounds },
	options: { saved?: Partial<DateRange>; maxMonths?: number } = {},
): { end: 'from' | 'to'; problem: DateProblem } | null {
	const { saved = {}, maxMonths } = options;
	for (const end of ['from', 'to'] as const) {
		const value = range[end];
		const problem = value === null ? null : dateProblem(value, bounds[end], saved[end]);
		if (problem) return { end, problem };
	}
	if (range.from === null || range.to === null) return null;
	const from = comparable(range.from, bounds.from.grain);
	const to = comparable(range.to, bounds.to.grain);
	if (to < from) {
		const onlyStartMoved = !!saved.to && comparable(saved.to, bounds.to.grain) === to;
		return onlyStartMoved
			? {
					end: 'from',
					problem: {
						why: 'after_end',
						sent: from,
						boundary: to,
						works: openNear(withForm(bounds.from, { end: range.to }), from),
					},
				}
			: {
					end: 'to',
					problem: {
						why: 'before_start',
						sent: to,
						boundary: from,
						works: openNear(withForm(bounds.to, { start: range.from }), to),
					},
				};
	}
	if (maxMonths === undefined) return null;
	const limit = plusMonths(dayOf(range.from), maxMonths);
	return dayOf(range.to) > limit
		? { end: 'to', problem: { why: 'too_long', sent: to, boundary: limit, works: { first: from, last: limit } } }
		: null;
}

import type { DateBounds, DateEvent, DateLimit, DateStretch, DateWhy } from '@saha-textile/contracts';

import { addDays, addMonths, monthEnd } from '../days/days';
import { atGrain, beside, comparable, dayOf, isDateValue } from './values';

/**
 * A day against its limits (`DateBounds`). The API judges what was sent, and the admin's calendar greys its days, with
 * these same functions. Nothing here reads a clock or the books: `dateBounds` did, and wrote the limits down.
 */

/** Minutes between two times of the admin's time list. */
export const DATE_STEP_MINUTES = 15;

/**
 * How long a plan's start of "now" stays good, in minutes. "Now" picked at 10:01 and saved at 10:06, or the quarter hour
 * already running, is what the person meant, and starts the plan at once as "now" would. An hour covers a form filled
 * slowly and one left over midnight; an older start is a slip or a stale form, and is refused. It never widens what the
 * calendar offers. Not a setting: it is how long filling a form may take, not a rule of the business.
 */
export const NOW_STAYS_GOOD_MINUTES = 60;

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
	/** What that start is, for a field that names it (`DateField.startIs`). */
	startIs?: DateEvent;
	/** This date is the start of a range that ends here. */
	end?: string | null;
	/** Limits of the area's own, each with its reason (the youngest age on the joining day). */
	first?: readonly DateLimit[];
	last?: readonly DateLimit[];
}

/** The days that would work nearest to the one sent (null at an end: no limit there), or why no day does. */
export type DateInstead = { works: OpenDays; none?: undefined } | { works: null; none: DateLimit };

export type DateProblem = DateInstead & {
	why: DateWhy;
	/** The value sent, or the saved one when that is the end that can't change (`leaves`). */
	sent: string;
	/** The limit it crossed. */
	boundary: string | null;
	event?: DateEvent;
	/** The saved day lies in a shut month, so the record can't leave it. */
	leaves?: true;
};

export interface OpenDays {
	first: string | null;
	last: string | null;
}

/** Latest first day, earliest last day. At a tie the one named first stays: the thing followed says more than a number. */
export function latest(limits: readonly DateLimit[]): DateLimit | null {
	const kept = limits.reduce<DateLimit | null>((best, limit) => (best && best.on >= limit.on ? best : limit), null);
	if (!kept?.stillFrom) return kept;
	// A "now" that is still good never reaches back past another limit.
	const others = limits.filter((limit) => limit !== kept).map(({ on }) => on);
	return { ...kept, stillFrom: [kept.stillFrom, ...others].reduce((a, b) => (a >= b ? a : b)) };
}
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
	// The end of a range of moments lies past its start: the start itself is not offered.
	const end = (on: string | null | undefined, edge: 'first' | 'last', why: DateWhy, event?: DateEvent) => {
		if (!on) return [];
		const at = atGrain(on, grain, edge, yearStartMonth);
		return [
			{
				on: grain === 'moment' && on.includes('T') ? beside(at, grain, edge === 'first' ? 1 : -1) : at,
				why,
				...(event ? { event } : {}),
			},
		];
	};
	return {
		first: [
			...things(around.follows, 'first', 'before_event'),
			...end(around.start, 'first', 'before_start', around.startIs),
			...(around.first ?? []),
		],
		last: [
			...things(around.precedes, 'last', 'after_event'),
			...end(around.end, 'last', 'after_end'),
			...(around.last ?? []),
		],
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

/** Whether this day is taken only with a reason (`needsReason`). No day asks for none. */
export const asksReason = ({ needsReason }: Pick<DateBounds, 'needsReason'>, day: string): boolean =>
	!!needsReason && !!day && day < needsReason.before;

/** A day-and-time field's limits as days, for its calendar: a day is open when any moment of it is. */
export function asDays(bounds: DateBounds): DateBounds {
	if (bounds.grain !== 'moment') return bounds;
	const day = (limit: DateLimit | null) =>
		limit && {
			on: dayOf(limit.on),
			why: limit.why,
			...(limit.event ? { event: limit.event } : {}),
			...(limit.ahead ? { ahead: limit.ahead } : {}),
		};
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

/**
 * Why no day at all can be chosen, or null when one can: the shut days nearest the last day allowed, since opening them
 * is what would help, else the limit that lies past the other.
 */
export function noDayWhy(bounds: DateBounds): DateLimit | null {
	const { first, last } = bounds;
	if (!first || !last || openDays(bounds).length > 0) return null;
	const shut = first.on > last.on ? undefined : stretchOf(bounds, last.on);
	return shut ? { on: shut.to, why: shut.why } : first;
}

/** What a refusal says beside its reason: the days that would work nearest to the one sent, or why there are none. */
function instead(bounds: DateBounds, value: string | null): DateInstead {
	const works = openNear(bounds, value);
	// With no day open, `noDayWhy` always names one: it is null only when some day is.
	return works ? { works } : { works: null, none: noDayWhy(bounds) as DateLimit };
}

/** The day a month that is not over can be chosen: its last day for an entry dated that day, otherwise the day after. */
export const monthOpensOn = (month: string, { onLastDay }: Pick<DateLimit, 'onLastDay'>): string =>
	onLastDay ? monthEnd(month) : addDays(monthEnd(month), 1);

/** Days shut only because the field takes the last day of something. */
const NOT_AN_END: readonly DateWhy[] = ['not_year_end', 'not_month_end'];

/**
 * Why a value can't be saved, or null when it can. A value equal to the saved one always can: limits judge a change. A
 * changed one is judged at both ends, the day it goes to and the day it leaves.
 */
export function dateProblem(value: string, bounds: DateBounds, saved?: string | null): DateProblem | null {
	const { grain, first, last } = bounds;
	if (!isDateValue(value, grain)) return { why: 'not_a_day', sent: value, boundary: null, ...instead(bounds, null) };
	const sent = comparable(value, grain);
	const before = saved ? comparable(saved, grain) : null;
	if (sent === before) return null;
	const held = before === null ? undefined : stretchOf(bounds, before);
	// A day that is no year's or month's end is a slip that shut nothing: it can be put right.
	if (before !== null && held && !NOT_AN_END.includes(held.why))
		return { why: held.why, sent: before, boundary: held.to, leaves: true, ...instead(bounds, sent) };
	const crossed = (limit: DateLimit): DateProblem => ({
		why: limit.why,
		sent,
		// A month still running names the day it opens, not the last month that is over.
		boundary: limit.why === 'not_ended' && grain === 'month' ? monthOpensOn(sent, limit) : limit.on,
		...(limit.event ? { event: limit.event } : {}),
		...instead(bounds, sent),
	});
	if (last && sent > last.on) return crossed(last);
	if (first && sent < (first.stillFrom ?? first.on)) return crossed(first);
	const shut = stretchOf(bounds, sent);
	if (!shut) return null;
	// Days ahead that are shut lie past today, the limit they cross; a shut month is crossed at its end.
	const boundary = shut.why === 'after_today' ? beside(shut.from, grain, -1) : shut.to;
	return { why: shut.why, sent, boundary, ...instead(bounds, sent) };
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
	options: { saved?: Partial<DateRange>; maxMonths?: number; startIs?: DateEvent } = {},
): { end: 'from' | 'to'; problem: DateProblem } | null {
	const { saved = {}, maxMonths, startIs } = options;
	for (const end of ['from', 'to'] as const) {
		const value = range[end];
		const problem = value === null ? null : dateProblem(value, bounds[end], saved[end]);
		if (problem) return { end, problem };
	}
	if (range.from === null || range.to === null) return null;
	const from = comparable(range.from, bounds.from.grain);
	const to = comparable(range.to, bounds.to.grain);
	// A range of moments that ends as it starts is empty; one of days is a day long.
	if (to < from || (to === from && bounds.to.grain === 'moment')) {
		const onlyStartMoved = !!saved.to && comparable(saved.to, bounds.to.grain) === to;
		return onlyStartMoved
			? {
					end: 'from',
					problem: {
						why: 'after_end',
						sent: from,
						boundary: to,
						...instead(withForm(bounds.from, { end: range.to }), from),
					},
				}
			: {
					end: 'to',
					problem: {
						why: 'before_start',
						sent: to,
						boundary: from,
						...(startIs ? { event: startIs } : {}),
						...instead(withForm(bounds.to, { start: range.from, startIs }), to),
					},
				};
	}
	if (maxMonths === undefined) return null;
	const limit = addMonths(dayOf(range.from), maxMonths);
	return dayOf(range.to) > limit
		? { end: 'to', problem: { why: 'too_long', sent: to, boundary: limit, works: { first: from, last: limit } } }
		: null;
}

import type {
	CountryHoliday,
	DateBounds,
	OfferSmsClosedDay,
	OfferSmsHolidayList,
	OfferSmsHoursDraft,
	OfferSmsHoursProblem,
	OfferSmsNoneReason,
	OfferSmsWhen,
	OfferSmsZoneGroup,
	PromotionalSmsHoursRule,
	SmsHoursBasis,
	SmsPlace,
} from '@saha-textile/contracts';

import { rangeProblem } from '../date-rules/check';
import {
	PROMOTIONAL_WINDOW_SEARCH_DAYS,
	ZoneClocks,
	addSmsDays,
	nextPromotionalWindow,
	promotionalHoursOn,
	promotionalWindowOpen,
	sendingWindowsOn,
	smsWeekdayOf,
} from '../templates/promotional-hours';

import { smsHoursRows } from './offer-sms-hours-days';

/**
 * Settings › Offer SMS hours (brief "SMS countries and offer hours", approved 24 Dec 2026): what new hours do to the
 * rows already there, and when offer SMS go to a country on a day. The days are worked out with the same functions the
 * send uses, so the page and the send can never disagree.
 */

/** The hours typed on the page, with what they rest on once they are saved. */
export type TypedSmsHours = OfferSmsHoursDraft & { basis?: SmsHoursBasis; source?: string; link?: string | null };

/** What saving new hours changes: one new row, the ends of the rows around it, and the unstarted row it replaces. */
export interface SmsHoursPlan {
	problems: OfferSmsHoursProblem[];
	rule: PromotionalSmsHoursRule;
	/** Rows whose last day changes, each with the last day it had (a second save of the same rows is then refused). */
	ends: { key: string; was: string | null; to: string | null }[];
	/** The row this one replaces: it has not started yet, so no SMS went by it. */
	removes: string | null;
}

/** Whether only the Administrator role may change a country's hours: one of its rows is set by law. */
export const smsHoursLocked = (country: string | null, rules: readonly PromotionalSmsHoursRule[]): boolean =>
	rules.some((rule) => rule.country === country && rule.locked);

const overlaps = (a: { from: string; to: string | null }, b: { from: string; to: string | null }): boolean =>
	(b.to === null || a.from <= b.to) && (a.to === null || b.from <= a.to);

/**
 * New hours as a new dated row (brief: "a change starts on a date, the row before it ends the day before and stays in
 * the history. Nothing in force is ever rewritten"). `today` is the shop's date. A row that has not started yet is
 * replaced when the change was opened from it; the row before it then ends the day before the new start. `days` are the
 * limits of the two typed days by the date rules (`smsHours.from` with `smsHoursStart`, `smsHours.to`).
 */
export function planSmsHours(
	typed: TypedSmsHours,
	rules: readonly PromotionalSmsHoursRule[],
	today: string,
	administrator: boolean,
	days: { from: DateBounds; to: DateBounds },
): SmsHoursPlan {
	const { opened, replaced, own } = smsHoursRows(typed, rules, today);
	const locked = smsHoursLocked(typed.country, rules);
	const season = typed.to === null ? null : (opened?.season ?? '');
	// The country's limit is part of its rules, not of the hours: the new row keeps it.
	const before = replaced ?? promotionalHoursOn(typed.country, typed.from, own);
	const fallback = typed.country === null;
	const allowed = typed.windows.length ? typed.windows : null;
	const rule: PromotionalSmsHoursRule = {
		key: `${typed.country ?? 'default'}-${typed.from}${season === null ? '' : '-season'}`,
		country: typed.country,
		from: typed.from,
		to: typed.to,
		windows: typed.windows,
		allowed: fallback ? null : allowed,
		noPublicHolidays: typed.noPublicHolidays,
		uncertain: false,
		note: '',
		source: typed.source ?? '',
		basis: fallback ? 'owner' : (typed.basis ?? null),
		ruleSince: typed.from,
		sourceTitle: null,
		sourceDate: null,
		sourceLink: typed.link ?? null,
		season,
		locked,
		dailyLimit: before?.dailyLimit ?? null,
	};
	const problems: OfferSmsHoursProblem[] = [];
	const refuse = (problem: OfferSmsHoursProblem, when: boolean) => {
		if (when) problems.push(problem);
	};
	refuse('administrator_only', locked && !administrator);
	refuse('row_gone', typed.changes !== null && opened === null);
	const day = rangeProblem(typed, days);
	refuse('ends_before_start', day?.problem.why === 'before_start');
	refuse('ended_already', day?.end === 'to' && day.problem.why !== 'before_start');
	refuse('starts_in_past', day?.end === 'from');
	refuse('default_no_end', fallback && typed.to !== null);

	const ends: SmsHoursPlan['ends'] = [];
	const end = (row: PromotionalSmsHoursRule, to: string | null) => {
		if (row.to !== to) ends.push({ key: row.key, was: row.to, to });
	};
	if (season !== null) {
		const meets = own.filter((row) => row.season !== null && overlaps(row, rule));
		// A change opened from a season under way ends that one the day before; any other season in the way is refused.
		const cut = meets.find((row) => row === opened && row.from < rule.from);
		if (cut) end(cut, addSmsDays(rule.from, -1));
		refuse(
			'season_overlap',
			meets.some((row) => row !== cut),
		);
	}
	const yearRound = own.filter((row) => row.season === null);
	refuse('same_start', season === null && yearRound.some((row) => row.from === rule.from));
	const chain = (season === null ? [...yearRound, rule] : yearRound).sort((a, b) => (a.from < b.from ? -1 : 1));
	const linkedToReplaced = replaced?.season === null ? addSmsDays(replaced.from, -1) : null;
	for (const [index, row] of chain.entries()) {
		const next = chain[index + 1];
		const free = row.to === null || row.to === linkedToReplaced;
		const last = next ? addSmsDays(next.from, -1) : null;
		if (row === rule) rule.to = last;
		else if (free || (last !== null && (row.to as string) > last)) end(row, last);
	}
	rule.windows = sendingWindowsOn(rule, rule.from > today ? rule.from : today, rules);
	refuse('no_hours_left', rule.windows.length === 0);
	return { problems, rule, ends, removes: replaced?.key ?? null };
}

/**
 * How far a country's holiday list reaches: the dates of each year from this one, and the first year with none, up to
 * next year or the year of the day asked about.
 */
export function smsHolidayList(
	country: string,
	holidays: readonly CountryHoliday[],
	today: string,
	asked: string = today,
): OfferSmsHolidayList {
	const year = Number(today.slice(0, 4));
	const years = new Map<number, { year: number; dates: number; expected: number }>();
	for (const holiday of holidays) {
		const of = Number(holiday.date.slice(0, 4));
		if (of < year) continue;
		const count = years.get(of) ?? { year: of, dates: 0, expected: 0 };
		years.set(of, { year: of, dates: count.dates + 1, expected: count.expected + (holiday.expected ? 1 : 0) });
	}
	// A year without a date counts as entered when a later one has some (Egypt had none left in the last week of 2026).
	const reaches = Math.max(year - 1, ...years.keys());
	return {
		country,
		years: [...years.values()].sort((a, b) => a.year - b.year),
		missingYear: reaches < Math.max(year + 1, Number(asked.slice(0, 4))) ? reaches + 1 : null,
	};
}

const NOON = 12 * 60;
const MINUTE_MS = 60_000;
/** Half a month apart, so a change of clock that lasts only weeks (Ramadan in Morocco) is seen too. */
const CLOCK_CHECK_DAYS = ['01', '15'];

/** A place's zones that keep the same clock on a day, the clock furthest ahead first. */
export function smsZoneGroups(zones: readonly string[], day: string, clocks: ZoneClocks): OfferSmsZoneGroup[] {
	const groups = new Map<number, string[]>();
	for (const zone of zones) {
		if (!clocks.read(new Date(0), zone)) continue;
		const noon = clocks.moment(day, NOON, zone);
		const offset = Math.round((Date.parse(`${day}T12:00:00.000Z`) - noon.getTime()) / MINUTE_MS);
		groups.set(offset, [...(groups.get(offset) ?? []), zone]);
	}
	return [...groups].sort((a, b) => b[0] - a[0]).map(([offsetMinutes, names]) => ({ zones: names, offsetMinutes }));
}

/** Whether any of the zones changes its clock during the day's year. */
export function smsDaylightSaving(zones: readonly string[], day: string, clocks: ZoneClocks): boolean {
	const months = Array.from({ length: 12 }, (_, n) => String(n + 1).padStart(2, '0'));
	const days = months.flatMap((month) => CLOCK_CHECK_DAYS.map((date) => `${day.slice(0, 4)}-${month}-${date}`));
	return zones.some((zone) => {
		const offsets = days.map((one) => smsZoneGroups([zone], one, clocks)[0]?.offsetMinutes);
		return new Set(offsets).size > 1;
	});
}

/** The stretches of one day (by the clock of the place's first zone) with every zone inside its hours at once. */
export function smsStretchesOn(
	place: SmsPlace,
	day: string,
	rules: readonly PromotionalSmsHoursRule[],
	holidays: ReadonlySet<string>,
	clocks: ZoneClocks,
): { from: Date; to: Date }[] {
	const [first] = place.timeZones;
	if (!first || place.timeZones.some((zone) => !clocks.read(new Date(0), zone))) return [];
	const midnight = clocks.moment(day, 0, first).getTime();
	const nextMidnight = clocks.moment(addSmsDays(day, 1), 0, first).getTime();
	const edges = new Set([midnight, nextMidnight]);
	for (const zone of place.timeZones) {
		// The zones' own dates can differ by a day either way at one moment.
		for (const date of [addSmsDays(day, -1), day, addSmsDays(day, 1)]) {
			const rule = promotionalHoursOn(place.country, date, rules);
			for (const window of rule ? sendingWindowsOn(rule, date, rules) : []) {
				edges.add(clocks.moment(date, window.startMinute, zone).getTime());
				edges.add(clocks.moment(date, window.endMinute, zone).getTime());
			}
		}
	}
	const times = [...edges].filter((time) => time >= midnight && time <= nextMidnight).sort((a, b) => a - b);
	const stretches: { from: Date; to: Date }[] = [];
	for (const [index, start] of times.slice(0, -1).entries()) {
		if (!promotionalWindowOpen(place, new Date(start), rules, clocks, holidays)) continue;
		const end = new Date(times[index + 1] as number);
		const last = stretches.at(-1);
		if (last?.to.getTime() === start) last.to = end;
		else stretches.push({ from: new Date(start), to: end });
	}
	return stretches;
}

/** The first stretch from a day on, as far ahead as the send looks; none: the zones share no hours. */
export function smsNextStretch(
	place: SmsPlace,
	day: string,
	rules: readonly PromotionalSmsHoursRule[],
	holidays: ReadonlySet<string>,
	clocks: ZoneClocks,
): { from: Date; to: Date } | null {
	for (let ahead = 0; ahead <= PROMOTIONAL_WINDOW_SEARCH_DAYS; ahead += 1) {
		const [first] = smsStretchesOn(place, addSmsDays(day, ahead), rules, holidays, clocks);
		if (first) return first;
	}
	return null;
}

/** Days looked at for the next day without offer SMS. */
const NEXT_CLOSED_DAYS = 7;

/** One day of "When offer SMS go to a country", without the country's zone table and holiday list. */
export type SmsDay = Pick<
	OfferSmsWhen,
	'ownHours' | 'sending' | 'noPublicHolidays' | 'dailyLimit' | 'stretches' | 'closed' | 'nextClosed' | 'nextOpening'
>;

/**
 * When offer SMS go to a place on a day, by the rule the send uses; when none go, why, and when they next do; and the
 * next day within a week with none.
 */
export function smsDay(
	place: SmsPlace,
	day: string,
	rules: readonly PromotionalSmsHoursRule[],
	holidays: readonly CountryHoliday[],
	clocks: ZoneClocks = new ZoneClocks(),
): SmsDay {
	const byDate = new Map(holidays.map((holiday) => [holiday.date, holiday]));
	const dates = new Set(byDate.keys());
	const stretchesOf = (date: string) => smsStretchesOn(place, date, rules, dates, clocks);
	const closedOn = (date: string): OfferSmsClosedDay | null => {
		if (stretchesOf(date).length) return null;
		const rule = promotionalHoursOn(place.country, date, rules);
		const holiday = rule?.noPublicHolidays ? byDate.get(date) : undefined;
		return {
			date,
			reason: noneReason(place, date, rules, rule, holiday !== undefined),
			holiday: holiday ? { name: holiday.name, expected: holiday.expected } : null,
		};
	};
	const rule = promotionalHoursOn(place.country, day, rules);
	const closed = closedOn(day);
	const later = Array.from({ length: NEXT_CLOSED_DAYS }, (_, n) => addSmsDays(day, n + 1));
	const start = place.timeZones.map((zone) => (clocks.read(new Date(0), zone) ? clocks.moment(day, 0, zone) : null));
	const from = start.find((one) => one !== null);
	const opening = closed && from ? nextPromotionalWindow(place, from, rules, clocks, dates).at : null;
	return {
		ownHours: rule !== null && rule.country !== null,
		sending: rule ? sendingWindowsOn(rule, day, rules) : [],
		noPublicHolidays: rule?.noPublicHolidays ?? false,
		dailyLimit: rule?.dailyLimit ?? null,
		stretches: stretchesOf(day).map((one) => ({ from: one.from.toISOString(), to: one.to.toISOString() })),
		closed,
		nextClosed: later.map(closedOn).find((one) => one !== null) ?? null,
		nextOpening: opening?.toISOString() ?? null,
	};
}

function noneReason(
	place: SmsPlace,
	date: string,
	rules: readonly PromotionalSmsHoursRule[],
	rule: PromotionalSmsHoursRule | null,
	holiday: boolean,
): OfferSmsNoneReason {
	if (!place.timeZones.length) return 'no_zone';
	if (!rule) return 'no_hours';
	if (holiday) return 'holiday';
	const weekday = smsWeekdayOf(date);
	return sendingWindowsOn(rule, date, rules).some((window) => window.days.includes(weekday))
		? 'no_overlap'
		: 'weekday';
}

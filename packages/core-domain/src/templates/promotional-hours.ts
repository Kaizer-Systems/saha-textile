import type { PromotionalSmsHoursRule, SmsPlace } from '@saha-textile/contracts';

import { PROMOTIONAL_SMS_HOURS_BY_COUNTRY } from './promotional-hours-by-country';

/**
 * When an offer SMS may be delivered, by the country of the mobile (consent brief, approved 23 Dec 2026: "in the hours
 * operators allow (kept as dated rule data, not in code)"; owner, 24 Dec 2026: "India keeps 9 AM to 9 PM as per TRAI.
 * Every other country gets 9 AM to 9 PM local time by default ... any country can get its own hours later as a data
 * change").
 *
 * Dated rule data, the same shape as the other rule sets: each entry has its own law-effective from/to dates and its
 * source. The entries below (India, the default, and the countries with hours of their own in
 * `promotional-hours-by-country.ts`) are the starting set: they are copied into the `promotionalSmsHours` collection at
 * start-up (an entry already there is never overwritten, so an edit made there stays), and the send reads the
 * collection. A change of hours is a new entry there (with the old one's `to` set), never a change of the code that
 * reads it.
 *
 * Each entry is looked up by the local date of the send in each of the country's time zones, and a country with several
 * zones may get an SMS only while every one of them is inside its hours (owner, 24 Dec 2026: "send only while it's
 * daytime in all of the countries' zones. Yes, that's correct."). Daylight saving comes from the tz data at the moment
 * of the send (`Intl`), so nothing is worked out by hand.
 */
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

export const PROMOTIONAL_SMS_HOURS: readonly PromotionalSmsHoursRule[] = [
	{
		key: 'IN-2018-07-19',
		country: 'IN',
		from: '2018-07-19',
		to: null,
		windows: [{ days: EVERY_DAY, startMinute: 9 * 60, endMinute: 21 * 60 }],
		noPublicHolidays: false,
		uncertain: true,
		note: 'Some vendors (BroadNet, 22 Oct 2026) read the TCCCPR 2018 time bands as 10:00-21:00. MSG91, whose DLT route the SMS take, wrote 9:00 AM-9:00 PM IST (Reena, 23 Dec 2026), and the owner kept 09:00-21:00 (24 Dec 2026: "India keeps 9 AM to 9 PM as per TRAI"). To confirm with MSG91 what their DLT route enforces.',
		source: 'TRAI, Telecom Commercial Communications Customer Preference Regulations, 2018 (notified 19 July 2018): promotional commercial communications are delivered between 09:00 and 21:00 hours; operators enforce it on DLT. MSG91 (Reena, email of 23 Dec 2026): promotional SMS only 9:00 AM to 9:00 PM IST. Telnyx: international SMS compliance (India promotional 9 AM-9 PM IST; early 2026; read 2026-12-24) https://developers.telnyx.com/docs/messaging/messages/international-sms-compliance',
	},
	{
		key: 'default-2026-12-24',
		country: null,
		from: '2026-12-24',
		to: null,
		windows: [{ days: EVERY_DAY, startMinute: 9 * 60, endMinute: 21 * 60 }],
		noPublicHolidays: false,
		uncertain: false,
		note: '',
		source: 'Owner decision, 24 Dec 2026: "Every other country gets 9 AM to 9 PM local time by default." Applies to every country without an entry of its own in force on the day.',
	},
	...PROMOTIONAL_SMS_HOURS_BY_COUNTRY,
];

/** How many days ahead the next opening is looked for (beyond it, only the first days of later entries). */
export const PROMOTIONAL_WINDOW_SEARCH_DAYS = 14;
/** Days looked at from the first day of an entry that starts after the search days. */
const LATER_ENTRY_DAYS = 7;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** What a moment reads on one zone's clock. */
interface LocalTime {
	/** The local date, YYYY-MM-DD. */
	date: string;
	/** Minutes after local midnight. */
	minute: number;
	/** ISO weekday, Monday = 1. */
	weekday: number;
	/** How far the local clock is ahead of UTC at that moment, in milliseconds. */
	offsetMs: number;
}

/**
 * The clocks of the zones one piece of work reads (a Publish, one run of the job), each made once. A zone the tz data
 * does not know has no clock, and is never open (fail closed).
 */
export class ZoneClocks {
	private readonly formats = new Map<string, Intl.DateTimeFormat | null>();

	/** What `at` reads in `zone`, or null for a zone the tz data does not know. */
	read(at: Date, zone: string): LocalTime | null {
		const format = this.format(zone);
		if (!format) return null;
		const parts: Record<string, string> = {};
		for (const part of format.formatToParts(at)) parts[part.type] = part.value;
		const [year, month, day, hour, minute, second] = [
			parts['year'],
			parts['month'],
			parts['day'],
			parts['hour'],
			parts['minute'],
			parts['second'],
		].map(Number) as [number, number, number, number, number, number];
		const midnight = Date.UTC(year, month - 1, day);
		const wall = midnight + ((hour * 60 + minute) * 60 + second) * 1000;
		return {
			date: new Date(midnight).toISOString().slice(0, 10),
			minute: hour * 60 + minute,
			weekday: ((new Date(midnight).getUTCDay() + 6) % 7) + 1,
			offsetMs: wall - Math.floor(at.getTime() / 1000) * 1000,
		};
	}

	/**
	 * The moment a zone's clock reads `minute` on `date`, with the offset in force then (daylight saving from the tz
	 * data). Only for a zone `read` knows.
	 */
	moment(date: string, minute: number, zone: string): Date {
		const wall = Date.parse(`${date}T00:00:00.000Z`) + minute * MINUTE_MS;
		const first = this.read(new Date(wall), zone) as LocalTime;
		// Read again at the first guess: across a change of offset that day, the offset in force then wins.
		const second = this.read(new Date(wall - first.offsetMs), zone) as LocalTime;
		return new Date(wall - second.offsetMs);
	}

	private format(zone: string): Intl.DateTimeFormat | null {
		if (!this.formats.has(zone)) this.formats.set(zone, makeFormat(zone));
		return this.formats.get(zone) as Intl.DateTimeFormat | null;
	}
}

function makeFormat(zone: string): Intl.DateTimeFormat | null {
	try {
		return new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
		});
	} catch {
		return null;
	}
}

const addDays = (date: string, days: number): string =>
	new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The ISO weekday of a date, Monday = 1. */
const weekdayOf = (date: string): number => ((new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7) + 1;

/** No holidays: for a country with none entered yet, or a caller that reads none. */
const NO_HOLIDAYS: ReadonlySet<string> = new Set();

const inForce = (rule: PromotionalSmsHoursRule, date: string): boolean =>
	rule.from <= date && (rule.to === null || date <= rule.to);

/** Of the entries in force on a date, the one that started last (a dated season or a newer rule), else the first. */
function latestInForce(rules: readonly PromotionalSmsHoursRule[], date: string): PromotionalSmsHoursRule | null {
	let found: PromotionalSmsHoursRule | null = null;
	for (const rule of rules) if (inForce(rule, date) && (!found || rule.from > found.from)) found = rule;
	return found;
}

/**
 * The entry for a country on a local date: its own entry in force that day (the one that started last, when several
 * are), else the default in force that day, else none (nothing may be sent: fail closed).
 */
export function promotionalHoursOn(
	country: string | null,
	date: string,
	rules: readonly PromotionalSmsHoursRule[],
): PromotionalSmsHoursRule | null {
	const own =
		country === null
			? null
			: latestInForce(
					rules.filter((rule) => rule.country === country),
					date,
				);
	return (
		own ??
		latestInForce(
			rules.filter((rule) => rule.country === null),
			date,
		)
	);
}

/** Whether one zone's clock is inside its country's hours at `at`. */
function openInZone(
	at: Date,
	zone: string,
	place: SmsPlace,
	rules: readonly PromotionalSmsHoursRule[],
	clocks: ZoneClocks,
	holidays: ReadonlySet<string>,
): boolean {
	const local = clocks.read(at, zone);
	if (!local) return false;
	const rule = promotionalHoursOn(place.country, local.date, rules);
	if (!rule || (rule.noPublicHolidays && holidays.has(local.date))) return false;
	return rule.windows.some(
		(window) =>
			window.days.includes(local.weekday) &&
			local.minute >= window.startMinute &&
			local.minute < window.endMinute,
	);
}

/**
 * Whether an offer SMS to this place may be delivered at `at`: inside the hours in every one of its country's zones, on
 * a weekday a window names, and not on one of the country's public holidays when its entry says so. No zone known, or
 * no entry in force: never (fail closed).
 */
export function promotionalWindowOpen(
	place: SmsPlace,
	at: Date,
	rules: readonly PromotionalSmsHoursRule[],
	clocks: ZoneClocks = new ZoneClocks(),
	holidays: ReadonlySet<string> = NO_HOLIDAYS,
): boolean {
	return (
		place.timeZones.length > 0 &&
		place.timeZones.every((zone) => openInZone(at, zone, place, rules, clocks, holidays))
	);
}

/** When a place's window next opens, and the whole local days before it that had no hours common to all its zones. */
export interface PromotionalWindowOpening {
	/** `at` itself when the window is open then; null when it opens on no day searched. */
	at: Date | null;
	/** Local dates (in the place's first zone) strictly between `at` and the opening with no window at all. */
	skippedDays: string[];
}

/**
 * When an offer SMS to this place may next go (owner, 24 Dec 2026: "each customer is put in a batch for their own next
 * 9 AM. Nobody is tried."): `at` itself when the window is open; else the first moment after it that is inside the hours
 * in all the country's zones. Such a moment is always the start of one zone's window (the latest start of an overlap),
 * so each window's start on each day searched, in each zone, is tried in order, with that day's own entry. A day with no
 * hours common to all zones (or a weekday or holiday the entry allows nothing on) is skipped and named. Null when no day
 * searched has one (fail closed: nothing is held for ever).
 */
export function nextPromotionalWindow(
	place: SmsPlace,
	at: Date,
	rules: readonly PromotionalSmsHoursRule[],
	clocks: ZoneClocks = new ZoneClocks(),
	holidays: ReadonlySet<string> = NO_HOLIDAYS,
): PromotionalWindowOpening {
	const open = (moment: Date) => promotionalWindowOpen(place, moment, rules, clocks, holidays);
	if (open(at)) return { at, skippedDays: [] };
	const openings: Date[] = [];
	for (const zone of place.timeZones) {
		const today = clocks.read(at, zone);
		if (!today) continue;
		const lastDay = addDays(today.date, PROMOTIONAL_WINDOW_SEARCH_DAYS);
		const days = Array.from({ length: PROMOTIONAL_WINDOW_SEARCH_DAYS + 1 }, (_, n) => addDays(today.date, n));
		// A later entry (a country's own hours starting after the search days) is looked at from its first day.
		for (const rule of rules) {
			if (rule.from <= lastDay || (rule.country !== null && rule.country !== place.country)) continue;
			days.push(...Array.from({ length: LATER_ENTRY_DAYS }, (_, n) => addDays(rule.from, n)));
		}
		for (const day of days) {
			const rule = promotionalHoursOn(place.country, day, rules);
			const weekday = weekdayOf(day);
			for (const window of rule?.windows ?? []) {
				if (!window.days.includes(weekday)) continue;
				const opening = clocks.moment(day, window.startMinute, zone);
				if (opening > at) openings.push(opening);
			}
		}
	}
	openings.sort((a, b) => a.getTime() - b.getTime());
	const found = openings.find(open) ?? null;
	return { at: found, skippedDays: found ? skippedBetween(place, at, found, clocks) : [] };
}

/** The whole local days of the place's first zone strictly between two moments. */
function skippedBetween(place: SmsPlace, from: Date, to: Date, clocks: ZoneClocks): string[] {
	const zone = place.timeZones[0] as string;
	const first = (clocks.read(from, zone) as LocalTime).date;
	const last = (clocks.read(to, zone) as LocalTime).date;
	const days: string[] = [];
	for (let day = addDays(first, 1); day < last; day = addDays(day, 1)) days.push(day);
	return days;
}

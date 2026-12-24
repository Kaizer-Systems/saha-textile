import { formatDate } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';

import { dateWords } from '@core/i18n/date-language';

import type {
	OfferSmsClosedDay,
	OfferSmsHolidayList,
	OfferSmsHoursRow,
	OfferSmsZoneGroup,
	OfferSmsZones,
	PromotionalSmsHoursRule,
	SmsSendingWindow,
} from '@saha-textile/contracts';

/**
 * The words of Settings › Offer SMS hours: what the API worked out, written in the admin's language. Nothing here
 * decides an hour. `t` is the translation, `lang` the admin's language.
 */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

const DAY = 24 * 60;
const MINUTE_MS = 60_000;
/** India's own clock, for the India time row: it keeps +05:30 all year. */
export const INDIA_OFFSET_MINUTES = 330;

const two = (value: number) => String(value).padStart(2, '0');

/** 540 → "09:00"; the end of a day is "24:00". */
export const clock = (minute: number): string => `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;

/** "09:00" → 540; null for an empty or half-typed box. */
export function minuteOf(text: string): number | null {
	const match = /^(\d{2}):(\d{2})/.exec(text);
	return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** A date in the admin's words: "24 Dec 2026"; a source's month or year as it gives it. */
export function dayWords(date: string, format = 'd MMM y'): string {
	if (date.length === 4) return date;
	return dateWords(
		formatDate(date.length === 7 ? `${date}-01` : date, date.length === 7 ? 'MMM y' : format, 'en-US'),
	);
}

/** The day after (or some days from) an ISO date. */
export function addDays(date: string, days: number): string {
	return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY * MINUTE_MS).toISOString().slice(0, 10);
}

/** A country's name in the admin's language, by its own list of names. */
export const countryName = (code: string, lang: string): string =>
	new Intl.DisplayNames([lang === 'bn' ? 'bn' : 'en'], { type: 'region' }).of(code) as string;

/** ISO weekdays (Monday 1 … Sunday 7) as "Mon–Sat", "Sat–Thu", "Mon–Wed, Fri" or "Every day". */
export function dayNames(days: readonly number[], t: Translate): string {
	const has = new Set(days);
	if (has.size === 7) return t('sms_hours_every_day');
	const name = (day: number) => t(`payroll_weekday_${day % 7}`);
	const next = (day: number) => (day % 7) + 1;
	const runs: string[] = [];
	for (let first = 1; first <= 7; first += 1) {
		// A run starts where the day before it is closed; it may pass Sunday into Monday (Saturday to Thursday).
		if (!has.has(first) || has.has(((first + 5) % 7) + 1)) continue;
		const run = [first];
		while (has.has(next(run.at(-1) as number))) run.push(next(run.at(-1) as number));
		runs.push(run.length > 2 ? `${name(first)}–${name(run.at(-1) as number)}` : run.map(name).join(', '));
	}
	return runs.join(', ');
}

/** The hours of each weekday, the days with the same hours together, Monday first. */
export function hourGroups(windows: readonly SmsSendingWindow[]): { days: number[]; text: string }[] {
	const groups = new Map<string, number[]>();
	for (let day = 1; day <= 7; day += 1) {
		const text = windows
			.filter((window) => window.days.includes(day))
			.sort((a, b) => a.startMinute - b.startMinute)
			.map((window) => `${clock(window.startMinute)}–${clock(window.endMinute)}`)
			.join(', ');
		if (text) groups.set(text, [...(groups.get(text) ?? []), day]);
	}
	return [...groups].map(([text, days]) => ({ days, text }));
}

/** The We send column: the hours alone when every open day has the same, else one line for each group of days. */
export function sendLines(windows: readonly SmsSendingWindow[], t: Translate): string[] {
	const groups = hourGroups(windows);
	return groups.length === 1
		? groups.map((group) => group.text)
		: groups.map((group) => `${dayNames(group.days, t)} ${group.text}`);
}

/** The hours as one sentence part, the days always named: "Mon–Fri 09:00–19:00, Sat 09:00–15:00". */
export const hoursSentence = (windows: readonly SmsSendingWindow[], t: Translate): string =>
	hourGroups(windows)
		.map((group) => `${dayNames(group.days, t)} ${group.text}`)
		.join(', ');

/** The Its rules allow column: from the earliest hour to the latest of any day. */
export const widest = (windows: readonly SmsSendingWindow[]): string =>
	`${clock(Math.min(...windows.map((one) => one.startMinute)))}–${clock(Math.max(...windows.map((one) => one.endMinute)))}`;

/** The Days column: the open days, a break they all have, and whether public holidays are skipped. */
export function daysWords(windows: readonly SmsSendingWindow[], noPublicHolidays: boolean, t: Translate): string {
	const groups = hourGroups(windows);
	const [only] = groups;
	const days = dayNames(
		groups.flatMap((group) => group.days),
		t,
	);
	const stretches = groups.length === 1 && only ? only.text.split(', ') : [];
	const gap =
		stretches.length === 2
			? t('sms_hours_not_between', { hours: stretches.join('–').split('–').slice(1, 3).join('–') })
			: '';
	return `${days}${gap ? ` (${gap})` : ''}${noPublicHolidays ? `, ${t('sms_hours_not_on_holidays')}` : ''}`;
}

/** The In force column: from when, and until when for a row that ends; `null` until goes on. */
export function inForce(row: OfferSmsHoursRow, t: Translate): { from: string; to: string | null } {
	const { rule, state } = row;
	const to = rule.to ? dayWords(rule.to) : null;
	if (rule.season !== null || state === 'ended') return { from: dayWords(rule.from), to };
	// A source without a date: the day it was checked, said so.
	const from = rule.ruleSince ? dayWords(rule.ruleSince) : t('sms_hours_checked', { date: dayWords(rule.from) });
	return { from, to };
}

/** The row's name: its country, a season after it, or the default. */
export function rowName(rule: PromotionalSmsHoursRule, lang: string, t: Translate): string {
	if (rule.country === null) return t('sms_hours_default_row');
	const name = countryName(rule.country, lang);
	return rule.season === null ? name : `${name} · ${rule.season || t('sms_hours_season')}`;
}

/** Names the tz data still spells the old way, as the cities are called now. */
const CITY_NOW: Readonly<Record<string, string>> = {
	Calcutta: 'Kolkata',
	Katmandu: 'Kathmandu',
	Rangoon: 'Yangon',
	Saigon: 'Ho Chi Minh City',
	Kiev: 'Kyiv',
	Godthab: 'Nuuk',
	Faeroe: 'Faroe',
};

/** `America/Kentucky/Louisville` → "Louisville"; old spellings as they are now. */
export function cityOf(zone: string): string {
	const city = (zone.split('/').at(-1) as string).replaceAll('_', ' ');
	return CITY_NOW[city] ?? city;
}

/** A zone's id with its city as it is called now: `Asia/Calcutta` → "Asia/Kolkata". */
export const zoneId = (zone: string): string =>
	[...zone.split('/').slice(0, -1), cityOf(zone).replaceAll(' ', '_')].join('/');

/** The clock's own name: "Eastern Time", "Central European Time". */
export function clockName(zone: string, lang: string): string {
	const parts = new Intl.DateTimeFormat(lang === 'bn' ? 'bn' : 'en', {
		timeZone: zone,
		timeZoneName: 'longGeneric',
	}).formatToParts(new Date());
	return (parts.find((part) => part.type === 'timeZoneName') as Intl.DateTimeFormatPart).value;
}

/** Cities named for one clock; a country with more of them ends in "…". */
const CITIES_SHOWN = 4;

/** One line of the zones table: "Eastern Time: Detroit, New York, Marengo, Petersburg …". */
export function groupName(group: OfferSmsZoneGroup, lang: string): string {
	// The cities the tz data lists straight under the continent before the counties it lists under a State.
	const depth = (zone: string) => zone.split('/').length;
	const zones = [...group.zones].sort((a, b) => depth(a) - depth(b));
	const cities = zones.slice(0, CITIES_SHOWN).map(cityOf).join(', ');
	const more = group.zones.length > CITIES_SHOWN ? ' …' : '';
	return `${clockName(zones[0] as string, lang)}: ${cities}${more}`;
}

/** 330 → "UTC+05:30". */
export const offsetWords = (minutes: number): string => `UTC${minutes < 0 ? '−' : '+'}${clock(Math.abs(minutes))}`;

/** A moment on a clock so many minutes ahead of UTC: its date and minute. */
function on(iso: string, offsetMinutes: number): { date: string; minute: number } {
	const local = new Date(Date.parse(iso) + offsetMinutes * MINUTE_MS).toISOString();
	return { date: local.slice(0, 10), minute: minuteOf(local.slice(11)) as number };
}

/** One stretch on a clock: "12:00 – 19:00", and the date where it isn't the day asked for: "22:30 – 05:30 (into 25 Dec)". */
export function stretchWords(
	stretch: { from: string; to: string },
	offsetMinutes: number,
	day: string,
	t: Translate,
): string {
	const from = on(stretch.from, offsetMinutes);
	const end = on(stretch.to, offsetMinutes);
	// The end of a day is written as its 24:00, not as the next day's 00:00.
	const to = end.minute === 0 && end.date > from.date ? { date: addDays(end.date, -1), minute: DAY } : end;
	const hours = `${clock(from.minute)} – ${clock(to.minute)}`;
	if (to.date > from.date) return `${hours} (${t('sms_hours_into', { date: dayWords(to.date, 'd MMM') })})`;
	return from.date === day ? hours : `${hours} (${dayWords(from.date, 'd MMM')})`;
}

/** A moment on a clock so many minutes ahead of UTC: "10:00, 25 Dec". */
export function momentWords(iso: string, offsetMinutes: number): string {
	const { date, minute } = on(iso, offsetMinutes);
	return `${clock(minute)}, ${dayWords(date, 'd MMM')}`;
}

/** The hours of a country with several clocks, on the clock furthest ahead and the one furthest behind. */
export function acrossZonesWords(row: OfferSmsHoursRow, lang: string, t: Translate): string {
	const across = row.acrossZones;
	if (!across) return '';
	const at = (zone: string) => {
		const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
		const read = (iso: string) => time.format(new Date(iso));
		return { hours: `${read(across.from)}–${read(across.to)}`, clock: clockName(zone, lang) };
	};
	const ahead = at(across.zones[0] as string);
	const behind = at(across.zones.at(-1) as string);
	return t('sms_hours_across', {
		hours: ahead.hours,
		clock: ahead.clock,
		otherHours: behind.hours,
		otherClock: behind.clock,
	});
}

/** The help under Country: its zones, where they come from and whether its clocks change. */
export function zonesWords(zones: OfferSmsZones, t: Translate): string {
	const names = zones.groups.flatMap((group) => group.zones);
	if (!names.length) return t('sms_hours_zone_none');
	const saving = t(zones.daylightSaving ? 'sms_hours_saving' : 'sms_hours_no_saving');
	const [group] = zones.groups;
	if (names.length === 1 && group)
		return t(zones.setByHand ? 'sms_hours_zone_by_hand' : 'sms_hours_zone_one', {
			zone: zoneId(names[0] as string),
			offset: offsetWords(group.offsetMinutes),
			saving,
		});
	return t('sms_hours_zone_many', { zones: names.length, clocks: zones.groups.length, saving });
}

/** How far a country's holiday list reaches, its dates a year: "1 in 2026, 15 in 2027, no list yet for 2028 …". */
export function holidaysReach(list: OfferSmsHolidayList, t: Translate): string {
	const years = list.years.map((one) =>
		t(one.expected ? 'sms_hours_holidays_year_expected' : 'sms_hours_holidays_year', { ...one }),
	);
	const missing = list.missingYear === null ? [] : [t('sms_hours_holidays_missing', { year: list.missingYear })];
	return [...years, ...missing].join(', ');
}

/** Why no offer SMS goes on a day: "Friday 25 Dec: none (Christmas Day, a public holiday)." */
export function closedWords(closed: OfferSmsClosedDay, t: Translate): string {
	const date = dayWords(closed.date, 'EEEE d MMM');
	if (closed.holiday)
		return t(closed.holiday.expected ? 'sms_hours_closed_holiday_expected' : 'sms_hours_closed_holiday', {
			date,
			holiday: closed.holiday.name,
		});
	return t(`sms_hours_closed_${closed.reason}`, { date });
}

/** Every refusal of a change, each with its own sentence. */
const REFUSALS = new Set([
	'administrator_only',
	'same_start',
	'starts_in_past',
	'ended_already',
	'season_overlap',
	'default_no_end',
	'no_hours_left',
	'ends_before_start',
	'row_gone',
	'zone_unknown',
	'zone_from_table',
]);

/** The translation key for a refused change; anything else is "not saved, try again". */
export function refusalKey(error: unknown): string {
	const code: unknown = error instanceof HttpErrorResponse ? error.error?.error?.issues?.[0]?.code : null;
	return typeof code === 'string' && REFUSALS.has(code) ? `sms_hours_problem_${code}` : 'lang_error_not_saved';
}

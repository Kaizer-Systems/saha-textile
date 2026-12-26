import { z } from 'zod';

import { CountryCode } from './address-book';
import { IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * When an offer SMS may reach a mobile, by the country of the number (owner, 24 Dec 2026: "Offer SMS should be 9 a.m.
 * 9 p.m. Indian time, fine. But if we are sending other countries, then basis on that country's time zone along with
 * daylight computation time saving, if any, should be calculated, and those SMS for those numbers should be triggered
 * respectively in that particular window").
 *
 * Three collections hold it, all data, never code:
 * - `promotionalSmsHours`: the sending hours as dated rule data, one entry per country and period (India's TRAI hours,
 *   and the default every other country gets), each with its own law-effective dates and source, looked up by the local
 *   date of the send in each of the country's time zones. A change of hours is a new entry, never a code change.
 * - `countryTimeZones`: every country with its IANA time zones, loaded from the tz data Node's ICU ships and refreshed
 *   when that data's version changes. Daylight saving is worked out at the send from the same data.
 * - `countryHolidays`: each country's public holidays, dated, for the entries that allow nothing on them.
 *
 * Settings › Offer SMS hours (brief approved 24 Dec 2026) shows and changes them: its reads and its one write are the
 * `OfferSmsHours*` shapes at the end of this file.
 */

/** ISO weekdays, Monday = 1 … Sunday = 7. */
export const IsoWeekday = z.number().int().min(1).max(7);
export type IsoWeekday = z.infer<typeof IsoWeekday>;

const MINUTES_A_DAY = 24 * 60;

/** One stretch of the local day an offer SMS may be delivered in, on the weekdays it names. */
export const SmsSendingWindow = z
	.object({
		/** The local weekdays it is for. */
		days: z.array(IsoWeekday).min(1).max(7),
		/** Minutes after local midnight: delivery may start at this minute… */
		startMinute: z
			.number()
			.int()
			.min(0)
			.max(MINUTES_A_DAY - 1),
		/** …and must end before this one. */
		endMinute: z.number().int().min(1).max(MINUTES_A_DAY),
	})
	.refine((window) => window.startMinute < window.endMinute, {
		message: 'hours_end_before_start',
		path: ['endMinute'],
	});
export type SmsSendingWindow = z.infer<typeof SmsSendingWindow>;

/** What a country's hours rest on, as Settings › Offer SMS hours names it; `owner`: the shop's own default. */
export const SmsHoursBasis = z.enum([
	'law',
	'law_industry_code',
	'law_carrier_rule',
	'regulation',
	'regulation_carrier_rule',
	'industry_code',
	'carrier_rule',
	'best_practice',
	'owner',
]);
export type SmsHoursBasis = z.infer<typeof SmsHoursBasis>;

/** A date as a source gives it: a day, only a month, or only a year. */
export const PartialIsoDate = z
	.string()
	.regex(/^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/, { message: 'date_shape' });
export type PartialIsoDate = z.infer<typeof PartialIsoDate>;

/** A web page a rule was read on. Only `http` and `https`: the page shows it as a link. */
export const SourceLink = z.url({ protocol: /^https?$/, message: 'link_shape' }).max(600);

/**
 * One entry of the sending hours: for one country (or, with `country` null, for every country without an entry of its
 * own in force that day), from one date to another, the stretches of each local weekday an offer SMS may be delivered
 * in, and why. A weekday no window names allows nothing (the USA's Sundays); two windows on one day leave a gap between
 * them (Taiwan's 12:30–13:30). Of a country's entries in force on a day, a season (Saudi Arabia's Ramadan hours) comes
 * first, then the one that started last.
 *
 * What is sent is worked out at the send, never stored: the hours the country's rules allow (`allowed`), cut to the
 * default in force that day; a `locked` entry's hours are used as they are written.
 */
export const PromotionalSmsHoursRule = z
	.object({
		/** The entry's own key, e.g. `IN-2018-07-19`; unique. */
		key: z
			.string()
			.trim()
			.regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
		/** The country it is for; null: the default for every country without its own entry that day. */
		country: CountryCode.nullable(),
		/** First local date it applies, inclusive. */
		from: IsoDate,
		/** Last local date it applies, inclusive; null while in force. */
		to: IsoDate.nullable().default(null),
		/**
		 * The stretches of the local day it allows, by weekday, already cut to the default. Copied value, kept as issued on
		 * purpose: what we sent by this entry on the day it was written. Read for an entry without `allowed`, and by the
		 * release before `allowed` (a rollback); the send cuts `allowed` to the default of the day itself.
		 */
		windows: z.array(SmsSendingWindow).min(1).max(21),
		/** The hours the country's own rules allow, before the cut; null on an entry written before they were kept. */
		allowed: z.array(SmsSendingWindow).min(1).max(21).nullable().default(null),
		/** Nothing on the country's public holidays (its dated list in `countryHolidays`). */
		noPublicHolidays: z.boolean().default(false),
		/** The sources disagree or are weak: the stricter reading is used, and the owner is asked to confirm it. */
		uncertain: z.boolean().default(false),
		/** What is uncertain, the reading chosen, and what the window cannot enforce (a cap of messages a day). */
		note: z.string().trim().max(1500).default(''),
		/** The law, regulator, carrier rule or decision it comes from, each with its date. */
		source: z.string().trim().min(1).max(2500),
		/** What it rests on; null on an entry written before it was kept. */
		basis: SmsHoursBasis.nullable().default(null),
		/** When the rule itself took effect, as its source says; null: the source gives no date, `from` is the day checked. */
		ruleSince: PartialIsoDate.nullable().default(null),
		/** The source in a few words, its own date and its page; null: `source` is shown. */
		sourceTitle: z.string().trim().min(1).max(200).nullable().default(null),
		sourceDate: PartialIsoDate.nullable().default(null),
		sourceLink: SourceLink.nullable().default(null),
		/**
		 * A season: hours for these dates only, over the year-round entry, which goes on after them. Its name (`Ramadan`),
		 * empty when nobody named it; null for a year-round entry.
		 */
		season: z.string().trim().max(60).nullable().default(null),
		/** Set by law for the shop's own country: only the Administrator role adds an entry for it, and it is never cut. */
		locked: z.boolean().default(false),
		/** At most this many promotional SMS a number in any 24 hours; null: its rules set no such limit. */
		dailyLimit: z.number().int().min(1).max(100).nullable().default(null),
	})
	.refine((rule) => rule.to === null || rule.from <= rule.to, { message: 'hours_to_before_from', path: ['to'] });
export type PromotionalSmsHoursRule = z.infer<typeof PromotionalSmsHoursRule>;

/**
 * One public holiday of a country (`countryHolidays`): an entry with `noPublicHolidays` allows nothing on that local
 * date. Dated data, one row per country and date, with its source.
 */
export const CountryHoliday = z.object({
	country: CountryCode,
	date: IsoDate,
	name: z.string().trim().min(1).max(200),
	source: z.string().trim().min(1).max(600),
	/** Depends on the moon: the date is announced shortly before and may move by a day. */
	expected: z.boolean().default(false),
});
export type CountryHoliday = z.infer<typeof CountryHoliday>;

/** One country's IANA time zones, as the tz data of the loading copy lists them. */
export const CountryTimeZones = z.object({
	country: CountryCode,
	/** IANA zone names (`Asia/Calcutta`, `America/New_York`); a country with several has an SMS window in all of them. */
	zones: z.array(z.string().min(1).max(64)).min(1).max(100),
	/**
	 * Where the row came from: `tz` from the tz data (replaced when that data's version changes), `added` for a country
	 * the tz data has no row for (kept as it is by every refresh).
	 */
	origin: z.enum(['tz', 'added']),
	/** The tz data version (`2026b`) a `tz` row was loaded from; null for an added row. */
	tzVersion: z.string().min(1).max(16).nullable(),
	/** What the zones were read from. */
	source: z.string().min(1).max(300),
	refreshedAt: IsoDateTime,
});
export type CountryTimeZones = z.infer<typeof CountryTimeZones>;

/**
 * Where an offer SMS goes, for its sending window: the country of the mobile and that country's zones. Copied onto a
 * held offer SMS when it is batched (kept as issued: the window that send was batched for).
 */
export const SmsPlace = z.object({
	/** The number's country, from its calling code (and area code where a code is shared); null when none is known. */
	country: CountryCode.nullable(),
	/** The zones of that country; empty when none is known (nothing is sent: fail closed). */
	timeZones: z.array(z.string().min(1).max(64)).max(100),
});
export type SmsPlace = z.infer<typeof SmsPlace>;

/* ---------------------------------------------------------------- Settings › Offer SMS hours (brief, 24 Dec 2026) */

/**
 * New hours as they are typed, for one country or (with `country` null) for every country without a row of its own. They
 * always become a new entry, never an edit: the one before it ends the day before. With an end date it is a season, over
 * the year-round entry, which goes on after it.
 */
export const OfferSmsHoursDraft = z.object({
	country: CountryCode.nullable(),
	from: IsoDate,
	to: IsoDate.nullable(),
	/** What the country's rules allow, by weekday, in its own time; what we send is worked out from it. */
	windows: z.array(SmsSendingWindow).max(21),
	noPublicHolidays: z.boolean(),
	/** The row the change was opened from: one that has not started yet is replaced, any other stays as it was. */
	changes: z.string().max(64).nullable().default(null),
});
export type OfferSmsHoursDraft = z.infer<typeof OfferSmsHoursDraft>;

/** The same hours to save, with what they rest on. */
export const OfferSmsHoursWrite = OfferSmsHoursDraft.extend({
	basis: SmsHoursBasis,
	source: z.string().trim().min(1, { message: 'source_required' }).max(600),
	link: SourceLink.nullable(),
});
export type OfferSmsHoursWrite = z.infer<typeof OfferSmsHoursWrite>;

/** Why new hours cannot be saved, each said on the page in its own words. */
export const OfferSmsHoursProblem = z.enum([
	/** Only the Administrator role changes a country whose hours are set by law. */
	'administrator_only',
	/** A row of this country already starts on that day. */
	'same_start',
	/** The country's own row was in force on past days: they stay as they were, so a change starts today or later. */
	'starts_in_past',
	/** The season is over already. */
	'ended_already',
	/** Another season of this country covers some of these days. */
	'season_overlap',
	/** The default has no end: it ends when the next one starts. */
	'default_no_end',
	/** Nothing is left once the hours are cut to the default. */
	'no_hours_left',
	/** The last day is before the first. */
	'ends_before_start',
	/** The row the change was opened from is gone: someone else changed it first. */
	'row_gone',
]);
export type OfferSmsHoursProblem = z.infer<typeof OfferSmsHoursProblem>;

/** A country's holiday list, counted: how many dates in each year from this one, and the first year with none. */
export const OfferSmsHolidayList = z.object({
	country: CountryCode,
	years: z.array(z.object({ year: z.number().int(), dates: z.number().int(), expected: z.number().int() })),
	/** The first year the list does not reach, up to next year or the day asked about: SMS go on its holidays till then. */
	missingYear: z.number().int().nullable(),
});
export type OfferSmsHolidayList = z.infer<typeof OfferSmsHolidayList>;

/** One row of the page: the entry, what is sent by it, and where it stands today. */
export const OfferSmsHoursRow = z.object({
	rule: PromotionalSmsHoursRule,
	/** What we send on its first day from today (its last day, once ended): its hours cut to the default of that day. */
	sending: z.array(SmsSendingWindow),
	state: z.enum(['in_force', 'later', 'ended']),
	/** Whether this person may change it (a locked country only as Administrator). */
	canChange: z.boolean(),
	/** A country with several clocks, on its next day with offer SMS: when all its zones are inside the hours at once. */
	acrossZones: z.object({ from: IsoDateTime, to: IsoDateTime, zones: z.array(z.string()).min(2) }).nullable(),
	/** The country's one time zone and how far ahead of UTC it is today, in minutes; null: several, or the default. */
	zone: z.object({ name: z.string(), offsetMinutes: z.number().int() }).nullable(),
	/** When and by whom the row was added; nobody for the starting data. */
	addedAt: IsoDateTime,
	addedByName: z.string().nullable(),
});
export type OfferSmsHoursRow = z.infer<typeof OfferSmsHoursRow>;

/** Settings › Offer SMS hours: every row, ended ones too, and the holiday lists of the countries that skip them. */
export const OfferSmsHoursPage = z.object({
	/** Today in India: a change starts on it or later. */
	today: IsoDate,
	rows: z.array(OfferSmsHoursRow),
	holidays: z.array(OfferSmsHolidayList),
});
export type OfferSmsHoursPage = z.infer<typeof OfferSmsHoursPage>;

/** Time zones of a country that keep the same clock on a day. */
export const OfferSmsZoneGroup = z.object({
	zones: z.array(z.string().min(1).max(64)).min(1),
	/** How far ahead of UTC they are that day, in minutes. */
	offsetMinutes: z.number().int(),
});
export type OfferSmsZoneGroup = z.infer<typeof OfferSmsZoneGroup>;

/** A country's time zones, as the page names them. */
export const OfferSmsZones = z.object({
	groups: z.array(OfferSmsZoneGroup),
	/** Whether any of them changes its clock during that year. */
	daylightSaving: z.boolean(),
	/** Set on this page, for a country the standard table has no zone for (Kosovo): it can be changed here. */
	setByHand: z.boolean(),
});
export type OfferSmsZones = z.infer<typeof OfferSmsZones>;

/** Hours as they are being typed: what would be sent, and why they cannot be saved (nothing is saved). */
export const OfferSmsHoursPreview = z.object({
	sending: z.array(SmsSendingWindow),
	problems: z.array(OfferSmsHoursProblem),
	zones: OfferSmsZones.nullable(),
	holidays: OfferSmsHolidayList.nullable(),
	dailyLimit: z.number().int().nullable(),
	/** The row that would end the day before, and that day. */
	ends: z.object({ key: z.string(), on: IsoDate }).nullable(),
	/** The row would replace the one it was opened from, which has not started yet. */
	replaces: z.boolean(),
});
export type OfferSmsHoursPreview = z.infer<typeof OfferSmsHoursPreview>;

/** Why no offer SMS goes to a country on a day. */
export const OfferSmsNoneReason = z.enum(['no_zone', 'no_hours', 'weekday', 'holiday', 'no_overlap']);
export type OfferSmsNoneReason = z.infer<typeof OfferSmsNoneReason>;

/** A day with no offer SMS, and why. */
export const OfferSmsClosedDay = z.object({
	date: IsoDate,
	reason: OfferSmsNoneReason,
	/** The public holiday it is. */
	holiday: z.object({ name: z.string(), expected: z.boolean() }).nullable(),
});
export type OfferSmsClosedDay = z.infer<typeof OfferSmsClosedDay>;

/** "When offer SMS go to a country": one country and one of its days, worked out by the rule the send itself uses. */
export const OfferSmsWhenQuery = z.object({ country: CountryCode, day: IsoDate });
export type OfferSmsWhenQuery = z.infer<typeof OfferSmsWhenQuery>;

export const OfferSmsWhen = z.object({
	country: CountryCode,
	day: IsoDate,
	/** The country's own hours in force that day; false: the default. */
	ownHours: z.boolean(),
	/** What we send that day by its rules, before all its zones are taken together; empty with no rule in force. */
	sending: z.array(SmsSendingWindow),
	noPublicHolidays: z.boolean(),
	dailyLimit: z.number().int().nullable(),
	zones: OfferSmsZones,
	/** The stretches SMS go in: every zone inside its hours. */
	stretches: z.array(z.object({ from: IsoDateTime, to: IsoDateTime })),
	/** Set when there is none. */
	closed: OfferSmsClosedDay.nullable(),
	/** The next day with none, within a week. */
	nextClosed: OfferSmsClosedDay.nullable(),
	/** The next opening after a day with none. */
	nextOpening: IsoDateTime.nullable(),
	holidays: OfferSmsHolidayList.nullable(),
});
export type OfferSmsWhen = z.infer<typeof OfferSmsWhen>;

/** The time zone of a country the standard table has none for, set on the page. */
export const OfferSmsZoneWrite = z.object({ country: CountryCode, zone: z.string().trim().min(1).max(64) });
export type OfferSmsZoneWrite = z.infer<typeof OfferSmsZoneWrite>;

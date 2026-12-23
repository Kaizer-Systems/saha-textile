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

/**
 * One entry of the sending hours: for one country (or, with `country` null, for every country without an entry of its
 * own in force that day), from one date to another, the stretches of each local weekday an offer SMS may be delivered
 * in, and why. A weekday no window names allows nothing (the USA's Sundays); two windows on one day leave a gap between
 * them (Taiwan's 12:30–13:30). Of a country's entries in force on a day, the one that started last applies, so a dated
 * season (Saudi Arabia's Ramadan hours) or a newer rule overrides an open-ended entry for its own dates.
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
		/** The stretches of the local day it allows, by weekday. */
		windows: z.array(SmsSendingWindow).min(1).max(14),
		/** Nothing on the country's public holidays (its dated list in `countryHolidays`). */
		noPublicHolidays: z.boolean().default(false),
		/** The sources disagree or are weak: the stricter reading is used, and the owner is asked to confirm it. */
		uncertain: z.boolean().default(false),
		/** What is uncertain, the reading chosen, and what the window cannot enforce (a cap of messages a day). */
		note: z.string().trim().max(1500).default(''),
		/** The law, regulator, carrier rule or decision it comes from, each with its date. */
		source: z.string().trim().min(1).max(2500),
	})
	.refine((rule) => rule.to === null || rule.from <= rule.to, { message: 'hours_to_before_from', path: ['to'] });
export type PromotionalSmsHoursRule = z.infer<typeof PromotionalSmsHoursRule>;

/**
 * One public holiday of a country (`countryHolidays`): an entry with `noPublicHolidays` allows nothing on that local
 * date. Dated data, one row per country and date, with its source; empty until the holidays are entered.
 */
export const CountryHoliday = z.object({
	country: CountryCode,
	date: IsoDate,
	name: z.string().trim().min(1).max(200),
	source: z.string().trim().min(1).max(600),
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

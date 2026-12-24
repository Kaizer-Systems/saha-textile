import type { CountryHoliday, CountryTimeZones, PromotionalSmsHoursRule } from '@saha-textile/contracts';

import type { SmsHoursPlan } from '../consent/offer-sms-hours';
import type { TransactionContext } from './transaction-manager.port';

/**
 * What the offer SMS sending window reads (owner, 24 Dec 2026: per-country sending hours, a country's zones from a
 * table in the database, daylight saving from the tz data at the send).
 */

/** The country a mobile number belongs to, from its calling code and, where a code is shared, its own digits. */
export interface PhoneCountryPort {
	/** The ISO country of a `+<code><number>` mobile; null when none can be told (a non-geographic code, no code). */
	countryOf(mobile: string): string | null;
}

/** The countries and zones of the tz data the running copy ships, with that data's version. */
export interface TimeZoneDataPort {
	/** Every country the tz data lists with its zones, and the version (`2026b`) and source of that data. */
	countryZones(): { version: string; source: string; countries: { country: string; zones: string[] }[] };
}

/** A row for a country the tz data has no zone for, kept as it is by every refresh. */
export type AddedCountryTimeZones = Pick<CountryTimeZones, 'country' | 'zones' | 'source'>;

/** `countryTimeZones`: every country with its IANA time zones (one row per country, keyed by the country code). */
export interface CountryTimeZonesRepository {
	/** The rows of these countries; a country with no row is left out. */
	zonesOf(countries: readonly string[]): Promise<CountryTimeZones[]>;
	/**
	 * Loads the tz data's rows: a country with no row is added, a tz row of an older version is replaced, and a tz row of
	 * an older version whose country the data no longer lists is removed. A row of the same or a newer version, and an
	 * added row, are left as they are, so a second run (or a copy with older tz data) changes nothing. Returns how many
	 * rows it wrote or removed.
	 */
	refreshFromTz(
		version: string,
		source: string,
		countries: readonly { country: string; zones: string[] }[],
		now: string,
	): Promise<number>;
	/** Adds these rows for countries with no row yet; a country that has one is left as it is. Returns how many. */
	addMissing(rows: readonly AddedCountryTimeZones[], now: string): Promise<number>;
	/**
	 * Sets the zone of a country the tz data has none for (Settings › Offer SMS hours). A row the tz data brought is
	 * never changed here: false, and nothing is written.
	 */
	setAdded(row: AddedCountryTimeZones, now: string, context?: TransactionContext): Promise<boolean>;
}

/** One stored entry with when it was added, and by whom (null: the starting data). */
export interface StoredSmsHours {
	rule: PromotionalSmsHoursRule;
	addedAt: string;
	addedBy: string | null;
}

/** `promotionalSmsHours`: the offer SMS sending hours, dated rule data keyed by each entry's key. */
export interface PromotionalSmsHoursRepository {
	/** Every entry, in key order. */
	list(): Promise<PromotionalSmsHoursRule[]>;
	/** Every entry with when it was added and by whom, in key order. */
	stored(): Promise<StoredSmsHours[]>;
	/**
	 * Adds the starting entries of each country (and of the default) that has no entry stored at all; a country with any
	 * stored entry is left alone, so a change made on the page is never undone. Returns how many it added.
	 */
	seed(rules: readonly PromotionalSmsHoursRule[]): Promise<number>;
	/**
	 * Writes what saving new hours changes: the new entry, the last days of the ones around it, and the unstarted one it
	 * replaces. Refused as a whole (`StaleRevisionError`) when one of those is not as it was read, or its key is taken.
	 */
	save(plan: Omit<SmsHoursPlan, 'problems'>, by: string, now: string, context: TransactionContext): Promise<void>;
}

/** `countryHolidays`: each country's public holidays, dated, for the entries that allow nothing on them. */
export interface CountryHolidaysRepository {
	/** The country's holidays, in date order. */
	holidaysOf(country: string): Promise<CountryHoliday[]>;
	/** The holidays of several countries, by country and date. */
	holidaysIn(countries: readonly string[]): Promise<CountryHoliday[]>;
	/**
	 * Adds the starting lists, a country's year at a time, where that year has no date stored: a year with any date is
	 * left alone, so a date a person moved or took away stays so. Returns how many dates it added.
	 */
	seed(holidays: readonly CountryHoliday[]): Promise<number>;
}

/** What a request for one more promotional SMS to a number was told: it is counted, or when the next may be. */
export type PromotionalSmsTake = { taken: true } | { taken: false; freeAt: string };

/**
 * `promotionalSmsCounts`: the promotional SMS each number was sent in the last 24 hours, for the countries that limit
 * them. Kept in the shared store, so any number of copies count together.
 */
export interface PromotionalSmsCountRepository {
	/**
	 * Counts one SMS to the number under its send key, in one write, unless `limit` were already counted in the 24 hours
	 * before `at`; then when the next may be sent. A key already counted is taken again without counting twice (a send
	 * tried again). It stays counted whatever the provider then answers.
	 */
	take(sms: { mobile: string; key: string; limit: number; at: Date }): Promise<PromotionalSmsTake>;
}

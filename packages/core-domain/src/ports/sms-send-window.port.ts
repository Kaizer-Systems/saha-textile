import type { CountryHoliday, CountryTimeZones, PromotionalSmsHoursRule } from '@saha-textile/contracts';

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
}

/** `promotionalSmsHours`: the offer SMS sending hours, dated rule data keyed by each entry's key. */
export interface PromotionalSmsHoursRepository {
	/** Every entry, in key order. */
	list(): Promise<PromotionalSmsHoursRule[]>;
	/** Adds the entries whose key is not stored yet; a stored entry is never overwritten. Returns how many it added. */
	seed(rules: readonly PromotionalSmsHoursRule[]): Promise<number>;
}

/**
 * `countryHolidays`: each country's public holidays, dated, for the entries that allow nothing on them. Empty until the
 * holidays are entered (no calendar is invented).
 */
export interface CountryHolidaysRepository {
	/** The country's holidays, in date order. */
	holidaysOf(country: string): Promise<CountryHoliday[]>;
}

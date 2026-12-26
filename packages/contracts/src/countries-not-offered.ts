import { z } from 'zod';

import { CountryCode, GeoCountry } from './address-book';
import { IsoDateTime } from './common';

/**
 * Settings › Countries we don't offer (owner, 24 Dec 2026: "keep a list of these 19 countries as an editable record
 * screen in admin stored in DB, so that those specific entries can be excluded from the country dropdown as well as
 * from the country calling dropdown for both storefront and admin").
 *
 * A listed country is never offered for a new entry. Whatever already uses it keeps it.
 */

export const COUNTRY_NOTE_MAX = 200;

/** Why a country isn't offered, in staff's own words. */
export const CountryNote = z.string().trim().max(COUNTRY_NOTE_MAX, { message: 'too_long' });

/** One stored country (`countriesNotOffered`, `_id` = its two letters). */
export const CountryNotOfferedRecord = z.object({
	code: CountryCode,
	/** A copy from the shop's country data, kept in step by the queued refresh `countries-not-offered-names`. */
	name: z.string().min(1),
	/** A copy from the shop's country data, kept in step by the same refresh. */
	callingCode: GeoCountry.shape.callingCode,
	note: CountryNote.default(''),
	addedAt: IsoDateTime.nullable().default(null),
	addedBy: z.string().nullable().default(null),
	changedAt: IsoDateTime.nullable().default(null),
	changedBy: z.string().nullable().default(null),
	/** Taken off the list: offered again. The row stays, so the first rows never come back by a second run. */
	removedAt: IsoDateTime.nullable().default(null),
	removedBy: z.string().nullable().default(null),
});
export type CountryNotOfferedRecord = z.infer<typeof CountryNotOfferedRecord>;

/** How much saved data uses a listed country today. */
export const CountryUse = z.object({
	/** Saved addresses of customers, businesses and suppliers. */
	addresses: z.number().int().nonnegative(),
	/** Customer accounts whose mobile number is of the country. */
	accounts: z.number().int().nonnegative(),
	orders: z.number().int().nonnegative(),
});
export type CountryUse = z.infer<typeof CountryUse>;

export const CountryNotOfferedRow = CountryNotOfferedRecord.pick({
	code: true,
	name: true,
	callingCode: true,
	note: true,
}).extend({ inUse: CountryUse });
export type CountryNotOfferedRow = z.infer<typeof CountryNotOfferedRow>;

/** `GET /admin/countries-not-offered`: the whole page, by name. Every change answers it again. */
export const CountriesNotOfferedResponse = z.object({
	rows: z.array(CountryNotOfferedRow),
	/** Counted together, so an order with addresses in two listed countries is one order. */
	inUse: CountryUse,
});
export type CountriesNotOfferedResponse = z.infer<typeof CountriesNotOfferedResponse>;

/** Add a country, or change one row: its note, or the country itself (`code` other than the row's). */
export const CountryNotOfferedWrite = z.object({ code: CountryCode, note: CountryNote.default('') });
export type CountryNotOfferedWrite = z.infer<typeof CountryNotOfferedWrite>;

/** One country of the lists every dropdown reads. */
export const ListedCountry = GeoCountry.extend({
	/**
	 * What a phone-code list shows for it, digits only: the calling code, and the area code after it for a country that
	 * has just one (Antigua & Barbuda: `1268`).
	 */
	phoneCode: z.string().regex(/^\d{1,7}$/),
});
export type ListedCountry = z.infer<typeof ListedCountry>;

/**
 * `GET /geo/countries`: the one list behind every country and phone-code dropdown of the shop and the admin: the
 * shop's country data minus the countries staff don't offer.
 */
export const CountryListResponse = z.object({
	/** Names this very list: it changes when the country data or Countries we don't offer change. */
	version: z.string().min(1),
	/** What a new entry can pick. */
	countries: z.array(ListedCountry),
	/** Never offered for a new entry; here so a saved address or number can still show the country it already has. */
	notOffered: z.array(ListedCountry),
});
export type CountryListResponse = z.infer<typeof CountryListResponse>;

/** The refusal's code wherever a listed country or phone code is sent: "We don't offer <country>." */
export const COUNTRY_NOT_OFFERED = 'country_not_offered';

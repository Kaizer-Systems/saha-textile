import type { CountryNotOfferedRecord } from '@saha-textile/contracts';

import type { PhoneCountryPort } from './sms-send-window.port';

/** What the lists need of a listed country: whose it is and which numbers can be its. */
export type NotOfferedCountry = Pick<CountryNotOfferedRecord, 'code' | 'name' | 'callingCode'>;

/**
 * Settings › Countries we don't offer (`countriesNotOffered`, `_id` = the country's two letters). A country taken off
 * the list keeps its row, marked removed: the first rows are written only where no row exists, so one the owner took
 * off never comes back by a second run.
 */
export interface CountryNotOfferedRepository {
	/** The countries on the list now. */
	listed(): Promise<CountryNotOfferedRecord[]>;
	/** Puts a country on the list, or back on it; false when it is on the list already. */
	add(record: CountryNotOfferedRecord): Promise<boolean>;
	/** Changes a listed country's note; false when it is not on the list. */
	changeNote(code: string, note: string, by: string | null, at: string): Promise<boolean>;
	/** Takes a country off the list; false when it is not on it. */
	remove(code: string, by: string | null, at: string): Promise<boolean>;
	/** Writes the country data's names and calling codes over the copies that differ; how many rows changed. */
	refreshCopies(countries: readonly NotOfferedCountry[]): Promise<number>;
}

/** How much saved data uses some countries: each by its two letters, and all of them together. */
export interface CountriesInRecords {
	/** Saved addresses of customers, businesses and suppliers. */
	addresses: ReadonlyMap<string, number>;
	orders: ReadonlyMap<string, number>;
	/** Orders with an address in any of them, each counted once. */
	ordersInAny: number;
}

/** Reads how much saved data uses the listed countries, for the page's "in use" words. */
export interface CountryUseRepository {
	/** An address keeps the country's two letters; an older one may hold its name instead. */
	inRecords(countries: readonly NotOfferedCountry[]): Promise<CountriesInRecords>;
	/** The mobile number of every customer account that starts with one of these calling codes. */
	accountMobiles(callingCodes: readonly string[]): AsyncIterable<string>;
}

/** What the phone data says of calling codes, beside whose a number is (`PhoneCountryPort`). */
export interface PhoneCodePort {
	/**
	 * The area code of a country whose numbers, under a calling code it shares, all start with the same one: `268` for
	 * Antigua & Barbuda under +1. Null for a country with none, or with several (the USA, Jamaica).
	 */
	areaCodeOf(country: string): string | null;
	/** Every country using a calling code: `7` gives Russia and Kazakhstan. */
	countriesUsing(callingCode: string): readonly string[];
}

/** Reads a phone number as a person writes it. */
export interface PhoneReadingPort {
	/**
	 * The number somebody typed beside the country they picked (`+44 07700 900123`), as we store it and look for it
	 * (`+447700900123`); null when it can't be read as a phone number. Each country's own rules say whether a 0 in front
	 * belongs to the number (Italy's landlines, Ivory Coast) or is only dialled at home (the UK), so there is no list of
	 * them here. A number with no country's code is an Indian one where the forms take it for one (`98300 12345`). Read
	 * again, a number that was read stays the same.
	 *
	 * The one place that turns what was typed into the number of an account: whatever saves, counts or looks for one
	 * asks here.
	 */
	numberOf(typed: string): string | null;
}

/** Whose a mobile number is, who else uses its calling code, and the number somebody typed. */
export type PhoneNumbersPort = PhoneCountryPort & PhoneCodePort & PhoneReadingPort;

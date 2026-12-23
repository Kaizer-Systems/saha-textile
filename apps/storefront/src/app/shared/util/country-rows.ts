import type { GeoCountry } from '@saha-textile/contracts';

/** A country's flag from its two letters (regional indicator symbols). */
export const flagOf = (code: string): string =>
	/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '';

/** One row of a country or calling-code picker: the flag, the code and the name in the page's language. */
export interface CountryRow {
	code: string;
	callingCode: string;
	flag: string;
	name: string;
	/** The national number lengths a mobile has there (the shop's country data). */
	mobileLengths: readonly number[];
}

/**
 * The shop's country list as its pickers show it (the address form's country and phone code pickers, the gift card
 * page's mobile number): names in the page's language where the browser has them, India first, then by name.
 */
export function countryRows(countries: readonly GeoCountry[], lang: 'en' | 'bn'): CountryRow[] {
	let names: Intl.DisplayNames | null = null;
	try {
		names = new Intl.DisplayNames([lang], { type: 'region' });
	} catch {
		names = null;
	}
	return countries
		.map((row) => ({
			code: row.code,
			callingCode: row.callingCode,
			flag: flagOf(row.code),
			name: names?.of(row.code) ?? row.name,
			mobileLengths: row.mobileLengths,
		}))
		.sort((a, b) => (a.code === 'IN' ? -1 : b.code === 'IN' ? 1 : a.name.localeCompare(b.name)));
}

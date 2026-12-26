import type { CountryListResponse, GeoCountry } from '@saha-textile/contracts';

/** A country's flag from its two letters (regional indicator symbols). */
export const flagOf = (code: string): string =>
	/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : '';

/** Country names in the page's language (nothing for a code it can't name); null in a browser without them. */
function regionNames(lang: string): Intl.DisplayNames | null {
	try {
		return new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' });
	} catch {
		return null;
	}
}

/**
 * The words "We don’t offer {{country}}." (`country_not_offered`) need from the server's refusal: the country's name in
 * the page's language. Nothing for any other refusal.
 */
export function refusedCountry(error: unknown, lang: string): { country?: string } {
	const payload = (error as { error?: { error?: { issues?: { params?: Record<string, string> }[] } } })?.error?.error;
	const params = payload?.issues?.[0]?.params;
	if (!params?.['countryCode']) return {};
	return { country: regionNames(lang)?.of(params['countryCode']) ?? params['country'] };
}

/**
 * A saved country's name in the page's language. The server's list, with the countries we don't offer, names it in a
 * browser that can't; nothing for a code neither knows, or no code.
 */
export function countryNameOf(
	code: string,
	lang: string,
	list: Pick<CountryListResponse, 'countries' | 'notOffered'>,
): string | undefined {
	if (!/^[A-Z]{2}$/.test(code)) return undefined;
	return (
		regionNames(lang)?.of(code) ?? [...list.countries, ...list.notOffered].find((row) => row.code === code)?.name
	);
}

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
 *
 * `held` is what the form holds now. Its line is there before the server has answered too, so the picker is never empty.
 */
export function countryRows(
	countries: readonly GeoCountry[],
	lang: 'en' | 'bn',
	held?: { code: string; callingCode: string },
): CountryRow[] {
	const names = regionNames(lang);
	const rows: readonly (Pick<GeoCountry, 'code' | 'callingCode' | 'mobileLengths'> & { name?: string })[] =
		held?.code && !countries.some((row) => row.code === held.code)
			? [{ ...held, mobileLengths: [] }, ...countries]
			: countries;
	return rows
		.map((row) => ({
			code: row.code,
			callingCode: row.callingCode,
			flag: flagOf(row.code),
			name: names?.of(row.code) ?? row.name ?? row.code,
			mobileLengths: row.mobileLengths,
		}))
		.sort((a, b) => (a.code === 'IN' ? -1 : b.code === 'IN' ? 1 : a.name.localeCompare(b.name)));
}

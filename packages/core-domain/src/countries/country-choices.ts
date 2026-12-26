/**
 * What the country and phone-code dropdowns of the shop and the admin offer, from the one list the server gives
 * (`GET /geo/countries`; owner, 24 Dec 2026). Browser-safe and dependency-free (`@saha-textile/core-domain/countries`),
 * so both apps read the list by one rule: a country we don't offer is never there for a new entry, and always there for
 * the record that has it.
 */

/** A country as the lists hold it: its key, its calling code, and the code shown where several share one (`1268`). */
interface CountryRow {
	code: string;
	name: string;
	callingCode: string;
	phoneCode: string;
}

/** The server's answer, as far as a dropdown goes; both empty until it has come. */
export interface CountryLists<Row extends CountryRow = CountryRow> {
	countries: readonly Row[];
	notOffered: readonly Row[];
}

const byName = (a: CountryRow, b: CountryRow): number => a.name.localeCompare(b.name, 'en');

/** Every country, offered or not: for the sign-in lists, and for the name of a saved country. */
export function everyCountry<Row extends CountryRow>(lists: CountryLists<Row>): readonly Row[] {
	return lists.notOffered.length ? [...lists.countries, ...lists.notOffered].sort(byName) : lists.countries;
}

/** The countries a form offers: those we offer, and what the record being changed already has (`saved`). */
export function countriesFor<Row extends CountryRow>(
	lists: CountryLists<Row>,
	saved: readonly (string | null | undefined)[] = [],
): readonly Row[] {
	const kept = lists.notOffered.filter((row) => saved.includes(row.code));
	return everyCountry({ countries: lists.countries, notOffered: kept });
}

/** One line of a phone-code dropdown: the code without its `+`, and the country whose flag stands beside it. */
export interface PhoneCodeChoice {
	phoneCode: string;
	/** Null for a saved code the list does not know, and for the chosen code while the list has not come. */
	country: string | null;
}

/**
 * The lines of a phone-code dropdown: one for each country given, so a code several countries share stays while one of
 * them is offered. A code already in the form (`saved`) always has its line, also before the server has answered, so the
 * form never loses it and can be sent.
 */
export function phoneCodesFor(
	lists: CountryLists,
	saved: readonly (string | null | undefined)[] = [],
): readonly PhoneCodeChoice[] {
	const choices: PhoneCodeChoice[] = lists.countries.map(({ phoneCode, code }) => ({ phoneCode, country: code }));
	for (const phoneCode of new Set(saved)) {
		if (!phoneCode || choices.some((row) => row.phoneCode === phoneCode)) continue;
		const country = lists.notOffered.find((row) => row.phoneCode === phoneCode)?.code ?? null;
		choices.unshift({ phoneCode, country });
	}
	return choices;
}

/**
 * The countries behind saved calling codes no offered country uses (+599 while Curaçao is listed), for a picker whose
 * lines are countries: with them in `countriesFor`, a saved number keeps its flag and code.
 */
export function countriesOfCodes(lists: CountryLists, callingCodes: readonly (string | null | undefined)[]): string[] {
	return callingCodes.flatMap((callingCode) => {
		if (lists.countries.some((row) => row.callingCode === callingCode)) return [];
		const row = lists.notOffered.find((listed) => listed.callingCode === callingCode);
		return row ? [row.code] : [];
	});
}

/** The calling codes of one and two digits; every other has three, and none begins with another (ITU-T E.164). */
const SHORT_CODES = /^(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;

/**
 * An international number (`+599 7…`) as the two boxes of a form: the phone code and the rest. Null when it holds no
 * number, or begins with no phone code (0).
 *
 * The lists give the longest code (`1268`), also of a country we don't offer. Without them (the server's answer is late
 * or missing) the calling code itself is read, so a saved number is never shown under a wrong code.
 */
export function splitPhone(
	phone: string | null | undefined,
	lists?: CountryLists,
): { phoneCode: string; number: string } | null {
	const digits = (phone ?? '').replace(/\D/g, '');
	if (!digits || digits.startsWith('0')) return null;
	const listed = lists ? everyCountry(lists).filter((row) => digits.startsWith(row.phoneCode)) : [];
	const [longest] = listed.map((row) => row.phoneCode).sort((a, b) => b.length - a.length);
	const phoneCode = longest ?? SHORT_CODES.exec(digits)?.[0] ?? digits.slice(0, 3);
	return { phoneCode, number: digits.slice(phoneCode.length) };
}

import type { CountryUse, GeoCountry, ListedCountry, PhoneNumber } from '@saha-textile/contracts';

import type { CountryUseRepository, NotOfferedCountry, PhoneCodePort, PhoneCountryPort } from '../ports/index';
import { countryAbroad } from '../shipping/abroad';

/**
 * Countries we don't offer (owner, 24 Dec 2026): the one country and phone-code list of the shop and the admin, and
 * what the server refuses. The list works by country, never by code: two countries may share a calling code, and the
 * code stays in the lists while any offered country uses it.
 */

/** `+91` and `9830012345` as one number. */
const joined = (phone: PhoneNumber): string => `+${phone.countryCallingCode}${phone.number}`;

const digitsOf = (mobile: string): string => mobile.replace(/\D/g, '');

/**
 * The listed country a mobile number belongs to, else null. Under a code several countries share, the number's own
 * digits tell them apart (+7 6… and +7 7… are Kazakhstan, the rest Russia). A number whose country can't be told is
 * refused only when every country of its code is listed: the code stays while any offered country uses it. A number
 * without its `+` names no country (an Indian 85000 12345 is not North Korea's +850).
 */
export function countryNotOfferedOf(
	mobile: string,
	listed: readonly NotOfferedCountry[],
	phones: PhoneCountryPort & PhoneCodePort,
): NotOfferedCountry | null {
	if (!mobile.trim().startsWith('+')) return null;
	const digits = digitsOf(mobile);
	const sharing = listed.filter((row) => digits.startsWith(row.callingCode));
	const [first] = sharing;
	if (!first) return null;
	const own = phones.countryOf(`+${digits}`);
	if (own) return sharing.find((row) => row.code === own) ?? null;
	return phones.countriesUsing(first.callingCode).every((code) => sharing.some((row) => row.code === code))
		? first
		: null;
}

/** The shop's country data split into what a new entry can pick and what it never can. */
export function countryLists(
	countries: readonly GeoCountry[],
	listed: readonly Pick<NotOfferedCountry, 'code'>[],
	codes: Pick<PhoneCodePort, 'areaCodeOf'>,
): { countries: ListedCountry[]; notOffered: ListedCountry[] } {
	const left = new Set(listed.map((row) => row.code));
	const rows = countries.map((row) => ({
		...row,
		phoneCode: `${row.callingCode}${codes.areaCodeOf(row.code) ?? ''}`,
	}));
	return {
		countries: rows.filter((row) => !left.has(row.code)),
		notOffered: rows.filter((row) => left.has(row.code)),
	};
}

/** A saved address as far as its countries go; an older one holds a country's name, or one phone string. */
export interface AddressCountries {
	countryCode?: string | null;
	country?: string | null;
	mobile?: PhoneNumber | null;
	altMobile?: PhoneNumber | null;
	phone?: string | null;
}

/** Which box of the address form names a country we don't offer. */
export interface AddressCountryRefusal {
	field: 'countryCode' | 'mobile' | 'altMobile';
	country: NotOfferedCountry;
}

const isIn = (address: AddressCountries, row: NotOfferedCountry): boolean =>
	[address.countryCode, address.country].some((kept) => {
		const text = (kept ?? '').trim().toLowerCase();
		return text === row.code.toLowerCase() || text === row.name.toLowerCase();
	});

/** The numbers an address holds, each with its box: an address saved before the phone boxes has one string. */
const numbersOf = (address: AddressCountries): { field: 'mobile' | 'altMobile'; mobile: string }[] => {
	const mobile = address.mobile ? joined(address.mobile) : address.phone;
	return [
		...(mobile ? [{ field: 'mobile' as const, mobile }] : []),
		...(address.altMobile ? [{ field: 'altMobile' as const, mobile: joined(address.altMobile) }] : []),
	];
};

/**
 * What an address may not say: a country we don't offer, or a number of one. That holds for a new address, for an
 * address picked at a checkout and for a saved address that is edited: to save it, an offered country is picked. Only an
 * order placed before its country was listed keeps what its address says (`kept`).
 */
export function addressCountriesNotOffered(
	address: AddressCountries,
	kept: AddressCountries | null,
	listed: readonly NotOfferedCountry[],
	phones: PhoneCountryPort & PhoneCodePort,
): AddressCountryRefusal[] {
	const refusals: AddressCountryRefusal[] = [];
	const country = listed.find((row) => isIn(address, row));
	if (country && !(kept && isIn(kept, country))) refusals.push({ field: 'countryCode', country });

	const ownerOf = (mobile: string) => countryNotOfferedOf(mobile, listed, phones);
	const owners = new Set(kept ? numbersOf(kept).map(({ mobile }) => ownerOf(mobile)?.code) : []);
	for (const { field, mobile } of numbersOf(address)) {
		const owner = ownerOf(mobile);
		if (owner && !owners.has(owner.code)) refusals.push({ field, country: owner });
	}
	return refusals;
}

/**
 * Whether staff may list a country. The shop's own country never can be: its locations, GST registrations and the
 * shop's own address are all there (none of them can be saved in another country).
 */
export const isShopsOwnCountry = (code: string, homeCountry: string): boolean =>
	countryAbroad({ countryCode: code }, homeCountry) === null;

/** The listed countries whose name or calling code the country data now gives differently, as it gives them. */
export function changedCopies(
	listed: readonly NotOfferedCountry[],
	countries: readonly NotOfferedCountry[],
): NotOfferedCountry[] {
	return listed.flatMap((row) => {
		const now = countries.find((country) => country.code === row.code);
		if (!now || (now.name === row.name && now.callingCode === row.callingCode)) return [];
		return [{ code: now.code, name: now.name, callingCode: now.callingCode }];
	});
}

/** What saved data uses the listed countries, each on its own and all together (the page's "in use" words). */
export async function countryUse(
	listed: readonly NotOfferedCountry[],
	records: CountryUseRepository,
	phones: PhoneCountryPort & PhoneCodePort,
): Promise<{ of(code: string): CountryUse; all: CountryUse }> {
	const accounts = new Map<string, number>();
	const saved = await records.inRecords(listed);
	for await (const mobile of records.accountMobiles([...new Set(listed.map((row) => row.callingCode))])) {
		const owner = countryNotOfferedOf(mobile, listed, phones);
		if (owner) accounts.set(owner.code, (accounts.get(owner.code) ?? 0) + 1);
	}
	const sum = (counts: ReadonlyMap<string, number>) => [...counts.values()].reduce((all, one) => all + one, 0);
	return {
		of: (code) => ({
			addresses: saved.addresses.get(code) ?? 0,
			accounts: accounts.get(code) ?? 0,
			orders: saved.orders.get(code) ?? 0,
		}),
		all: { addresses: sum(saved.addresses), accounts: sum(accounts), orders: saved.ordersInAny },
	};
}

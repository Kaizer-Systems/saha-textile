import { normalisePhone } from '@saha-textile/contracts';
import type { PhoneNumbersPort } from '@saha-textile/core-domain';
import { Metadata, type MetadataJson } from 'libphonenumber-js/core';
import {
	type CountryCode,
	getCountries,
	getCountryCallingCode,
	parsePhoneNumberFromString,
} from 'libphonenumber-js/max';
// Read from `core` with the same data: the CommonJS build of `max`, which the API runs on, does not export the class.
import maxMetadata from 'libphonenumber-js/max/metadata';

import { LibphonenumberPhoneCountry } from './phone-and-zones.adapter';

const known = new Set<string>(getCountries());
const isKnown = (country: string): country is CountryCode => known.has(country);

/** What libphonenumber keeps of one country: the digits its numbers start with, where a shared code needs them. */
interface NumberingPlan {
	leadingDigits(): string | undefined;
}

/**
 * Calling codes beside a number's country, and the number somebody typed, from libphonenumber's data: which countries
 * share a code, and the one area code a country's numbers start with (`268`). Its pattern names several for the
 * Dominican Republic, Jamaica and Puerto Rico, and none for the USA and Canada: those have no single area code.
 */
export class LibphonenumberPhoneCodes extends LibphonenumberPhoneCountry implements PhoneNumbersPort {
	areaCodeOf(country: string): string | null {
		if (!isKnown(country)) return null;
		const metadata = new Metadata(maxMetadata as unknown as MetadataJson);
		metadata.selectNumberingPlan(country);
		const leading = (metadata.numberingPlan as unknown as NumberingPlan).leadingDigits();
		return leading && /^\d{3}$/.test(leading) ? leading : null;
	}

	countriesUsing(callingCode: string): readonly string[] {
		return getCountries().filter((country) => getCountryCallingCode(country) === callingCode);
	}

	/**
	 * Only a text that is a number as a whole is read: the library alone would also pick one out of a sentence. It is
	 * refused when the library finds no number in it, never by `isValid()`, which follows the ranges given out when its
	 * data was made and says no to newer ones.
	 */
	numberOf(typed: string): string | null {
		const written = normalisePhone(typed);
		return /^\+\d+$/.test(written) ? (parsePhoneNumberFromString(written)?.number ?? null) : null;
	}
}

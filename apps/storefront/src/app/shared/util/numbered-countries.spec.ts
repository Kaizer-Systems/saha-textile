import { describe, expect, it } from 'vitest';

import { numberedCountries } from './numbered-countries';

import type { ICountry } from '@data-access/interfaces/country.interface';

const row = (code: string, name: string, callingCode: string) => ({
	code,
	name,
	callingCode,
	phoneCode: callingCode,
});
const LISTS = {
	countries: [row('IN', 'India', '91'), row('SG', 'Singapore', '65')],
	notOffered: [row('SM', 'San Marino', '378')],
};
const NUMBERED = [
	{ id: 356, name: 'India', iso_3166_2: 'IN' },
	{ id: 674, name: 'San Marino', iso_3166_2: 'SM' },
	{ id: 0, name: 'Nowhere', iso_3166_2: 'ZZ' },
] as ICountry[];

describe('numberedCountries', () => {
	it('gives the countries we offer, under their numbers', () => {
		expect(numberedCountries(LISTS, NUMBERED).map((country) => country.id)).toEqual([356]);
	});

	it('adds the country a saved address already has', () => {
		expect(numberedCountries(LISTS, NUMBERED, 'SM').map((country) => country.id)).toEqual([356, 674]);
	});
});

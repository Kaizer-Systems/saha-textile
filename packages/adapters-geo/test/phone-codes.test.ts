import { describe, expect, it } from 'vitest';

import { LibphonenumberPhoneCodes } from '../src/index';

describe('calling codes', () => {
	const phones = new LibphonenumberPhoneCodes();

	it('gives the one area code of a country under a shared code', () => {
		expect(['AG', 'AS', 'BS'].map((country) => phones.areaCodeOf(country))).toEqual(['268', '684', '242']);
		// None, several, a country of its own code, and one the phone data does not know.
		expect(['US', 'CA', 'JM', 'DO', 'PR', 'IN', 'KZ', 'ZZ'].map((country) => phones.areaCodeOf(country))).toEqual(
			Array.from({ length: 8 }, () => null),
		);
	});

	it('names every country of a calling code', () => {
		expect([...phones.countriesUsing('7')].sort()).toEqual(['KZ', 'RU']);
		expect([...phones.countriesUsing('599')].sort()).toEqual(['BQ', 'CW']);
		expect(phones.countriesUsing('91')).toEqual(['IN']);
		expect(phones.countriesUsing('999')).toEqual([]);
	});

	it('still tells a number’s country by its digits', () => {
		expect(phones.countryOf('+5997171234')).toBe('BQ');
		expect(phones.countryOf('+77011234567')).toBe('KZ');
	});
});

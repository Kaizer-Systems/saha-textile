import { type Examples, getCountries, getExampleNumber } from 'libphonenumber-js/max';
import examples from 'libphonenumber-js/mobile/examples';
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

describe('the number somebody typed', () => {
	const phones = new LibphonenumberPhoneCodes();

	/** The example mobile of every country libphonenumber knows, in the ways a person may write it after its code. */
	const mobiles = getCountries().map((country) => {
		const example = getExampleNumber(country, examples as unknown as Examples)!;
		const code = `+${example.countryCallingCode}`;
		return {
			country,
			number: example.number,
			ways: {
				international: example.formatInternational(),
				'without the 0 of home': `${code} ${example.nationalNumber}`,
				'as written at home': `${code} ${example.formatNational()}`,
			},
		};
	});

	it('is the same one in each way a mobile of every country is written', () => {
		expect(mobiles.length).toBeGreaterThan(240);
		const wrong = mobiles.flatMap(({ country, number, ways }) =>
			Object.entries(ways)
				.filter(([, typed]) => phones.numberOf(typed) !== number)
				.map(([way, typed]) => `${country} ${way}: ${typed}`),
		);
		expect(wrong).toEqual([]);
	});

	it('stays the same when it is read again', () => {
		expect(mobiles.filter(({ number }) => phones.numberOf(number) !== number)).toEqual([]);
	});

	it('loses the 0 that is only dialled at home, and keeps the one that belongs to it', () => {
		expect(phones.numberOf('+44 07700 900123')).toBe('+447700900123');
		expect(phones.numberOf('+44 (0)7700 900-123')).toBe('+447700900123');
		expect(phones.numberOf('+49 01512 3456789')).toBe('+4915123456789');
		expect(phones.numberOf('+39 06 6982 1234')).toBe('+390669821234');
		expect(phones.numberOf('+225 07 12 34 56 78')).toBe('+2250712345678');
	});

	it.each(['9830012345', '98300 12345', '098300-12345', '91 98300 12345', '+91 (98300) 12345', ' +91 ৯৮৩০০ ১২৩৪৫ '])(
		'reads %s as one Indian mobile',
		(typed) => expect(phones.numberOf(typed)).toBe('+919830012345'),
	);

	it.each([
		'',
		'+',
		'+91',
		'+12',
		'+999 12345678',
		`+44 ${'7'.repeat(20)}`,
		'7700 900123 4',
		'call +44 7700 900123',
		'+44 7700 900123 ext. 4',
		'asha@example.test',
	])('finds no number in %j', (typed) => expect(phones.numberOf(typed)).toBeNull());

	it('reads a number its country has not given out: whoever can register today still can', () => {
		expect(phones.numberOf('+91 12345 67890')).toBe('+911234567890');
		expect(phones.numberOf('+919830012')).toBe('+919830012');
	});
});

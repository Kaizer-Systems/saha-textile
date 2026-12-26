import { describe, expect, it } from 'vitest';

import { countriesFor, countriesOfCodes, everyCountry, phoneCodesFor, splitPhone } from '../src/countries/index';

const row = (code: string, name: string, callingCode: string, phoneCode = callingCode) => ({
	code,
	name,
	callingCode,
	phoneCode,
});
const lists = {
	countries: [row('BM', 'Bermuda', '1', '1441'), row('IN', 'India', '91'), row('RU', 'Russia', '7')],
	notOffered: [row('CW', 'Curaçao', '599'), row('KZ', 'Kazakhstan', '7'), row('SM', 'San Marino', '378')],
};
const NONE = { countries: [], notOffered: [] };
const codes = (rows: readonly { code: string }[]) => rows.map((one) => one.code);

describe('the countries a form offers', () => {
	it('are those we offer, plus the one its record already has, by name', () => {
		expect(countriesFor(lists)).toBe(lists.countries);
		expect(codes(countriesFor(lists, ['IN', null, undefined]))).toEqual(['BM', 'IN', 'RU']);
		expect(codes(countriesFor(lists, ['CW']))).toEqual(['BM', 'CW', 'IN', 'RU']);
	});

	it('are all of them where a customer whose country was listed later must get in', () => {
		expect(codes(everyCountry(lists))).toEqual(['BM', 'CW', 'IN', 'KZ', 'RU', 'SM']);
		expect(everyCountry(NONE)).toEqual([]);
	});
});

describe('the phone codes a form offers', () => {
	it('keep a shared code while a country with it is offered, and lose one only listed countries use', () => {
		expect(phoneCodesFor(lists)).toEqual([
			{ phoneCode: '1441', country: 'BM' },
			{ phoneCode: '91', country: 'IN' },
			{ phoneCode: '7', country: 'RU' },
		]);
	});

	it('always have the code already in the form', () => {
		expect(phoneCodesFor(lists, ['599', '91', '', null])[0]).toEqual({ phoneCode: '599', country: 'CW' });
		expect(phoneCodesFor(lists, ['599', '91'])).toHaveLength(4);
		// A code the list does not know, and any code before the server has answered.
		expect(phoneCodesFor(lists, ['999'])[0]).toEqual({ phoneCode: '999', country: null });
		expect(phoneCodesFor(NONE, ['91', '91'])).toEqual([{ phoneCode: '91', country: null }]);
	});
});

describe('the countries behind saved calling codes', () => {
	it('are named only where no offered country has the code', () => {
		expect(countriesOfCodes(lists, ['599', '91', '7', '999', undefined])).toEqual(['CW']);
	});
});

describe('a number split into its phone code and the rest', () => {
	const canada = { ...lists, countries: [...lists.countries, row('CA', 'Canada', '1')] };

	it.each([
		['+14415550123', '1441', '5550123'],
		['+14155550123', '1', '4155550123'],
		['+5997771234', '599', '7771234'],
		['+91 90000 00000', '91', '9000000000'],
		['+91', '91', ''],
	])('reads %s by the list, a country we do not offer included', (phone, phoneCode, number) => {
		expect(splitPhone(phone, canada)).toEqual({ phoneCode, number });
	});

	it.each([
		['+14415550123', '1', '4415550123'],
		['+79161234567', '7', '9161234567'],
		['+447911123456', '44', '7911123456'],
		['+5997771234', '599', '7771234'],
		['+3851234567', '385', '1234567'],
		['+9771234567', '977', '1234567'],
	])('reads %s by its calling code when the list has not come', (phone, phoneCode, number) => {
		expect(splitPhone(phone)).toEqual({ phoneCode, number });
	});

	it('gives nothing back for no number, and for one with no phone code', () => {
		for (const phone of [null, undefined, '', 'abc', '0', '09000000000']) expect(splitPhone(phone)).toBeNull();
	});
});

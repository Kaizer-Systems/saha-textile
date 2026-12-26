import { describe, expect, it } from 'vitest';

import {
	CountriesNotOfferedResponse,
	COUNTRY_NOTE_MAX,
	CountryListResponse,
	CountryNotOfferedRecord,
	CountryNotOfferedWrite,
} from '../src/countries-not-offered';

/** Settings › Countries we don't offer (owner, 24 Dec 2026): what goes in, what is stored and what the lists carry. */

const country = {
	code: 'AG',
	name: 'Antigua and Barbuda',
	callingCode: '1',
	subdivisionLabel: 'none',
	postalCodeLabel: 'none',
	postalCodeRequired: false,
	postalCodePattern: null,
	mobileLengths: [10],
	hasSubdivisions: false,
	phoneCode: '1268',
};

describe('a change to the page', () => {
	it('takes two letters, kept as capitals, and a note of at most 200 characters, trimmed; no note is an empty one', () => {
		expect(CountryNotOfferedWrite.parse({ code: 'SM' })).toEqual({ code: 'SM', note: '' });
		expect(CountryNotOfferedWrite.parse({ code: 'SM', note: ' No SMS there ' }).note).toBe('No SMS there');
		expect(CountryNotOfferedWrite.safeParse({ code: 'SM', note: 'x'.repeat(COUNTRY_NOTE_MAX) }).success).toBe(true);
		const long = CountryNotOfferedWrite.safeParse({ code: 'SM', note: 'x'.repeat(COUNTRY_NOTE_MAX + 1) });
		expect(long.error?.issues[0]).toMatchObject({ path: ['note'], message: 'too_long' });
		expect(CountryNotOfferedWrite.parse({ code: 'sm' }).code).toBe('SM');
		for (const code of ['SMR', '1A', '', undefined])
			expect(CountryNotOfferedWrite.safeParse({ code }).success, String(code)).toBe(false);
	});
});

describe('a stored country', () => {
	it('fills in who and when as unknown, and is on the list until it is taken off', () => {
		expect(CountryNotOfferedRecord.parse({ code: 'SM', name: 'San Marino', callingCode: '378' })).toEqual({
			code: 'SM',
			name: 'San Marino',
			callingCode: '378',
			note: '',
			addedAt: null,
			addedBy: null,
			changedAt: null,
			changedBy: null,
			removedAt: null,
			removedBy: null,
		});
	});
});

describe('the page and the one list of the dropdowns', () => {
	it('carries what uses each country, never less than nothing', () => {
		const inUse = { addresses: 1, accounts: 0, orders: 2 };
		const page = { rows: [{ code: 'SM', name: 'San Marino', callingCode: '378', note: '', inUse }], inUse };
		expect(CountriesNotOfferedResponse.parse(page)).toEqual(page);
		expect(CountriesNotOfferedResponse.safeParse({ ...page, inUse: { ...inUse, orders: -1 } }).success).toBe(false);
	});

	it('names its version, and a phone code with an area code keeps it', () => {
		const list = { version: 'v1', countries: [country], notOffered: [] };
		expect(CountryListResponse.parse(list)).toEqual(list);
		expect(CountryListResponse.safeParse({ ...list, version: '' }).success).toBe(false);
		expect(
			CountryListResponse.safeParse({ ...list, countries: [{ ...country, phoneCode: '+1268' }] }).success,
		).toBe(false);
	});
});

import { describe, expect, it } from 'vitest';

import { IntlTimeZoneData, LibphonenumberPhoneCountry } from '../src/index';

describe('the country of a mobile number', () => {
	const phones = new LibphonenumberPhoneCountry();

	it('reads it from the calling code', () => {
		expect(phones.countryOf('+919876543210')).toBe('IN');
		expect(phones.countryOf('+33 6 12 34 56 78')).toBe('FR');
	});

	it('tells the countries of a shared code apart by the number’s own digits', () => {
		expect(phones.countryOf('+12125550123')).toBe('US'); // New York
		expect(phones.countryOf('+18085551234')).toBe('US'); // Hawaii
		expect(phones.countryOf('+14165550123')).toBe('CA'); // Toronto
		expect(phones.countryOf('+18765550123')).toBe('JM'); // Jamaica
		expect(phones.countryOf('+447781123456')).toBe('GG');
		expect(phones.countryOf('+447624123456')).toBe('IM');
		expect(phones.countryOf('+79161234567')).toBe('RU');
		expect(phones.countryOf('+77012345678')).toBe('KZ');
	});

	it('counts a number that fits no country of its code as the code’s main country, and a non-geographic code as none', () => {
		expect(phones.countryOf('+15555550123')).toBe('US');
		expect(phones.countryOf('+447700900123')).toBe('GB');
		expect(phones.countryOf('+80012345678')).toBeNull();
		expect(phones.countryOf('9876543210')).toBeNull();
	});
});

describe('the countries and zones of the tz data Node ships', () => {
	it('lists every current country with its zones, under the tz data’s version', () => {
		const data = new IntlTimeZoneData({ tz: '2026b', icu: '78.3', node: '24.17.0' }).countryZones();
		expect(data.version).toBe('2026b');
		expect(data.source).toBe('IANA tz data 2026b in ICU 78.3 (Node 24.17.0)');
		const byCountry = new Map(data.countries.map((row) => [row.country, row.zones]));
		expect(byCountry.get('IN')).toEqual(['Asia/Calcutta']);
		expect(byCountry.get('GB')).toEqual(['Europe/London']);
		expect(byCountry.get('US')).toEqual(expect.arrayContaining(['America/New_York', 'Pacific/Honolulu']));
		expect(byCountry.get('RU')?.length).toBeGreaterThan(10);
		// Old codes ICU maps to a current one, and codes with no zone, are left out.
		expect(byCountry.has('UK')).toBe(false);
		expect(byCountry.has('SU')).toBe(false);
		expect(byCountry.has('ZZ')).toBe(false);
		expect(data.countries.length).toBeGreaterThan(240);
	});

	it('names the ICU version when the tz version is not reported, and says when neither is', () => {
		expect(new IntlTimeZoneData({ icu: '78.3' }).countryZones()).toMatchObject({
			version: 'icu-78.3',
			source: 'IANA tz data icu-78.3 in ICU 78.3 (Node unknown)',
		});
		expect(new IntlTimeZoneData({}).countryZones().version).toBe('icu-unknown');
		expect(new IntlTimeZoneData().countryZones().version).toBe(process.versions.tz);
	});
});

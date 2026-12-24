import { afterEach, describe, expect, it, vi } from 'vitest';

import { countryRows, refusedCountry } from './country-rows';

import type { GeoCountry } from '@saha-textile/contracts';

const refusal = (params?: Record<string, string>) => ({
	error: { error: { issues: [{ code: 'country_not_offered', params }] } },
});

afterEach(() => vi.restoreAllMocks());

describe('refusedCountry', () => {
	it('names the refused country in the page’s language', () => {
		const error = refusal({ country: 'San Marino', countryCode: 'SM' });
		expect(refusedCountry(error, 'en')).toEqual({ country: 'San Marino' });
		expect(refusedCountry(error, 'bn')).toEqual({
			country: new Intl.DisplayNames(['bn'], { type: 'region' }).of('SM'),
		});
	});

	it('takes the server’s name in a browser that can’t name regions', () => {
		vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
			throw new Error('no region names');
		});
		expect(refusedCountry(refusal({ country: 'San Marino', countryCode: 'SM' }), 'bn')).toEqual({
			country: 'San Marino',
		});
	});

	it('gives nothing for another refusal, or none', () => {
		expect(refusedCountry(refusal(), 'en')).toEqual({});
		expect(refusedCountry({ error: { error: { issues: [] } } }, 'en')).toEqual({});
		expect(refusedCountry({ error: { error: {} } }, 'en')).toEqual({});
		expect(refusedCountry({ error: {} }, 'en')).toEqual({});
		expect(refusedCountry({}, 'en')).toEqual({});
		expect(refusedCountry(null, 'en')).toEqual({});
	});
});

describe('countryRows with the country a form holds', () => {
	const india = { code: 'IN', name: 'India', callingCode: '91', mobileLengths: [10] } as unknown as GeoCountry;

	it('adds its line only while the list does not have it', () => {
		const held = { code: 'IN', callingCode: '91' };
		expect(countryRows([], 'en', held)).toMatchObject([{ code: 'IN', name: 'India', mobileLengths: [] }]);
		expect(countryRows([india], 'en', held)).toMatchObject([{ code: 'IN', mobileLengths: [10] }]);
		// No country chosen yet.
		expect(countryRows([india], 'en', { code: '', callingCode: '' })).toHaveLength(1);
	});

	it('falls back to the code for a held country a browser can’t name', () => {
		vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
			throw new Error('no region names');
		});
		expect(countryRows([india], 'en', { code: 'SM', callingCode: '378' }).map((row) => row.name)).toEqual([
			'India',
			'SM',
		]);
	});
});

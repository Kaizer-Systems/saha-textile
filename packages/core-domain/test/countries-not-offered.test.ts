import type { GeoCountry } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	addressCountriesNotOffered,
	changedCopies,
	countryLists,
	countryNotOfferedOf,
	countryUse,
	isShopsOwnCountry,
} from '../src/countries/index';

const SAN_MARINO = { code: 'SM', name: 'San Marino', callingCode: '378' };
const CURACAO = { code: 'CW', name: 'Curaçao', callingCode: '599' };
const CARIBBEAN_NETHERLANDS = { code: 'BQ', name: 'Caribbean Netherlands', callingCode: '599' };
const KAZAKHSTAN = { code: 'KZ', name: 'Kazakhstan', callingCode: '7' };
const RUSSIA = { code: 'RU', name: 'Russia', callingCode: '7' };

/** The country of a few numbers, as the phone data would tell it. */
const phones = {
	countryOf: (mobile: string) =>
		mobile.startsWith('+378')
			? 'SM'
			: mobile.startsWith('+5999')
				? 'CW'
				: mobile.startsWith('+5997')
					? 'BQ'
					: mobile.startsWith('+77')
						? 'KZ'
						: mobile.startsWith('+79')
							? 'RU'
							: mobile.startsWith('+91')
								? 'IN'
								: null,
	areaCodeOf: (country: string) => (country === 'AG' ? '268' : null),
	countriesUsing: (callingCode: string) => (callingCode === '7' ? ['RU', 'KZ'] : ['BQ', 'CW']),
};

const geo = (code: string, name: string, callingCode: string): GeoCountry => ({
	code,
	name,
	callingCode,
	subdivisionLabel: 'state',
	postalCodeLabel: 'postal',
	postalCodeRequired: false,
	postalCodePattern: null,
	mobileLengths: [8],
	hasSubdivisions: false,
});

describe('the listed country of a mobile number', () => {
	it('is told by the number itself where countries share a calling code', () => {
		expect(countryNotOfferedOf('+378 66661212', [SAN_MARINO], phones)).toEqual(SAN_MARINO);
		expect(countryNotOfferedOf('+91 9830012345', [SAN_MARINO], phones)).toBeNull();
		// Typed without its code, a number names no country.
		expect(countryNotOfferedOf('37866661212', [SAN_MARINO], phones)).toBeNull();
		// Kazakhstan listed, Russia offered: only Kazakh numbers are refused.
		expect(countryNotOfferedOf('+77011234567', [KAZAKHSTAN], phones)).toEqual(KAZAKHSTAN);
		expect(countryNotOfferedOf('+79161234567', [KAZAKHSTAN], phones)).toBeNull();
		expect(countryNotOfferedOf('+5997171234', [CURACAO, CARIBBEAN_NETHERLANDS], phones)).toEqual(
			CARIBBEAN_NETHERLANDS,
		);
	});

	it('refuses a number of no known country only when every country of its code is listed', () => {
		expect(countryNotOfferedOf('+59911', [CURACAO, CARIBBEAN_NETHERLANDS], phones)).toEqual(CURACAO);
		expect(countryNotOfferedOf('+7011', [KAZAKHSTAN], phones)).toBeNull();
	});
});

describe('the lists every dropdown reads', () => {
	it('leave the listed countries out, and say which code a phone list shows', () => {
		const lists = countryLists(
			[geo('AG', 'Antigua & Barbuda', '1'), geo('IN', 'India', '91'), geo('SM', 'San Marino', '378')],
			[SAN_MARINO],
			phones,
		);
		expect(lists.countries.map((row) => [row.code, row.phoneCode])).toEqual([
			['AG', '1268'],
			['IN', '91'],
		]);
		expect(lists.notOffered.map((row) => [row.code, row.phoneCode])).toEqual([['SM', '378']]);
	});
});

describe('an address naming a country we don’t offer', () => {
	const listed = [SAN_MARINO, CURACAO, CARIBBEAN_NETHERLANDS];
	const curacaoMobile = { countryCallingCode: '599', number: '9991234' };
	const indianMobile = { countryCallingCode: '91', number: '9830012345' };
	const sanMarino = { countryCode: 'SM', mobile: { countryCallingCode: '378', number: '66661212' } };

	it('is refused on the box that names it', () => {
		expect(addressCountriesNotOffered(sanMarino, null, listed, phones)).toEqual([
			{ field: 'countryCode', country: SAN_MARINO },
			{ field: 'mobile', country: SAN_MARINO },
		]);
		expect(
			addressCountriesNotOffered(
				{ countryCode: 'IN', mobile: indianMobile, altMobile: curacaoMobile },
				null,
				listed,
				phones,
			),
		).toEqual([{ field: 'altMobile', country: CURACAO }]);
		expect(
			addressCountriesNotOffered(
				{ countryCode: 'IN', mobile: indianMobile, altMobile: null },
				null,
				listed,
				phones,
			),
		).toEqual([]);
	});

	it('reads an address saved before the country and phone boxes: a name and one number', () => {
		const old = { countryCode: null, country: 'San Marino', phone: '+37866661212' };
		expect(addressCountriesNotOffered(old, null, listed, phones)).toEqual([
			{ field: 'countryCode', country: SAN_MARINO },
			{ field: 'mobile', country: SAN_MARINO },
		]);
		expect(addressCountriesNotOffered({ country: 'India', phone: null }, null, listed, phones)).toEqual([]);
	});

	it('keeps the country and the number an order’s address already has', () => {
		expect(
			addressCountriesNotOffered(
				sanMarino,
				{ countryCode: 'SM', mobile: { countryCallingCode: '378', number: '66660000' } },
				listed,
				phones,
			),
		).toEqual([]);
		// An older row: the country's name and one phone string.
		expect(
			addressCountriesNotOffered(sanMarino, { country: ' san marino ', phone: '+378 66661212' }, listed, phones),
		).toEqual([]);
		expect(
			addressCountriesNotOffered(
				{ countryCode: 'IN', mobile: curacaoMobile },
				{ countryCode: 'IN', mobile: indianMobile, altMobile: curacaoMobile },
				listed,
				phones,
			),
		).toEqual([]);
		// Another country we don't offer is still a new one.
		expect(
			addressCountriesNotOffered(
				{ countryCode: 'CW', mobile: curacaoMobile },
				{ countryCode: 'SM', mobile: { countryCallingCode: '599', number: '7171234' } },
				listed,
				phones,
			),
		).toEqual([
			{ field: 'countryCode', country: CURACAO },
			{ field: 'mobile', country: CURACAO },
		]);
	});
});

describe('the shop’s own country', () => {
	it('is the only one staff can’t list', () => {
		expect(isShopsOwnCountry('IN', 'IN')).toBe(true);
		expect(isShopsOwnCountry('SM', 'IN')).toBe(false);
	});
});

describe('the copies of the country data', () => {
	it('names the rows the data now gives differently, and leaves the others', () => {
		expect(
			changedCopies(
				[SAN_MARINO, CURACAO, KAZAKHSTAN, RUSSIA],
				[geo('SM', 'San Marino', '378'), geo('CW', 'Curacao', '599'), geo('KZ', 'Kazakhstan', '997')],
			),
		).toEqual([
			{ code: 'CW', name: 'Curacao', callingCode: '599' },
			{ code: 'KZ', name: 'Kazakhstan', callingCode: '997' },
		]);
	});
});

describe('what saved data uses the listed countries', () => {
	it('counts addresses, accounts and orders, each country alone and all together', async () => {
		const accountMobiles = vi.fn(async function* (_codes: readonly string[]) {
			yield '+5999991234';
			yield '+5999990000';
			yield '+5997171234';
		});
		const use = await countryUse(
			[SAN_MARINO, CURACAO],
			{
				inRecords: async () => ({
					addresses: new Map([
						['SM', 2],
						['CW', 1],
					]),
					orders: new Map([
						['SM', 1],
						['CW', 1],
					]),
					ordersInAny: 1,
				}),
				accountMobiles,
			},
			phones,
		);
		expect(accountMobiles).toHaveBeenCalledWith(['378', '599']);
		expect(use.of('CW')).toEqual({ addresses: 1, accounts: 2, orders: 1 });
		expect(use.of('BQ')).toEqual({ addresses: 0, accounts: 0, orders: 0 });
		expect(use.all).toEqual({ addresses: 3, accounts: 2, orders: 1 });
	});

	it('is nothing while the list is empty', async () => {
		const use = await countryUse(
			[],
			{
				inRecords: async () => ({ addresses: new Map(), orders: new Map(), ordersInAny: 0 }),
				accountMobiles: async function* () {},
			},
			phones,
		);
		expect(use.all).toEqual({ addresses: 0, accounts: 0, orders: 0 });
	});
});

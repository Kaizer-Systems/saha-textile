import type { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	HSN_RATES,
	buildSalesRows,
	cityKey,
	continentOf,
	type InsightRowContext,
	type InsightShipTo,
	placeOf,
	postalKey,
	shipToOf,
} from '../src';

/** Insights › the order globe: every geographic figure counts where the order ships (owner, 2 Dec 2026). */

const address = (over: Record<string, unknown> = {}) => ({
	fullName: 'Rupa Sen',
	line1: '1 Road',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700026',
	country: 'IN',
	countryCode: 'IN',
	...over,
});

const order = (over: Record<string, unknown> = {}) =>
	({
		id: 'o1',
		orderNumber: 'ST-1',
		userId: null,
		currency: 'INR',
		lines: [
			{
				lineId: 'l1',
				productId: 'p1',
				variationId: null,
				quantity: 1,
				unitPriceINR: 3000,
				lineTotalINR: 3000,
				couponINR: 0,
				categoryIds: [],
				mainCategoryId: null,
				role: 'product',
			},
		],
		coupons: [],
		channel: 'shop',
		buyer: { kind: 'person', customerId: 'c1', businessId: null },
		...over,
	}) as unknown as Order;

const KOLKATA = {
	state: 'IN-WB',
	city: 'Kolkata',
	at: [88.36, 22.52] as [number, number],
	cityAt: [88.37, 22.57] as [number, number],
};
const LONDON = {
	state: 'London',
	city: 'London',
	at: [-0.14, 51.5] as [number, number],
	cityAt: [-0.13, 51.51] as [number, number],
};

const ctx = (over: Partial<InsightRowContext> = {}): InsightRowContext => ({
	placedAt: new Date('2026-11-28T15:00:00Z'),
	firstOrder: true,
	categoryPath: (id) => [id],
	kindLevel: 1,
	product: () => null,
	variantTerms: () => ({}),
	attributeRoles: { fabric: null, colour: null, occasion: null },
	supplierOf: () => null,
	averageCost: () => null,
	payment: { method: 'upi', feesINR: 0 },
	invoiced: () => null,
	taxSetup: { registrationAt: () => null, shipping: null },
	hsnOf: () => null,
	gstRates: HSN_RATES.entries,
	place: (shipTo) => (shipTo.country === 'IN' ? KOLKATA : shipTo.country === 'GB' ? LONDON : null),
	...over,
});

describe('continentOf', () => {
	it('groups countries as the map does, and knows nothing of a code the map lacks', () => {
		expect(continentOf('in')).toBe('Asia');
		expect(continentOf('MV')).toBe('Asia');
		expect(continentOf('MU')).toBe('Africa');
		expect(continentOf('GB')).toBe('Europe');
		expect(continentOf('US')).toBe('North America');
		expect(continentOf('BR')).toBe('South America');
		expect(continentOf('AU')).toBe('Oceania');
		expect(continentOf('AQ')).toBe('Antarctica');
		expect(continentOf('ZZ')).toBeNull();
	});
});

describe('postalKey', () => {
	it('keys a code as the free data holds it', () => {
		expect(postalKey('IN', ' 700 026 ')).toBe('700026');
		expect(postalKey('US', '10001-2345')).toBe('10001');
		expect(postalKey('gb', 'SW1A 1AA')).toBe('SW1A');
		expect(postalKey('GB', 'SW1A')).toBe('SW1A');
		expect(postalKey('IM', 'IM1 1AA')).toBe('IM1');
		expect(postalKey('JE', 'JE2 3AB')).toBe('JE2');
		expect(postalKey('GG', 'GY1 1AA')).toBe('GY1');
		expect(postalKey('CA', 'M5V 2T6')).toBe('M5V');
		expect(postalKey('IE', 'D02 X285')).toBe('D02');
		expect(postalKey('NL', '1012 AB')).toBe('1012');
		expect(postalKey('JP', '100-0001')).toBe('1000001');
	});

	it('gives nothing for a missing code', () => {
		expect(postalKey('IN', '')).toBeNull();
		expect(postalKey('IN', null)).toBeNull();
		expect(postalKey('IN', undefined)).toBeNull();
	});
});

describe('cityKey', () => {
	it('drops case, accents and punctuation', () => {
		expect(cityKey('São Paulo')).toBe('saopaulo');
		expect(cityKey("St. John's")).toBe('stjohns');
		expect(cityKey('  ')).toBeNull();
		expect(cityKey(null)).toBeNull();
		expect(cityKey(undefined)).toBeNull();
	});
});

describe('placeOf', () => {
	const shipTo = (over: Partial<InsightShipTo> = {}): InsightShipTo => ({
		country: 'IN',
		postalCode: '700026',
		city: ' Kolkata ',
		subdivisionCode: 'WB',
		...over,
	});

	it('takes the reference over the address', () => {
		expect(placeOf(shipTo(), KOLKATA)).toEqual({ ...KOLKATA, postal: '700026' });
	});

	it('falls back to the typed State, on the map’s older codes, and the typed city', () => {
		expect(placeOf(shipTo({ subdivisionCode: 'ts' }), null)).toEqual({
			state: 'IN-TG',
			city: 'Kolkata',
			postal: '700026',
			at: null,
			cityAt: null,
		});
		expect(placeOf(shipTo({ subdivisionCode: 'IN-WB' }), null).state).toBe('IN-WB');
		expect(placeOf(shipTo({ country: 'US', subdivisionCode: 'CA' }), null).state).toBe('US-CA');
	});

	it('leaves out what neither knows', () => {
		expect(placeOf(shipTo({ subdivisionCode: null, city: '  ', postalCode: null }), null)).toEqual({
			state: null,
			city: null,
			postal: null,
			at: null,
			cityAt: null,
		});
		expect(
			placeOf(shipTo({ subdivisionCode: ' ', city: null }), { state: null, city: null, at: null, cityAt: null })
				.state,
		).toBeNull();
	});
});

describe('shipToOf', () => {
	it('reads the delivery address', () => {
		expect(
			shipToOf(order({ addresses: { delivery: address({ countryCode: 'gb', postalCode: '', city: '' }) } }), {}),
		).toEqual({
			country: 'GB',
			postalCode: null,
			city: null,
			subdivisionCode: 'WB',
		});
		expect(
			shipToOf(
				order({
					addresses: { delivery: address({ countryCode: undefined, subdivisionCode: undefined }) },
					shipping: { deliveryCountry: 'np' },
				}),
				{},
			),
		).toMatchObject({ country: 'NP', subdivisionCode: null });
		expect(shipToOf(order({ addresses: { delivery: address({ countryCode: undefined }) } }), {})?.country).toBe(
			'IN',
		);
	});

	it('uses the store an order without a delivery address was sold from', () => {
		const store: InsightShipTo = { country: 'IN', postalCode: '700001', city: 'Kolkata', subdivisionCode: null };
		const seen: Array<string | null> = [];
		const storeAddress = (id: string | null) => {
			seen.push(id);
			return store;
		};
		expect(shipToOf(order({ channel: 'counter', shipsFromLocationId: 'loc1' }), { storeAddress })).toBe(store);
		expect(shipToOf(order({ channel: 'counter' }), { storeAddress })).toBe(store);
		expect(seen).toEqual(['loc1', null]);
		expect(shipToOf(order(), {})).toBeNull();
		expect(shipToOf(order(), { storeAddress: () => null })).toBeNull();
	});
});

describe('buildSalesRows: the place a line counts at', () => {
	it('counts a foreign order abroad, where it ships, though it bills an Indian address for GST', () => {
		const foreign = order({
			currency: 'GBP',
			addresses: {
				billing: address(),
				delivery: address({
					city: 'London',
					state: 'Greater London',
					subdivisionCode: 'LND',
					postalCode: 'SW1A 1AA',
					country: 'GB',
					countryCode: 'GB',
				}),
				invoice: { source: 'billing', address: address() },
			},
		});
		const [row] = buildSalesRows(foreign, ctx());
		expect(row?.dims).toMatchObject({
			country: 'GB',
			market: 'abroad',
			continent: 'Europe',
			state: 'LND',
			city: 'London',
			postalCode: 'SW1A 1AA',
			place: { state: 'London', city: 'London', postal: 'SW1A', at: LONDON.at, cityAt: LONDON.cityAt },
		});
	});

	it('counts an Indian delivery in India even when the billing address is abroad', () => {
		const [row] = buildSalesRows(
			order({
				addresses: {
					billing: address({ country: 'US', countryCode: 'US', city: 'Boston' }),
					delivery: address(),
				},
			}),
			ctx(),
		);
		expect(row?.dims).toMatchObject({
			country: 'IN',
			continent: 'Asia',
			place: { state: 'IN-WB', postal: '700026' },
		});
	});

	it('counts a counter sale at its store', () => {
		const storeAddress = () => ({ country: 'IN', postalCode: '700001', city: 'Kolkata', subdivisionCode: null });
		const [row] = buildSalesRows(order({ channel: 'counter', shipsFromLocationId: 'loc1' }), ctx({ storeAddress }));
		expect(row?.dims).toMatchObject({
			country: 'IN',
			continent: 'Asia',
			state: 'WB',
			city: 'Kolkata',
			postalCode: '700001',
			place: { state: 'IN-WB', city: 'Kolkata', postal: '700001' },
		});
		const [unknown] = buildSalesRows(order({ channel: 'counter' }), ctx({ storeAddress, place: () => null }));
		expect(unknown?.dims).toMatchObject({ state: null, city: 'Kolkata', place: { state: null } });
	});

	it('knows only the country when nothing says where', () => {
		const [row] = buildSalesRows(order({ shipping: { deliveryCountry: 'ae' } }), ctx({ place: undefined }));
		expect(row?.dims).toMatchObject({
			country: 'AE',
			continent: 'Asia',
			state: null,
			city: null,
			postalCode: null,
			place: { state: null, city: null, postal: null, at: null, cityAt: null },
		});
		expect(buildSalesRows(order(), ctx())[0]?.dims.country).toBe('IN');
		const [typed] = buildSalesRows(order({ addresses: { delivery: address() } }), ctx({ place: undefined }));
		expect(typed?.dims.place).toEqual({
			state: 'IN-WB',
			city: 'Kolkata',
			postal: '700026',
			at: null,
			cityAt: null,
		});
	});
});

import type { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	HSN_RATES,
	buildSalesRows,
	customerLanguage,
	customerMapTally,
	customerSignIn,
	deliveredTo,
	INSIGHT_ABROAD_PLACE,
	INSIGHT_DEFAULT_LANGUAGE,
	type InsightCustomerMapFacts,
	type InsightCustomerMapOrder,
	type InsightRowContext,
	mostOrders,
} from '../src';

/** The customer map (Insights, Customers tab): each customer on one tile, by where their orders were delivered. */

let next = 0;
const sale = (over: Partial<InsightCustomerMapOrder> = {}): InsightCustomerMapOrder => ({
	orderId: `o${(next += 1)}`,
	day: '2026-11-10',
	sales: 1000,
	country: 'IN',
	state: 'WB',
	city: 'Kolkata',
	returning: false,
	shop: true,
	locale: 'en',
	gstin: false,
	...over,
});

const buyer = (
	orders: InsightCustomerMapOrder[],
	over: Partial<InsightCustomerMapFacts> = {},
): InsightCustomerMapFacts => ({
	customerId: `c${(next += 1)}`,
	orders,
	account: true,
	providers: [],
	password: false,
	preferredLocale: null,
	...over,
});

describe('mostOrders', () => {
	const at = (state: string) => sale({ state });
	it('takes the value most orders share, a tie going to the latest order’s', () => {
		expect(mostOrders([at('WB'), at('MH'), at('WB')], (order) => order.state)).toBe('WB');
		expect(mostOrders([at('WB'), at('MH'), at('WB'), at('MH')], (order) => order.state)).toBe('MH');
		expect(mostOrders([at('WB'), at('MH'), at('MH'), at('WB')], (order) => order.state)).toBe('WB');
	});

	it('skips orders without a value, and finds none in none', () => {
		expect(mostOrders([at('WB'), sale({ state: null }), sale({ state: null })], (order) => order.state)).toBe('WB');
		expect(mostOrders([], (order) => order.state)).toBeNull();
	});
});

describe('deliveredTo', () => {
	it('is the State in India and the country abroad', () => {
		expect(deliveredTo(sale({ state: 'TR' }))).toBe('IN:TR');
		expect(deliveredTo(sale({ country: 'GB', state: 'ENG' }))).toBe('GB');
		expect(deliveredTo(sale({ state: null }))).toBeNull();
	});
});

describe('customerSignIn', () => {
	const account = { account: true, providers: [] as string[], password: false };
	it('names one way each: Google, then Facebook, then a password, then a code by email', () => {
		expect(customerSignIn({ ...account, providers: ['facebook', 'google'], password: true })).toBe('google');
		expect(customerSignIn({ ...account, providers: ['facebook'], password: true })).toBe('facebook');
		expect(customerSignIn({ ...account, password: true })).toBe('password');
		expect(customerSignIn(account)).toBe('email_code');
	});

	it('is none without a shop account', () => {
		expect(customerSignIn({ account: false, providers: ['google'], password: true })).toBe('none');
	});
});

describe('customerLanguage', () => {
	it('follows most of the shop orders, a tie going to the latest', () => {
		const orders = [
			sale({ day: '2026-11-01', locale: 'en' }),
			sale({ day: '2026-11-03', locale: 'bn' }),
			sale({ day: '2026-11-02', locale: 'bn' }),
		];
		expect(customerLanguage({ orders, preferredLocale: 'en' })).toBe('bn');
		const tie = [sale({ day: '2026-11-05', locale: 'en' }), sale({ day: '2026-11-01', locale: 'bn' })];
		expect(customerLanguage({ orders: tie, preferredLocale: null })).toBe('en');
	});

	it('leaves out orders staff placed, then falls back to the account and to English', () => {
		const staff = sale({ shop: false, locale: 'en' });
		expect(customerLanguage({ orders: [staff, sale({ locale: 'bn' })], preferredLocale: 'en' })).toBe('bn');
		expect(customerLanguage({ orders: [staff], preferredLocale: 'bn' })).toBe('bn');
		expect(customerLanguage({ orders: [sale({ locale: null })], preferredLocale: null })).toBe(
			INSIGHT_DEFAULT_LANGUAGE,
		);
	});
});

describe('customerMapTally', () => {
	it('places a customer by where most of their orders were delivered, and counts every split', () => {
		const tally = customerMapTally([
			buyer(
				[
					sale({ day: '2026-11-01', sales: 2000, city: 'Kolkata', locale: 'bn', gstin: true }),
					sale({ day: '2026-11-04', sales: 4000, city: ' kolkata ', locale: 'bn' }),
					sale({ day: '2026-11-08', sales: 6000, state: 'MH', city: 'Mumbai', locale: 'bn' }),
				],
				{ providers: ['google'] },
			),
			buyer([sale({ city: 'Howrah', returning: true })], { password: true }),
			buyer([sale({ city: 'Siliguri' })], { account: false }),
			buyer([sale({ state: 'TR', city: 'Agartala' })]),
		]);
		expect(tally.states.map((place) => [place.key, place.customers])).toEqual([
			['WB', 3],
			['TR', 1],
		]);
		const [bengal] = tally.states;
		expect(bengal).toEqual({
			key: 'WB',
			customers: 3,
			orders: 5,
			sales: 14_000,
			returning: 2,
			business: 1,
			languages: [
				{ code: 'en', customers: 2 },
				{ code: 'bn', customers: 1 },
			],
			signIns: [
				{ method: 'google', customers: 1 },
				{ method: 'password', customers: 1 },
				{ method: 'none', customers: 1 },
			],
			cities: [
				{ name: 'Howrah', customers: 1 },
				{ name: 'kolkata', customers: 1 },
				{ name: 'Siliguri', customers: 1 },
			],
		});
		expect(tally.abroad).toBeNull();
		expect(tally.countries).toEqual([]);
	});

	it('counts a buyer abroad with an Indian billing address abroad: the delivery address decides', () => {
		const ctx: InsightRowContext = {
			placedAt: new Date('2026-11-20T10:00:00Z'),
			firstOrder: true,
			categoryPath: (id) => [id],
			kindLevel: 1,
			product: () => ({ soldBy: 'piece', categoryIds: ['katan'], terms: {} }),
			variantTerms: () => ({}),
			attributeRoles: { fabric: null, colour: null, occasion: null },
			supplierOf: () => null,
			averageCost: () => null,
			payment: { method: 'gateway', feesINR: 0 },
			invoiced: () => null,
			taxSetup: { registrationAt: () => null, shipping: null },
			hsnOf: () => null,
			gstRates: HSN_RATES.entries,
		};
		const address = (city: string, state: string, code: string | null, country: string) => ({
			name: 'Ananya Roy',
			line1: '1 Road',
			city,
			state,
			subdivisionCode: code,
			postalCode: '00000',
			countryCode: country,
		});
		const order = {
			id: 'o-abroad',
			orderNumber: 'ST-9',
			userId: 'c-abroad',
			currency: 'GBP',
			locale: 'en',
			channel: 'shop',
			coupons: [],
			lines: [
				{
					lineId: 'l1',
					productId: 'p1',
					variationId: null,
					title: { en: 'Red Katan' },
					sku: 'K1',
					quantity: 1,
					unitPriceINR: 9000,
					unitPricePaid: 80,
					lineTotalINR: 9000,
					lineTotalPaid: 80,
					couponINR: 0,
					categoryIds: ['katan'],
					mainCategoryId: 'katan',
					role: 'product',
				},
			],
			buyer: {
				kind: 'business',
				customerId: 'c-abroad',
				businessId: null,
				name: 'Ananya Roy',
				gstin: '19ABCDE1234F1Z5',
			},
			addresses: {
				billing: address('Kolkata', 'West Bengal', 'IN-WB', 'IN'),
				delivery: address('London', 'England', null, 'gb'),
				billingSameAsDelivery: false,
				addressInIndia: address('Kolkata', 'West Bengal', 'IN-WB', 'IN'),
			},
		} as unknown as Order;
		const [row] = buildSalesRows(order, ctx);
		const dims = row?.dims as NonNullable<typeof row>['dims'];
		expect([dims.country, dims.market, dims.city]).toEqual(['GB', 'abroad', 'London']);

		const tally = customerMapTally([
			buyer(
				[
					sale({
						orderId: dims.orderId,
						day: row?.date as string,
						sales: 9000,
						country: dims.country,
						state: dims.state,
						city: dims.city,
						gstin: true,
					}),
				],
				{ customerId: 'c-abroad' },
			),
		]);
		expect(tally.states).toEqual([]);
		expect(tally.abroad).toMatchObject({ key: INSIGHT_ABROAD_PLACE, customers: 1, business: 1 });
		expect(tally.abroad?.cities).toEqual([{ name: 'London', customers: 1 }]);
		expect(tally.countries).toEqual([{ country: 'GB', customers: 1 }]);
	});

	it('gathers every country under Abroad, most customers first, and splits a tie by where most orders went', () => {
		const tally = customerMapTally([
			buyer([sale({ country: 'US', state: 'NY', city: 'New York City' })]),
			buyer([sale({ country: 'GB', state: null, city: 'London' })]),
			buyer([sale({ country: 'US', state: 'CA', city: null })]),
			// Two orders each way: the latest (to Dubai) decides.
			buyer([
				sale({ day: '2026-11-01', state: 'WB' }),
				sale({ day: '2026-11-02', country: 'AE', state: null, city: 'Dubai' }),
				sale({ day: '2026-11-03', state: 'WB' }),
				sale({ day: '2026-11-04', country: 'AE', state: null, city: 'Dubai' }),
			]),
		]);
		expect(tally.states).toEqual([]);
		expect(tally.abroad?.customers).toBe(4);
		expect(tally.abroad?.orders).toBe(7);
		expect(tally.countries).toEqual([
			{ country: 'US', customers: 2 },
			{ country: 'AE', customers: 1 },
			{ country: 'GB', customers: 1 },
		]);
		expect(tally.abroad?.cities.map((city) => city.name)).toEqual(['Dubai', 'London', 'New York City']);
	});

	it('leaves off a customer with no known place, and lists four cities at most by default', () => {
		const cities = ['A', 'B', 'C', 'D', 'E'].map((city) => buyer([sale({ city })]));
		const tally = customerMapTally([buyer([sale({ state: null })]), buyer([]), ...cities]);
		expect(tally.states).toHaveLength(1);
		expect(tally.states[0]?.customers).toBe(5);
		expect(tally.states[0]?.cities.map((city) => city.name)).toEqual(['A', 'B', 'C', 'D']);
		expect(customerMapTally(cities, 2).states[0]?.cities).toHaveLength(2);
	});

	it('orders States and languages with as many customers by their code', () => {
		const tally = customerMapTally([
			buyer([sale({ state: 'TR', locale: 'en' })]),
			buyer([sale({ state: 'AS', locale: 'bn' })]),
			buyer([sale({ state: 'AS', locale: 'en' })]),
			buyer([sale({ state: 'OD', locale: 'en' })]),
		]);
		expect(tally.states.map((place) => place.key)).toEqual(['AS', 'OD', 'TR']);
		expect(tally.states[0]?.languages.map((language) => language.code)).toEqual(['bn', 'en']);
	});

	it('keeps the first spelling of a city across customers', () => {
		const tally = customerMapTally([
			buyer([sale({ city: 'Kolkata' })]),
			buyer([sale({ city: 'KOLKATA' })]),
			buyer([sale({ city: '   ' })]),
		]);
		expect(tally.states[0]?.cities).toEqual([{ name: 'Kolkata', customers: 2 }]);
	});
});

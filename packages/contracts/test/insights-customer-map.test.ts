import { describe, expect, it } from 'vitest';

import {
	INSIGHT_CUSTOMER_MAP_CITIES,
	INSIGHT_SIGN_IN_METHODS,
	InsightCustomerMapPlace,
	InsightCustomerMapResponse,
} from '../src/insights-customer-map';

/** The customer map on the Customers tab of Insights: one tile per State, plus Abroad. */

const place = (over: Record<string, unknown> = {}) => ({
	key: 'WB',
	label: 'West Bengal',
	customers: 3,
	orders: 4,
	sales: 12_400.5,
	returning: 1,
	business: 1,
	languages: [
		{ code: 'bn', customers: 2 },
		{ code: 'en', customers: 1 },
	],
	signIns: [
		{ method: 'google', customers: 2 },
		{ method: 'email_code', customers: 1 },
	],
	cities: [{ name: 'Kolkata', customers: 3 }],
	...over,
});

describe('InsightCustomerMapPlace', () => {
	it('reads a State with its splits and cities', () => {
		expect(InsightCustomerMapPlace.parse(place())).toMatchObject({ key: 'WB', customers: 3 });
		expect(InsightCustomerMapPlace.parse(place({ label: { en: 'West Bengal', bn: 'পশ্চিমবঙ্গ' } })).label).toEqual({
			en: 'West Bengal',
			bn: 'পশ্চিমবঙ্গ',
		});
	});

	it('lists at most four cities and only the known ways of signing in', () => {
		const city = (name: string) => ({ name, customers: 1 });
		expect(INSIGHT_CUSTOMER_MAP_CITIES).toBe(4);
		expect(InsightCustomerMapPlace.safeParse(place({ cities: ['A', 'B', 'C', 'D', 'E'].map(city) })).success).toBe(
			false,
		);
		expect(INSIGHT_SIGN_IN_METHODS).toEqual(['google', 'facebook', 'password', 'email_code', 'none']);
		expect(
			InsightCustomerMapPlace.safeParse(place({ signIns: [{ method: 'phone_otp', customers: 1 }] })).success,
		).toBe(false);
	});

	it('counts whole customers, never fewer than none', () => {
		expect(InsightCustomerMapPlace.safeParse(place({ customers: 1.5 })).success).toBe(false);
		expect(InsightCustomerMapPlace.safeParse(place({ returning: -1 })).success).toBe(false);
	});
});

describe('InsightCustomerMapResponse', () => {
	it('holds the States, the Abroad tile and its countries', () => {
		const answer = InsightCustomerMapResponse.parse({
			range: { from: '2026-11-01', to: '2026-11-30' },
			compareRange: null,
			refreshedAt: null,
			states: [place()],
			abroad: place({ key: 'abroad', label: 'abroad', cities: [{ name: 'London', customers: 1 }] }),
			countries: [{ country: 'GB', customers: 1 }],
		});
		expect(answer.abroad?.key).toBe('abroad');
		expect(answer.countries).toEqual([{ country: 'GB', customers: 1 }]);
		expect(InsightCustomerMapResponse.parse({ ...answer, abroad: null }).abroad).toBeNull();
	});
});

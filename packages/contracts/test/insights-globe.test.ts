import { describe, expect, it } from 'vitest';

import {
	INSIGHT_GLOBE_LEVELS,
	INSIGHT_GLOBE_PATH_PARAMS,
	InsightGlobeOrdersQuery,
	InsightGlobePath,
	InsightGlobeQuery,
	OrderListQuery,
} from '../src';

/** The order globe's queries (Insights) and the place filters Open all hands to Admin › Orders. */
describe('order globe queries', () => {
	it('reads a level, the place above it under `at` names, and the filter bar beside them', () => {
		const query = InsightGlobeQuery.parse({
			level: 'postal',
			atContinent: 'Asia',
			atCountry: 'in',
			atState: 'IN-WB',
			atCity: 'Kolkata',
			state: 'WB',
		});
		expect(query).toMatchObject({
			level: 'postal',
			atCountry: 'IN',
			atState: 'IN-WB',
			atCity: 'Kolkata',
			state: 'WB',
			preset: 'last_30_days',
		});
		expect(INSIGHT_GLOBE_LEVELS).toEqual(['continent', 'country', 'state', 'city', 'postal']);
		expect(Object.values(INSIGHT_GLOBE_PATH_PARAMS)).toEqual([
			'atContinent',
			'atCountry',
			'atState',
			'atCity',
			'atPostal',
		]);
		expect(InsightGlobeQuery.safeParse({ level: 'district' }).success).toBe(false);
		expect(InsightGlobeQuery.safeParse({ level: 'country', atCountry: 'IND' }).success).toBe(false);
		// The filter bar's date rules still hold.
		expect(InsightGlobeQuery.safeParse({ level: 'country', preset: 'custom' }).success).toBe(false);
	});

	it('limits a place’s orders to 100, 40 unless asked', () => {
		expect(InsightGlobeOrdersQuery.parse({ atPostal: '700026' }).limit).toBe(40);
		expect(InsightGlobeOrdersQuery.parse({ limit: '100' }).limit).toBe(100);
		expect(InsightGlobeOrdersQuery.safeParse({ limit: '101' }).success).toBe(false);
		expect(InsightGlobePath.parse({ country: 'gb', postal: 'SW1A' })).toEqual({ country: 'GB', postal: 'SW1A' });
	});

	it('lets Orders be narrowed to the countries, city and postal code an order ships to', () => {
		expect(OrderListQuery.parse({ country: 'ae,in', city: 'Dubai', postalCode: '700026' })).toMatchObject({
			country: 'AE,IN',
			city: 'Dubai',
			postalCode: '700026',
		});
		expect(OrderListQuery.safeParse({ country: 'India' }).success).toBe(false);
	});
});

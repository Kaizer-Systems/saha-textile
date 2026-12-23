import { describe, expect, it } from 'vitest';

import { LocationStockHere, LocationStockHereQuery } from '../src/locations';

/** A location's page (accounts brief K3): the Stock tab's query and answer. */
describe('the stock at a location (K3)', () => {
	it('reads the query from the address bar, a page of 25 by default, and refuses more than 100', () => {
		expect(LocationStockHereQuery.parse({})).toEqual({ search: '', page: 1, pageSize: 25 });
		expect(LocationStockHereQuery.parse({ search: ' banarasi ', page: '2', pageSize: '50' })).toEqual({
			search: 'banarasi',
			page: 2,
			pageSize: 50,
		});
		expect(LocationStockHereQuery.safeParse({ pageSize: '101' }).success).toBe(false);
	});

	it('keeps each item’s cost in whole paise, never below zero', () => {
		const item = {
			variantId: 'v_1',
			sku: 'BAN-3',
			title: 'Banarasi',
			onHand: 4,
			held: 1,
			free: 3,
			valuePaise: 1_248_000,
		};
		expect(LocationStockHere.parse({ items: [item], total: 1 }).items[0]?.valuePaise).toBe(1_248_000);
		expect(LocationStockHere.safeParse({ items: [{ ...item, valuePaise: -1 }], total: 1 }).success).toBe(false);
		expect(LocationStockHere.safeParse({ items: [{ ...item, valuePaise: 1.5 }], total: 1 }).success).toBe(false);
	});
});

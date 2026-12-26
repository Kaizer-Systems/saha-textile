import { EVERY_PLACE } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { OpeningStockBooks } from '../src/purchasing/opening-stock-books';

/**
 * Audit F-05: opening stock at cost against Stock in hand in the books the day before they start. The chart has the
 * Stock-in-hand group with Stock in hand and Stock in transit, and a ledger outside it.
 */
const chart = {
	groups: [
		{ id: 'g_assets', systemKey: 'current_assets', parentId: null },
		{ id: 'g_stock', systemKey: 'stock_in_hand', parentId: 'g_assets' },
	],
	ledgers: [
		{ id: 'l_stock', groupId: 'g_stock' },
		{ id: 'l_transit', groupId: 'g_stock' },
		{ id: 'l_bank', groupId: 'g_assets' },
	],
};

function setup(o: { start?: string | null; balances?: Record<string, number>; loads?: number[] } = {}) {
	const asked: unknown[] = [];
	const books = new OpeningStockBooks(
		{
			getProfile: async () =>
				o.start === undefined ? { booksStartOn: '2025-04-01' } : { booksStartOn: o.start },
		} as never,
		{
			chart: async () => chart,
			balancesAt: async (day: string, places: unknown) => {
				asked.push([day, places]);
				return o.balances ?? {};
			},
		} as never,
		{ list: async () => (o.loads ?? []).map((totalValueINR) => ({ totalValueINR })) } as never,
	);
	return { books, asked };
}

describe('opening stock in the books (audit F-05)', () => {
	it('agrees when Stock in hand the day before the books start equals every load at cost', async () => {
		const { books, asked } = setup({
			loads: [5_18_810, 0.1],
			balances: { l_stock: 5_18_800_00, l_transit: 10_10, l_bank: 6_50_000_00 },
		});
		expect(await books.check()).toEqual({
			booksStartOn: '2025-04-01',
			openingStockINR: 5_18_810.1,
			booksINR: 5_18_810.1,
			differenceINR: 0,
			agrees: true,
		});
		// The opening balances are dated the day before the books start, every location together.
		expect(asked).toEqual([['2025-03-31', EVERY_PLACE]]);
	});

	it('shows the difference when the opening balances were not keyed, or keyed apart', async () => {
		const { books } = setup({ loads: [4_53_676] });
		expect(await books.check()).toMatchObject({ booksINR: 0, differenceINR: 4_53_676, agrees: false });
	});

	it('compares nothing while the books have no start day', async () => {
		const { books, asked } = setup({ start: null, loads: [1_000] });
		expect(await books.check()).toEqual({
			booksStartOn: null,
			openingStockINR: 1_000,
			booksINR: null,
			differenceINR: null,
			agrees: false,
		});
		expect(asked).toEqual([]);
		const none = new OpeningStockBooks(
			{ getProfile: async () => null } as never,
			{} as never,
			{ list: async () => [] } as never,
		);
		expect((await none.check()).booksStartOn).toBeNull();
	});
});

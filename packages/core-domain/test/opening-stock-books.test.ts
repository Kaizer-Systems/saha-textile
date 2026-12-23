import { describe, expect, it } from 'vitest';

import { openingStockInBooks } from '../src/purchasing/stock-rules';

/** Audit F-05: opening stock at cost against every ledger under Stock in hand, the day before the books start. */
describe('opening stock in the books', () => {
	const chart = {
		groups: [
			{ id: 'g_assets', systemKey: 'current_assets' },
			{ id: 'g_stock', systemKey: 'stock_in_hand', parentId: 'g_assets' },
			// A group someone made under Stock in hand still counts; one beside it does not.
			{ id: 'g_godown', systemKey: null, parentId: 'g_stock' },
			{ id: 'g_loans', parentId: 'g_assets' },
		],
		ledgers: [
			{ id: 'l_stock', groupId: 'g_stock' },
			{ id: 'l_godown', groupId: 'g_godown' },
			{ id: 'l_loan', groupId: 'g_loans' },
			{ id: 'l_lost', groupId: 'g_gone' },
		],
	};

	it('adds up every ledger under Stock in hand and agrees only to the paisa', () => {
		const balancesPaise = { l_stock: 50_000_00, l_godown: 1_810_00, l_loan: 99_00 };
		expect(openingStockInBooks({ chart, balancesPaise, openingStockPaise: 51_810_00 })).toEqual({
			booksPaise: 51_810_00,
			differencePaise: 0,
			agrees: true,
		});
		expect(openingStockInBooks({ chart, balancesPaise, openingStockPaise: 51_810_01 })).toEqual({
			booksPaise: 51_810_00,
			differencePaise: 1,
			agrees: false,
		});
	});

	it('reads nothing into the books when the opening balances were never keyed', () => {
		expect(openingStockInBooks({ chart, balancesPaise: {}, openingStockPaise: 4_53_676_00 })).toEqual({
			booksPaise: 0,
			differencePaise: 4_53_676_00,
			agrees: false,
		});
	});

	it('stops on a chart whose groups loop, rather than climbing for ever', () => {
		const looped = {
			groups: [
				{ id: 'g_a', parentId: 'g_b' },
				{ id: 'g_b', parentId: 'g_a' },
			],
			ledgers: [{ id: 'l_a', groupId: 'g_a' }],
		};
		expect(openingStockInBooks({ chart: looped, balancesPaise: { l_a: 5 }, openingStockPaise: 0 }).booksPaise).toBe(
			0,
		);
	});
});

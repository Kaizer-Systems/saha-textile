import { describe, expect, it, vi } from 'vitest';

import { BALANCE_FIGURES, type BalanceFigure, type BalancePage, compareBalances, describeBalances } from '../src/index';

/** Kept figures that all agree, one page each, unless a figure is given pages of its own. */
const balances = (own: Partial<Record<BalanceFigure, (after: string | null) => BalancePage>> = {}) => ({
	page: vi.fn(
		async (figure: BalanceFigure, after: string | null, _limit: number): Promise<BalancePage> =>
			own[figure]?.(after) ?? { checked: 2, differences: [], next: null },
	),
});

describe('the nightly comparison of balances', () => {
	it('looks at every figure, and says so when all of them agree', async () => {
		const store = balances();
		const result = await compareBalances({ balances: store });
		expect(store.page.mock.calls).toEqual(BALANCE_FIGURES.map((figure) => [figure, null, 200]));
		expect(result.named).toEqual([]);
		expect(describeBalances(result)).toBe(
			'Every balance is what its entries add up to. Looked at: stock 2, wallets 2, gift cards 2, coupons 2, ' +
				'orders 2, purchase bills 2, expense bills 2, self-invoices 2, opening bills 2, refunds 2, staff advances 2, ' +
				'launches 2, product values 2',
		);
	});

	it('goes on page by page, tells every difference as it finds it, and names the first twenty', async () => {
		const wrong = (name: string) => ({ name, says: 'keeps ₹5, its entries say ₹4' });
		const pages: Record<string, BalancePage> = {
			first: { checked: 3, differences: [wrong('Wallet of cus_1')], next: 'cus_3' },
			cus_3: { checked: 21, differences: Array.from({ length: 21 }, (_, at) => wrong(`w${at}`)), next: null },
		};
		const store = balances({ wallet: (after) => pages[after ?? 'first'] as BalancePage });
		const found = vi.fn();
		const result = await compareBalances({ balances: store, found, atOnce: 3 });
		expect(store.page.mock.calls.filter(([figure]) => figure === 'wallet')).toEqual([
			['wallet', null, 3],
			['wallet', 'cus_3', 3],
		]);
		expect(found).toHaveBeenCalledTimes(22);
		expect(found).toHaveBeenNthCalledWith(1, 'wallet', wrong('Wallet of cus_1'));
		expect(result.figures[1]).toEqual({ figure: 'wallet', checked: 24, different: 22, stopped: null });
		expect(result.named).toHaveLength(20);
		const said = describeBalances(result);
		expect(said).toMatch(
			/^22 to look at, nothing changed: Wallet of cus_1: keeps ₹5, its entries say ₹4; w0: .*; and 2 more in the worker’s log\. Looked at: /,
		);
		expect(said).toContain('wallets 24');
	});

	it('goes on with the others when a figure can’t be read, and says which one was not compared', async () => {
		const store = balances({
			gift_card: () => {
				throw new Error('connection lost');
			},
			coupon: () => {
				throw 'cut off';
			},
		});
		const result = await compareBalances({ balances: store });
		expect(store.page).toHaveBeenCalledTimes(BALANCE_FIGURES.length);
		expect(describeBalances(result)).toMatch(
			/^Not compared to the end: gift cards \(connection lost\), coupons \(cut off\)\. Every other balance is what/,
		);
	});

	it('leaves the count out when every difference is named', async () => {
		const one = { name: 'Coupon PUJA', says: 'used 3 times, 2 orders used it' };
		const result = await compareBalances({
			balances: balances({ coupon: () => ({ checked: 1, differences: [one], next: null }) }),
		});
		expect(describeBalances(result)).toMatch(
			/^1 to look at, nothing changed: Coupon PUJA: used 3 times, 2 orders used it\. Looked at: /,
		);
	});
});

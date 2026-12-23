import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { Wallet, entryStatus, remarkKey, rupees, signedRupees, walletRows } from './wallet';

import type { ShopWalletView } from '@data-access/services/wallet.service';

const data = signal<ShopWalletView | undefined>(undefined);
vi.mock('@data-access/queries/wallet.queries', () => ({
	injectWalletTransactionsQuery: (filter?: () => unknown) => {
		filter?.();
		return { data };
	},
}));

type Entry = ShopWalletView['entries'][number];
const entry = (over: Partial<Entry>): Entry => ({
	id: 'wal_1',
	customerId: 'cus_1',
	kind: 'refund',
	amountINR: 9400,
	balanceAfterINR: 9400,
	orderId: 'ord_1',
	orderNumber: 'ST-2611-482190',
	document: { type: 'refundVoucher', id: 'rv_1', number: 'RV/26-27/000001' },
	note: 'PayPal charges kept: ₹600',
	key: 'k1',
	at: '2026-11-27T05:00:00.000Z',
	by: null,
	reason: null,
	atRequest: false,
	...over,
});
const view = (over: Partial<ShopWalletView>): ShopWalletView => ({
	customerId: 'cus_1',
	balanceINR: 9080,
	heldINR: 0,
	holds: [],
	entries: [],
	openingINR: 0,
	total: 0,
	page: 1,
	pageSize: 10,
	...over,
});

describe('wallet rows (wallet brief W7, W23)', () => {
	it('writes rupees with Indian grouping and a true minus sign, whatever the shop currency', () => {
		expect(rupees(9080)).toBe('₹9,080');
		expect(rupees(-4680.5)).toBe('₹4,680.50');
		expect(signedRupees(9400)).toBe('+₹9,400');
		expect(signedRupees(-5000)).toBe('−₹5,000');
	});

	it('names each kind of entry, and a refund by its reason, never by the staff note', () => {
		expect(remarkKey(entry({}))).toBe('wallet_remark_refund');
		expect(remarkKey(entry({ reason: 'parcel_lost' }))).toBe('wallet_remark_refund_parcel_lost');
		expect(remarkKey(entry({ reason: null }))).toBe('wallet_remark_refund');
		expect(remarkKey(entry({ kind: 'spent', amountINR: -5000 }))).toBe('wallet_remark_spent');
		expect(remarkKey(entry({ kind: 'taken_back_dispute', amountINR: -4680 }))).toBe(
			'wallet_remark_taken_back_dispute',
		);
	});

	it('reads money in as Added, a spend as Used, and money given back up as Taken back', () => {
		expect(entryStatus(entry({}))).toBe('added');
		expect(entryStatus(entry({ kind: 'spend_returned' }))).toBe('added');
		expect(entryStatus(entry({ kind: 'spent', amountINR: -5000 }))).toBe('used');
		expect(entryStatus(entry({ kind: 'refund_undone', amountINR: -10 }))).toBe('taken_back');
		expect(entryStatus(entry({ kind: 'paid_in_paypal', amountINR: -10 }))).toBe('taken_back');
	});

	it('puts each open hold first on the first page, then the entries, numbered across pages', () => {
		const v = view({
			holds: [{ orderNumber: 'ST-2611-881068', amountINR: 4680, since: '2026-11-30T04:00:00.000Z' }],
			entries: [entry({ reason: 'returned', amountINR: 4680, orderNumber: 'ST-2611-881068', atRequest: true })],
		});
		expect(walletRows(v, 1, 10)).toEqual([
			{
				no: 1,
				at: '2026-11-30T04:00:00.000Z',
				amount: '₹4,680',
				remarkKey: 'wallet_remark_on_hold',
				order: 'ST-2611-881068',
				status: 'on_hold',
				atRequest: false,
			},
			{
				no: 2,
				at: '2026-11-27T05:00:00.000Z',
				amount: '+₹4,680',
				remarkKey: 'wallet_remark_refund_returned',
				order: 'ST-2611-881068',
				status: 'added',
				// Owner, 7 Dec 2026: rupees put in the wallet because the shopper asked say so under the remark.
				atRequest: true,
			},
		]);
		const second = walletRows(v, 2, 10);
		expect(second).toHaveLength(1);
		expect(second[0]).toMatchObject({ no: 11, status: 'added' });
		expect(walletRows(view({ holds: [], entries: [] }), 1, 10)).toEqual([]);
	});
});

describe('Wallet page', () => {
	const render = () => {
		TestBed.resetTestingModule();
		TestBed.overrideComponent(Wallet, { set: { imports: [], template: '' } });
		const page = TestBed.createComponent(Wallet).componentInstance;
		TestBed.tick();
		return page;
	};

	afterEach(() => data.set(undefined));

	it('shows nothing until the wallet loads', () => {
		const page = render();
		expect(page.view()).toBeUndefined();
		expect(page.rows()).toEqual([]);
		expect(page.holdLines()).toEqual([]);
		expect(page.hasAnything()).toBe(false);
		expect(page.balance()).toBe('₹0');
	});

	it('shows the balance and the rows, and moves between pages', () => {
		const page = render();
		data.set(view({ entries: [entry({})], total: 1 }));
		TestBed.tick();
		expect(page.balance()).toBe('₹9,080');
		expect(page.rows()).toHaveLength(1);
		expect(page.hasAnything()).toBe(true);
		expect(page.holdLines()).toEqual([]);
		page.setPaginate(2);
		expect(page.filter()).toEqual({ page: 2, paginate: 10 });
	});

	it('names each dispute that holds money, or the held total when the server names none', () => {
		const page = render();
		data.set(view({ heldINR: 4680, holds: [{ orderNumber: 'ST-2611-881068', amountINR: 4680, since: 'x' }] }));
		TestBed.tick();
		expect(page.holdLines()).toEqual([{ amount: '₹4,680', order: 'ST-2611-881068' }]);
		data.set(view({ heldINR: 4680 }));
		TestBed.tick();
		expect(page.holdLines()).toEqual([{ amount: '₹4,680', order: '' }]);
	});

	it('counts an empty wallet with no entries as nothing to show', () => {
		const page = render();
		data.set(view({ balanceINR: 0 }));
		TestBed.tick();
		expect(page.hasAnything()).toBe(false);
	});
});

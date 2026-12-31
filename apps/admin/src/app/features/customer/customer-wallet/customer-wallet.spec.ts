import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { yearStart } from '@features/purchasing/purchase-entry/differences-page';

import { CustomerWallet } from './customer-wallet';

import type { WalletOwnerRef } from '@core/orders/orders.gateway';
import type { WalletView, WalletViewEntry } from '@saha-textile/contracts';

/** Wallet brief W8/W19: the customer wallet card on the customer's admin page. */

const data = signal<WalletView | undefined>(undefined);
const asked: Array<[() => WalletOwnerRef | null, () => number, () => unknown]> = [];
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectWalletQuery: (owner: () => WalletOwnerRef | null, page: () => number, period: () => unknown) => {
		asked.push([owner, page, period]);
		return { data };
	},
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const entry = (patch: Partial<WalletViewEntry>): WalletViewEntry =>
	({
		id: 'wal_1',
		customerId: 'cus_1',
		kind: 'refund',
		amountINR: 4_680,
		balanceAfterINR: 4_680,
		orderId: 'ord_1',
		orderNumber: 'ST-2611-881068',
		document: { type: 'creditNote', id: 'cn_1', number: 'CN/26-27/000038' },
		note: '',
		key: 'k',
		at: '2026-11-26T05:00:00.000Z',
		by: null,
		reason: null,
		...patch,
	}) as WalletViewEntry;

const wallet = vi.fn();

function setup() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: OrdersGateway, useValue: { wallet } },
		],
	});
	TestBed.overrideComponent(CustomerWallet, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CustomerWallet);
	fixture.componentRef.setInput('owner', { kind: 'customer', id: 'cus_1' });
	fixture.detectChanges();
	return fixture.componentInstance;
}

describe('the customer wallet card (wallet brief W8, W19)', () => {
	it('reads the owner’s wallet a page at a time, and shows nothing before it arrives', () => {
		data.set(undefined);
		const card = setup();
		expect(card.view()).toBeNull();
		const [owner, page] = asked.at(-1) ?? [];
		expect([owner?.(), page?.()]).toEqual([{ kind: 'customer', id: 'cus_1' }, 1]);
		card.page.set(2);
		expect(page?.()).toBe(2);
		data.set({
			customerId: 'cus_1',
			balanceINR: 0,
			heldINR: 0,
			holds: [],
			entries: [],
			openingINR: 0,
			total: 0,
			page: 1,
			pageSize: 20,
		});
		expect(card.view()?.balanceINR).toBe(0);
	});

	it('words each entry: a refund and why, a spend, money given back or taken back, with money in and out', () => {
		const card = setup();
		expect(
			[
				entry({}),
				entry({ reason: 'cancelled' }),
				entry({ reason: 'parcel_lost' }),
				entry({ kind: 'spent', amountINR: -5_000 }),
				entry({ kind: 'taken_back_dispute', amountINR: -4_680 }),
			].map((row) => card.what(row)),
		).toEqual([
			'cwal_refund',
			'cwal_refund_cancelled',
			'cwal_refund_parcel_lost',
			'cwal_kind_spent(ST-2611-881068)',
			'cwal_kind_taken_back_dispute(ST-2611-881068)',
		]);
		expect([card.signed(4_680), card.signed(-5_000), card.inr(9_080)]).toEqual(['+₹4,680', '−₹5,000', '₹9,080']);
		expect(card.day('2026-11-26T05:00:00.000Z')).toBe(shortDate('2026-11-26T05:00:00.000Z'));
	});

	it('says where a person’s or a business account’s money comes from, and sits inside the business page’s own card (W21)', () => {
		const card = setup();
		expect([card.help(), card.embedded()]).toEqual(['cwal_help', false]);
		const fixture = TestBed.createComponent(CustomerWallet);
		fixture.componentRef.setInput('owner', { kind: 'business', id: 'biz_1' });
		fixture.componentRef.setInput('embedded', true);
		expect([fixture.componentInstance.help(), fixture.componentInstance.embedded()]).toEqual([
			'cwal_help_business',
			true,
		]);
	});

	it('makes a business account’s tab a statement for the financial year so far, and exports every entry of it (W21)', async () => {
		const card = setup();
		expect([card.period(), await card.exportSource()]).toEqual([null, null]);
		const fixture = TestBed.createComponent(CustomerWallet);
		fixture.componentRef.setInput('owner', { kind: 'business', id: 'biz_1' });
		fixture.componentRef.setInput('embedded', true);
		fixture.componentRef.setInput('title', 'Bose Boutique');
		const tab = fixture.componentInstance;
		const today = todayInIndia();
		expect(tab.period()).toEqual({ from: yearStart(today), to: today });
		expect(asked.at(-1)?.[2]()).toEqual(tab.period());
		// Two pages of entries; the last of them is on the second.
		const entries = [
			// 01:30 on the 26th in India, still the 25th in UTC.
			entry({
				id: 'wal_102',
				reason: 'cancelled',
				amountINR: 2_350,
				balanceAfterINR: 2_350,
				at: '2026-11-25T20:00:00.000Z',
			}),
			entry({
				id: 'wal_101',
				document: { type: 'payment', id: 'p', number: null },
				kind: 'spent',
				amountINR: -100,
			}),
		];
		wallet.mockImplementation((_owner: unknown, n: number) =>
			of({ openingINR: 0, entries: entries.slice(n - 1, n), total: 2 }),
		);
		expect(await tab.exportSource()).toEqual({
			fileName: `Bose Boutique-wallet_${yearStart(today)}_${today}`,
			title: 'Bose Boutique · cwal_title',
			header: ['ord_col_date', 'what', 'ord_col_order', 'document', 'ord_col_amount', 'balance'],
			rows: [
				['2026-11-26', 'cwal_refund_cancelled', 'ST-2611-881068', 'CN/26-27/000038', 2_350, 2_350],
				['2026-11-26', 'cwal_kind_spent(ST-2611-881068)', 'ST-2611-881068', null, -100, 4_680],
			],
			filters: [{ label: 'cwal_opening_label', value: '₹0' }],
			days: ['2026-11-26', '2026-11-26'],
			asked: { from: yearStart(today), to: today },
			balance: { column: 5, words: 1, newestFirst: true },
			kinds: { 4: 'money', 5: 'money' },
			area: 'accounts',
		});
		expect(wallet.mock.calls).toEqual([1, 2].map((n) => [{ kind: 'business', id: 'biz_1' }, n, tab.period()]));
		fixture.componentRef.setInput('title', '');
		expect((await tab.exportSource())?.fileName).toBe(`wallet-wallet_${yearStart(today)}_${today}`);
		// Too many calls are waited out; another business opened meanwhile doesn't lend this statement its name.
		fixture.componentRef.setInput('title', 'Bose Boutique');
		wallet.mockClear();
		wallet.mockImplementation(
			refusedOnce(
				(_owner: unknown, n: number) => n === 2,
				(_owner: unknown, n: number) => of({ openingINR: 0, entries: entries.slice(n - 1, n), total: 2 }),
				() => {
					fixture.componentRef.setInput('owner', { kind: 'business', id: 'biz_2' });
					fixture.componentRef.setInput('title', 'Nadia Weaves');
				},
			),
		);
		const first = await tab.exportSource();
		expect([first?.title, first?.fileName, first?.rows.length]).toEqual([
			'Bose Boutique · cwal_title',
			`Bose Boutique-wallet_${yearStart(today)}_${today}`,
			2,
		]);
		expect(wallet.mock.calls.map(([owner, n]) => [owner.id, n])).toEqual([
			['biz_1', 1],
			['biz_1', 2],
			['biz_1', 2],
		]);
		// A person's card, embedded or not, reads no period.
		fixture.componentRef.setInput('owner', { kind: 'customer', id: 'cus_1' });
		expect(tab.period()).toBeNull();
	});
});

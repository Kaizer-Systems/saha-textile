import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { dateNotes, defaultRate, lineFromItem, lineProblem, warningText, withDefaultRates } from './entry-lines';
import { EntryList, type EntryTableRow } from './entry-list';

import type { PurchaseItemOption, TaxRuleEntry } from '@saha-textile/contracts';

/** RS-HSN-RATES as the API answers it (owner lock 12 Dec 2026): silk 5%; a garment 5% up to ₹2,500 a piece, 18% above. */
const band = (aboveINR: number | null, upToINR: number | null) => ({
	aboveINR,
	upToINR,
	priceBasis: 'tax_included_unit_price' as const,
});
const HSN_RATES = [
	{ code: '50', ratePercent: 5, from: '2017-07-01', to: null, hsnRate: null },
	{ code: '62', ratePercent: 5, from: '2025-09-22', to: null, hsnRate: band(null, 2_500) },
	{ code: '62', ratePercent: 18, from: '2025-09-22', to: null, hsnRate: band(2_500, null) },
] as unknown as TaxRuleEntry[];

const h = vi.hoisted(() => ({
	page: undefined as unknown,
	query: null as null | (() => unknown),
	saved: [] as string[],
}));
vi.mock('@core/purchasing/purchasing.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing.gateway')>()),
	injectEntriesQuery: (query: () => unknown) => {
		h.query = query;
		return { data: () => h.page };
	},
}));
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	saveBlob: (name: string) => void h.saved.push(name),
}));

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);

const item = (over: Partial<PurchaseItemOption> = {}) =>
	({
		productId: 'p1',
		variantId: 'v1',
		sku: 'ST-1',
		title: 'Red saree',
		optionsLabel: '',
		imageUrl: null,
		soldBy: 'piece',
		hsnCode: '5007',
		sellingPriceINR: 15900,
		lastCostINR: 8600,
		lastEntryNumber: null,
		supplierItemCode: null,
		disabled: false,
		...over,
	}) as PurchaseItemOption;

afterEach(() => {
	h.page = undefined;
	h.saved = [];
});

describe('bill lines: the last cases', () => {
	it('a new item with no HSN and no last cost starts with both blank', () => {
		expect(lineFromItem(item({ hsnCode: null, lastCostINR: null }), null, null)).toMatchObject({
			hsnOnBill: '',
			price: '',
			quantity: '',
		});
	});

	it('names what is wrong with a line: a bad quantity, none, or a price that is not money', () => {
		const line = { ...lineFromItem(item(), 1, 100, 5) };
		expect(lineProblem({ ...line, quantity: '1.5' })).toBe('qty_whole_pieces');
		// Owner lock 12 Dec 2026: no rate in code, so a line without one waits for it.
		expect(lineProblem({ ...line, gstRatePct: null })).toBe('rate_is_required');
		expect(lineProblem({ ...line, quantity: '0' })).toBe('qty_required');
		expect(lineProblem({ ...line, price: 'abc' })).toBe('payment_amount_invalid');
		expect(lineProblem({ ...line, price: 'abc', freeOnBill: true })).toBeNull();
	});

	it('gives a new line its HSN’s rate on the bill’s date at its price, blank while any of them is missing', () => {
		const day = '2026-11-10';
		expect([
			defaultRate(HSN_RATES, '5007', 9_000, false, day),
			defaultRate(HSN_RATES, '620442', 2_000, false, day),
			defaultRate(HSN_RATES, '620442', 3_000, false, day),
			// With GST in the price it is taken out first: 3,000 with 18% in is 2,542 (18%), 2,400 with 5% in 2,286 (5%).
			defaultRate(HSN_RATES, '620442', 3_000, true, day),
			defaultRate(HSN_RATES, '620442', 2_400, true, day),
		]).toEqual([5, 5, 18, 18, 5]);
		expect([
			defaultRate(HSN_RATES, '5007', null, false, day),
			defaultRate(HSN_RATES, '5007', 9_000, false, ''),
			defaultRate(HSN_RATES, null, 9_000, false, day),
			defaultRate(HSN_RATES, '3304', 9_000, false, day),
			defaultRate([], '5007', 9_000, false, day),
			// Before the 22 Sep 2025 entries begin, the list above has no garment rate.
			defaultRate(HSN_RATES, '620442', 2_000, false, '2025-09-21'),
		]).toEqual([null, null, null, null, null, null]);
	});

	it('fills only lines without a rate, a free one at ₹0, and leaves the list as it was when none can be filled', () => {
		const day = '2026-11-10';
		const blank = lineFromItem(item(), 1, 3_000);
		const kept = lineFromItem(item(), 1, 3_000, 12);
		const free = { ...lineFromItem(item({ hsnCode: '620442' }), 1, null), freeOnBill: true };
		const unpriced = { ...lineFromItem(item({ lastCostINR: null }), 1, null) };
		const filled = withDefaultRates([blank, kept, free, unpriced], HSN_RATES, day, false);
		expect(filled.map((line) => line.gstRatePct)).toEqual([5, 12, 5, null]);
		const none = [kept, unpriced];
		expect(withDefaultRates(none, HSN_RATES, day, false)).toBe(none);
	});

	it('refuses dates inside closed books, naming the closing date', () => {
		expect(
			dateNotes({
				billDate: '2026-03-01',
				goodsReceivedOn: '',
				today: '2026-11-24',
				booksClosedUpTo: '2026-03-31',
			}).refusal,
		).toEqual({ key: 'books_closed_up_to', params: { date: '2026-03-31' } });
	});

	it('words each warning, with nothing missing even when values are', () => {
		const money = (value: number) => `₹${value}`;
		expect(warningText({ code: 'price_jump', values: { risePct: 40 } } as never, t, money)).toBe(
			'warn_price_jump:{"pct":40,"price":"₹0","entry":null}',
		);
		expect(
			warningText(
				{ code: 'margin_floor', values: { marginPct: 5, floorPct: 20, sellingPriceINR: 900 } } as never,
				t,
				money,
			),
		).toBe('warn_margin_floor:{"margin":5,"floor":20,"price":"₹900"}');
		expect(warningText({ code: 'margin_floor', values: {} } as never, t, money)).toContain('"price":"₹0"');
		expect(
			warningText({ code: 'hsn_mismatch', values: { hsnOnBill: '5208', productHsn: '5007' } } as never, t, money),
		).toBe('warn_hsn_mismatch:{"bill":"5208","product":"5007"}');
	});
});

describe('Purchases › Purchase entries: the list (p01)', () => {
	function list(options: { permissions?: string[]; receipt?: () => unknown } = {}) {
		const router = { navigate: vi.fn() };
		const notifier = { showError: vi.fn() };
		const gateway = { entryReceiptPdf: vi.fn(options.receipt ?? (() => of(new Blob(['%PDF'])))) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: Router, useValue: router },
				{ provide: PurchasingGateway, useValue: gateway },
				{ provide: NotificationService, useValue: notifier },
				{ provide: TranslocoService, useValue: { translate: t } },
				{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['purchase.create']) } },
			],
		});
		TestBed.overrideComponent(EntryList, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(EntryList);
		fixture.detectChanges();
		return { page: fixture.componentInstance, fixture, router, notifier, gateway };
	}
	const row = (status: string) => ({ id: 'pe_1', status }) as EntryTableRow;

	it('before the list arrives: no tiles, no counts, an empty table', () => {
		const { page } = list();
		expect([page.tiles(), page.counts(), page.tableConfig().data, page.tableConfig().total]).toEqual([
			null,
			{},
			[],
			0,
		]);
	});

	it('draws each entry, filters back to page one, and keeps the table’s own page and search', () => {
		h.page = {
			items: [
				{
					id: 'pe_1',
					status: 'posted',
					number: 'PE/1',
					supplierName: 'Weavers',
					billNumber: 'B/1',
					billDate: '2026-11-20',
					pieces: 6,
					totalINR: 48400,
					paymentStatus: 'unpaid',
				},
			],
			total: 1,
			tiles: { drafts: 1 },
			counts: { all: 1 },
		};
		const { page } = list();
		expect(page.tableConfig().data[0]?.id).toBe('pe_1');
		expect([page.tiles(), page.counts(), page.tableConfig().total]).toEqual([{ drafts: 1 }, { all: 1 }, 1]);
		page.onTableChange({ page: 3, search: 'weav' });
		expect(h.query?.()).toMatchObject({ filter: 'all', page: 3, q: 'weav' });
		page.onTableChange();
		const table = { tableData: { page: 4 } as Record<string, unknown> };
		Object.defineProperty(page, 'table', { value: () => table });
		page.setFilter('unpaid');
		expect(table.tableData['page']).toBe(1);
		expect(h.query?.()).toMatchObject({ filter: 'unpaid', page: 1 });
		Object.defineProperty(page, 'table', { value: () => undefined });
		page.setFilter('draft');
		expect(page.filter()).toBe('draft');
	});

	it('opens drafts in the form for an editor, and every other entry on its page', () => {
		const editor = list();
		editor.page.open(row('draft'));
		editor.page.open(row('checked'));
		editor.page.open(row('posted'));
		expect(editor.router.navigate.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
			['/purchase-entries', 'pe_1', 'edit'],
			['/purchase-entries', 'pe_1', 'edit'],
			['/purchase-entries', 'pe_1'],
		]);
		const reader = list({ permissions: [] });
		reader.page.open(row('draft'));
		expect(reader.router.navigate).toHaveBeenCalledWith(['/purchase-entries', 'pe_1']);
	});

	it('row actions: view, copy as a new draft, and the goods receipt', async () => {
		const { page, router, notifier, gateway } = list();
		page.onAction({ actionToPerform: 'view', data: undefined } as never);
		page.onAction({ actionToPerform: 'view', data: row('posted') } as never);
		page.onAction({ actionToPerform: 'copy', data: row('posted') } as never);
		page.onAction({ actionToPerform: 'other', data: row('posted') } as never);
		expect(router.navigate.mock.calls).toEqual([
			[['/purchase-entries', 'pe_1']],
			[['/purchase-entries', 'create'], { queryParams: { copy: 'pe_1' } }],
		]);
		page.onAction({ actionToPerform: 'receipt', data: row('posted') } as never);
		await vi.waitFor(() => expect(h.saved).toEqual(['goods-receipt-pe_1.pdf']));
		gateway.entryReceiptPdf.mockReturnValueOnce(throwError(() => new Error('down')));
		await page.receipt(row('posted'));
		expect(notifier.showError).toHaveBeenCalledWith('purchasing_action_failed');
	});
});

import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { KeyedLateChip, KeyedLateSeenWrite, VOUCHER_SOURCE_TYPES } from '@saha-textile/contracts';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { KeyedLateGateway } from '@core/accounts/keyed-late.gateway';
import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';
import { Table } from '@shared/ui/table/table';

import { accountsRange } from './accounts-period';
import { KEYED_LATE_CHIPS, KeyedLatePage, lateLink, whatKey } from './keyed-late-page';

import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { KeyedLateRow } from '@saha-textile/contracts';

/** Accounts › Keyed late: what a line says, where it opens, and what Seen does to the list. */

const row = (over: Partial<KeyedLateRow> = {}): KeyedLateRow => ({
	id: 'aud_1',
	kind: 'money',
	what: 'supplierPayment',
	documentId: 'pay_1',
	number: 'PV/26-27/000041',
	voucherId: 'jv_1',
	party: 'Bose & Co',
	amountINR: 18_250.5,
	place: 'Hatibagan store & godown',
	keyedAt: '2026-12-20T10:00:00.000Z',
	happenedOn: '2026-12-01',
	daysLate: 19,
	by: 'Anil Dutta',
	role: 'Store manager',
	booksOn: null,
	reason: null,
	beforeInvoice: null,
	status: 'to_look_at',
	seenBy: null,
	seenAt: null,
	...over,
});
const COUNTS = Object.fromEntries(KEYED_LATE_CHIPS.map((chip, n) => [chip, n]));

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

async function opened(options: { items?: KeyedLateRow[]; permissions?: string[]; seen?: unknown } = {}) {
	const items = options.items ?? [row()];
	const gateway = {
		list: vi.fn((_query: Record<string, unknown>) => of({ items, total: items.length, counts: COUNTS })),
		seen: vi.fn(() => options.seen ?? of({ marked: 1 })),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			KeyedLatePage,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: KeyedLateGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: { list: () => of([{ id: 'loc_1', name: 'Hatibagan store & godown' }]) },
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['accounts.index', 'accounts.post']) },
			},
		],
	});
	// The table, the period picker, the dropdown and the export menu are drawn and tested on their own.
	TestBed.overrideComponent(KeyedLatePage, {
		remove: { imports: [PageWrapper, Table, PeriodPicker, Select2, ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(KeyedLatePage);
	fixture.detectChanges();
	await settle(fixture);
	const page = fixture.componentInstance;
	const table = { dropPicks: vi.fn() };
	(page as unknown as { table: () => unknown }).table = () => table;
	const el = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLElement | null;
	const words = (html: unknown) => {
		const box = document.createElement('div');
		box.innerHTML = String(html);
		return box.textContent?.replace(/\s+/g, ' ').trim();
	};
	return { fixture, page, gateway, notifier, invalidate, navigate, table, el, words };
}
const asked = ({ gateway }: Awaited<ReturnType<typeof opened>>) => gateway.list.mock.lastCall?.[0];

describe('the words', () => {
	it('has the contract’s chips, each with its word, and a name for everything the books post', () => {
		expect(KEYED_LATE_CHIPS).toEqual(KeyedLateChip.options);
		const steps = ['shipped', 'delivered', 'reversal', 'journal', 'receipt', 'payment', 'contra'];
		const keys = [
			...KEYED_LATE_CHIPS.map((chip) => `kl_chip_${chip}`),
			...[...VOUCHER_SOURCE_TYPES, ...steps].map(whatKey),
		];
		for (const words of [en, bn] as Record<string, unknown>[])
			expect(keys.filter((key) => typeof words[key] !== 'string')).toEqual([]);
	});
});

describe('where a line opens', () => {
	it('is the parcel’s order, the document’s own page, or its entry in the books', () => {
		const link = (over: Partial<KeyedLateRow>) => lateLink(row(over));
		expect(link({ kind: 'delivery', what: 'shipped', documentId: 'ord_1', voucherId: null })).toEqual([
			'/order',
			'details',
			'ord_1',
		]);
		expect(link({ what: 'expenseBill', documentId: 'eb_1' })).toEqual(['/expense-bills', 'eb_1']);
		// Its page can't be opened by the entry's id, or there is none: the entry itself.
		expect(link({ what: 'tdsChallan' })).toEqual(['/accounts/vouchers', 'jv_1']);
		expect(link({})).toEqual(['/accounts/vouchers', 'jv_1']);
		expect(link({ what: 'journal', documentId: null })).toEqual(['/accounts/vouchers', 'jv_1']);
		expect(link({ what: 'feeInvoice', voucherId: null })).toEqual(['/accounts/settlements']);
		expect(link({ what: 'purchaseReturn', documentId: 'pr_1', voucherId: null })).toEqual([
			'/purchase-returns',
			'pr_1',
		]);
		expect(link({ what: 'journal', documentId: null, voucherId: null })).toBeNull();
	});
});

describe('the list', () => {
	it('opens on what is still to look at in the last thirty days, and asks again from its first page', async () => {
		const view = await opened();
		const { page, el, fixture } = view;
		expect(asked(view)).toEqual({
			...accountsRange({ period: 'last_30_days' }),
			chip: 'to_look_at',
			page: 1,
			pageSize: 30,
		});
		expect(el('#kl_levels')?.getAttribute('href')).toBe('/setting/date-rules');
		expect(el('#kl_chip_money')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Money 2');
		expect(el('#kl_none')).toBeNull();
		page.onTableChange({ page: 3, paginate: 500, search: ' bose ' });
		await settle(fixture);
		expect(asked(view)).toMatchObject({ page: 3, pageSize: 100, search: 'bose' });
		el('#kl_chip_money')?.click();
		await settle(fixture);
		expect(asked(view)).toMatchObject({ page: 1, chip: 'money', search: 'bose' });
		expect(el('#kl_chip_money')?.getAttribute('aria-pressed')).toBe('true');
		expect(page.placeOptions()).toEqual([
			{ value: '', label: 'Every location' },
			{ value: 'loc_1', label: 'Hatibagan store & godown' },
		]);
		page.setLocation({ value: 'loc_1' });
		page.setPeriod({ period: 'custom', from: '2026-10-01', to: '2026-10-31' });
		page.onTableChange();
		await settle(fixture);
		expect(asked(view)).toEqual({
			from: '2026-10-01',
			to: '2026-10-31',
			chip: 'money',
			location: 'loc_1',
			page: 1,
			pageSize: 30,
		});
	});

	it('says of each entry what was keyed, for which day, how late, by whom, and what became of it', async () => {
		const { page, words } = await opened({
			items: [
				row({ booksOn: '2026-12-05', reason: 'Bill lost <in> the post' }),
				row({
					id: 'aud_2',
					kind: 'delivery',
					what: 'shipped',
					number: 'ST-1/P1',
					party: null,
					amountINR: null,
					place: null,
					by: null,
					role: null,
					status: 'seen',
					seenBy: 'Meera Sharma',
					seenAt: '2026-12-21T05:00:00.000Z',
					beforeInvoice: {
						invoices: [
							{ number: 'INV/7', date: '2026-12-03' },
							{ number: 'INV/8', date: '2026-12-04' },
						],
						taxINR: 47.62,
					},
				}),
				row({ id: 'aud_3', status: 'seen' }),
				row({ id: 'aud_4', what: 'journal', status: 'undone' }),
			],
		});
		const { data, total } = page.tableConfig();
		expect(total).toBe(4);
		const [first, parcel, unnamed, undone] = (data ?? []) as Record<string, unknown>[];
		expect(first).toMatchObject({
			happenedText: '1 Dec 2026',
			daysLate: '19',
			amountText: '₹18,250.50',
			placeText: 'Hatibagan store & godown',
			booksText: '5 Dec 2026',
		});
		expect(words(first?.['whatHtml'])).toContain('PV/26-27/000041Reason: Bill lost <in> the post');
		expect(words(first?.['byHtml'])).toBe('Anil DuttaStore manager');
		expect(words(parcel?.['whatHtml'])).toBe(
			'Parcel left ST-1/P1Left before its invoice: INV/7, 3 Dec 2026; INV/8, 4 Dec 2026, GST ₹47.62Seen by Meera Sharma, 21 Dec 2026',
		);
		expect([
			parcel?.['amountText'],
			parcel?.['placeText'],
			words(parcel?.['byHtml']),
			parcel?.['booksText'],
		]).toEqual(['—', '—', '—', '—']);
		expect(words(unnamed?.['whatHtml'])).toContain('Seen by —, —');
		expect(words(undone?.['whatHtml'])).toBe('Journal PV/26-27/000041Undone');
		expect(page.tableConfig().pickView?.(first as never)).toEqual({
			title: 'PV/26-27/000041',
			detail: `${en.accounts_doc_supplierPayment} · 19 days late`,
		});
	});

	it('says when there is nothing in the period, and when it can’t be read', async () => {
		const none = await opened({ items: [] });
		expect(none.el('#kl_none')?.textContent?.trim()).toBe('Nothing to look at in this period.');
		none.gateway.list.mockReturnValue(throwError(() => new Error('down')) as never);
		none.page.setChip('all');
		await settle(none.fixture);
		expect(none.el('.alert-warning')).not.toBeNull();
		expect(none.page.tableConfig()).toMatchObject({ data: [], total: 0 });
	});

	it('exports every line of what is chosen', async () => {
		const { page, gateway } = await opened({
			items: [
				row({ booksOn: '2026-12-05', reason: 'Lost' }),
				row({
					id: 'aud_2',
					party: null,
					amountINR: null,
					place: null,
					role: null,
					status: 'undone',
					beforeInvoice: { invoices: [{ number: 'INV/7', date: '2026-12-03' }], taxINR: 47.62 },
				}),
			],
		});
		const source = await page.exportSource();
		expect(gateway.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 100 }));
		const { from, to } = accountsRange({ period: 'last_30_days' });
		expect(source).toMatchObject({
			fileName: `keyed-late-${from}-${to}`,
			title: 'Keyed late',
			filters: [{ label: en.al_period, period: { from, to } }],
			area: 'accounts',
			// Each file of a list too long for one ends with a whole day of keying.
			days: ['2026-12-20', '2026-12-20'],
		});
		expect(source.header).toHaveLength(12);
		expect(source.rows?.map((cells) => cells.slice(1))).toEqual([
			[
				'2026-12-01',
				'19',
				en.accounts_doc_supplierPayment,
				'PV/26-27/000041',
				'Bose & Co',
				'18250.5',
				'Hatibagan store & godown',
				'Anil Dutta, Store manager',
				'2026-12-05',
				'To look at',
				'Lost',
			],
			[
				'2026-12-01',
				'19',
				en.accounts_doc_supplierPayment,
				'PV/26-27/000041',
				'',
				'',
				'',
				'Anil Dutta',
				'',
				'Undone',
				'Left before its invoice: INV/7, 3 Dec 2026, GST ₹47.62',
			],
		]);
	});

	it('waits out too many calls, and stays with what was chosen when it began', async () => {
		const { page, gateway } = await opened();
		const { from, to } = page.query();
		const lines = [row(), row({ id: 'aud_2' })];
		gateway.list.mockImplementation(
			refusedOnce(
				(query) => query['pageSize'] === 100 && query['page'] === 2,
				(query) => of({ items: [lines[Number(query['page']) - 1]!], total: 2, counts: COUNTS }),
				() => {
					page.setChip('all');
					page.setPeriod({ period: 'custom', from: '2026-04-01', to: '2026-04-30' });
				},
			),
		);
		gateway.list.mockClear();
		const source = await page.exportSource();
		const reads = gateway.list.mock.calls.map(([query]) => query).filter((query) => query['pageSize'] === 100);
		expect(reads.map((query) => [query['page'], query['from'], query['chip']])).toEqual([
			[1, from, 'to_look_at'],
			[2, from, 'to_look_at'],
			[2, from, 'to_look_at'],
		]);
		expect([page.query().chip, page.query().from]).toEqual(['all', '2026-04-01']);
		expect(source.rows).toHaveLength(2);
		expect([source.fileName, source.filters]).toEqual([
			`keyed-late-${from}-${to}`,
			[{ label: en.al_period, period: { from, to } }],
		]);
	});
});

describe('Seen', () => {
	const press = (view: Awaited<ReturnType<typeof opened>>, actionToPerform: string, data: unknown) =>
		view.page.onAction({ actionToPerform, data } as never);

	it('takes one line, or every line ticked, and reads the list and the menu’s number again', async () => {
		const view = await opened();
		const line = view.page.tableConfig().data?.[0];
		await press(view, 'seen', line);
		expect(view.gateway.seen).toHaveBeenLastCalledWith(['aud_1']);
		expect(view.table.dropPicks).toHaveBeenLastCalledWith(['aud_1']);
		expect(view.invalidate).toHaveBeenCalledWith({ queryKey: ['keyed-late'] });
		await press(view, 'seen_picked', ['aud_1', 'aud_2']);
		expect(view.gateway.seen).toHaveBeenLastCalledWith(['aud_1', 'aud_2']);
		// Before the table is drawn, or with the button pressed twice, nothing breaks and one look is sent.
		(view.page as unknown as { table: () => unknown }).table = () => undefined;
		view.gateway.seen.mockClear();
		await Promise.all([press(view, 'seen', line), press(view, 'seen', line)]);
		expect(view.gateway.seen).toHaveBeenCalledOnce();
	});

	it('is offered to whoever may post in the books, for a line still to look at', async () => {
		const { page } = await opened();
		expect(page.canSee()).toBe(true);
		// The API marks a hundred at once: no more can be ticked.
		const most = page.tableConfig().maxPicks ?? 0;
		const taken = (count: number) => KeyedLateSeenWrite.safeParse({ ids: Array(count).fill('aud_1') }).success;
		expect([taken(most), taken(most + 1)]).toEqual([true, false]);
		expect(page.tableConfig().rowActions?.find(({ label }) => label === 'kl_seen')).toMatchObject({
			permission: 'accounts.post',
			rowStatuses: ['to_look_at'],
		});
		expect((await opened({ permissions: ['accounts.index'] })).page.canSee()).toBe(false);
	});

	it('says why it was refused, and can be pressed again', async () => {
		const view = await opened({ seen: throwError(() => new Error('down')) });
		await press(view, 'seen', view.page.tableConfig().data?.[0]);
		expect(view.notifier.showError).toHaveBeenCalledWith(en.purchasing_action_failed);
		expect([view.page.busy(), view.table.dropPicks.mock.calls]).toEqual([false, []]);
	});

	it('opens a line from its eye or its row, and nothing for one with no page', async () => {
		const view = await opened({ items: [row(), row({ id: 'aud_2', documentId: null, voucherId: null })] });
		const [line, bare] = (view.page.tableConfig().data ?? []) as never[];
		await press(view, 'view', line);
		expect(view.navigate).toHaveBeenLastCalledWith(['/accounts/vouchers', 'jv_1']);
		view.navigate.mockClear();
		view.page.open(bare as never);
		await press(view, 'something_else', line);
		expect(view.navigate).not.toHaveBeenCalled();
	});
});

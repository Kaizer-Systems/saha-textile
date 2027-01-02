import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsListsGateway } from '@core/accounts/accounts-lists.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { AccountsListPage, CSV_HEAD } from './accounts-list-page';

import type { AccountsListQuery, AccountsListRow } from '@saha-textile/contracts';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	downloadCsv: vi.fn(),
}));

/** Accounts lists through the Export menu (brief 25 EX1): every row of the chip, period and search. */

const row = (id: string): AccountsListRow => ({
	id,
	tab: 'receipts',
	number: `RC/26-27/0000${id}`,
	date: '2026-11-23',
	party: 'Meera Sharma',
	against: 'ST-2611-514203',
	detail: 'upi',
	reference: '402112345678',
	amountINR: 9560,
	moneyInINR: 9560,
	moneyOutINR: null,
	stock: null,
	soldBy: null,
	by: 'Staff',
	approvedBy: null,
	status: 'issued',
	extra: {},
});

function setup(list: string, pages: AccountsListRow[][], total: number) {
	const read = [...pages];
	const answer = () => of({ items: read.shift() ?? [], total, counts: {}, totals: {} });
	const gateway = {
		list: vi.fn((_tab: string, _query: Partial<AccountsListQuery>) => answer()),
		dayBook: vi.fn(answer),
	};
	const route = new BehaviorSubject({ list });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			AccountsListPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { data: route } },
			{ provide: AccountsListsGateway, useValue: gateway },
			{
				provide: LedgerGateway,
				useValue: {
					vouchersBeforeBooks: vi.fn(() =>
						of({ items: [], total: 0, page: 1, pageSize: 25, booksStartOn: null }),
					),
				},
			},
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of([])) } },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index']), user: signal(null) } },
		],
	});
	TestBed.overrideComponent(AccountsListPage, { set: { template: '' } });
	return { page: TestBed.createComponent(AccountsListPage).componentInstance, gateway, route };
}

describe('an accounts list for the Export menu (EX1)', () => {
	it('reads every page until the total is reached and hands over the CSV’s columns, the period and the title', async () => {
		const { page, gateway } = setup('receipts', [[row('1'), row('2')], [row('3')]], 3);
		const source = await page.exportSource();
		expect(gateway.list).toHaveBeenCalledTimes(2);
		expect(gateway.list).toHaveBeenLastCalledWith('receipts', expect.objectContaining({ page: 2, pageSize: 100 }));
		const { from, to } = page.query();
		expect(source).toMatchObject({
			fileName: `receipts-all-${from}-${to}`,
			title: 'al_title_receipts',
			header: [...CSV_HEAD],
			filters: [{ label: 'al_period', period: { from, to } }],
			area: 'accounts',
		});
		expect(source.rows).toHaveLength(3);
		expect(source.days).toEqual(['2026-11-23', '2026-11-23', '2026-11-23']);
	});

	it('reads the Day book the same way, and hands over nothing when fewer rows come than its total', async () => {
		const whole = setup('dayBook', [[row('1')], [row('2')]], 2);
		const source = await whole.page.exportSource();
		expect(whole.gateway.dayBook).toHaveBeenCalledTimes(2);
		expect(source.rows).toHaveLength(2);
		expect(source.title).toBe('al_title_dayBook');
		const short = setup('dayBook', [[row('1')], []], 5);
		await expect(short.page.exportSource()).rejects.toThrow('list_changed');
	});

	it.each(['exportSource', 'exportCsv'] as const)(
		'%s waits out too many calls, and stays with the list it began with when another is opened meanwhile',
		async (way) => {
			vi.mocked(downloadCsv).mockClear();
			const { page, gateway, route } = setup('receipts', [], 0);
			const { from, to } = page.query();
			const read = (_tab: string, { page: n = 1 }: Partial<AccountsListQuery>) =>
				of({ items: [row(String(n))], total: 2, counts: {}, totals: {} });
			gateway.list.mockImplementation(
				refusedOnce(
					(_tab, query) => query.pageSize === 100 && query.page === 2,
					read,
					() => {
						route.next({ list: 'payments' });
						page.setPeriod({ period: 'custom', from: '2026-04-01', to: '2026-04-30' });
						page.setChip('cancelled');
					},
				),
			);
			const source = await page[way]();
			const reads = gateway.list.mock.calls.filter(([, query]) => query.pageSize === 100);
			expect(reads.map(([tab, query]) => [tab, query.page, query.from, query.chip])).toEqual([
				['receipts', 1, from, 'all'],
				['receipts', 2, from, 'all'],
				['receipts', 2, from, 'all'],
			]);
			expect([page.kind(), page.query().from]).toEqual(['payments', '2026-04-01']);
			const name = `receipts-all-${from}-${to}`;
			if (source)
				expect(source).toMatchObject({
					fileName: name,
					title: 'al_title_receipts',
					filters: [{ label: 'al_period', period: { from, to } }],
				});
			else expect(vi.mocked(downloadCsv).mock.lastCall?.[0]).toBe(`${name}.csv`);
		},
	);
});

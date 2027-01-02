// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { istDay, todayInIndia } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { REPORT_KEYS, ReportsGateway } from '@core/accounts/reports.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { downloadCsv } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose } from '@shared/ui/select/select.testing';

import { REPORT_LIBRARY, ReportsLibraryPage } from './reports-library';
import { indent, statementFigure } from './statement-page';
import { TrialBalancePage, trialRows } from './trial-balance-page';

vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	downloadCsv: vi.fn(),
}));

/** Reports (accounts brief U1–U4): the library, the statements, the trial balance and profit and loss by location. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount<T>(component: Type<T>, providers: unknown[], route: Record<string, string> = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						report_balance_sheet: 'Balance sheet',
						report_trial_balance: 'Trial balance',
						report_stock_value: 'Stock value',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap(route)) } },
			// The Export menu (brief 25 EX1) posts to the API and names a failure.
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			// The library leaves out what the person may not open: the audit report needs this one.
			{ provide: AuthStore, useValue: { permissions: () => ['accounts.lock'] } },
			...(providers as never[]),
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance };
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const all = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	[...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
const pick = (control: HTMLElement | null, value: string, event = 'change') => {
	(control as HTMLInputElement).value = value;
	(control as HTMLInputElement).dispatchEvent(new Event(event));
};

describe('the reports gateway', () => {
	it('names its query keys and calls each route', () => {
		const query = { asAt: '2026-11-24', locationId: 'l1' };
		const run = { spec: {} as never, from: '2026-11-01', to: '2026-11-30', preview: true };
		expect(REPORT_KEYS.all).toEqual(['reports']);
		expect(REPORT_KEYS.statement('profitLoss', query)).toEqual(['reports', 'statement', 'profitLoss', query]);
		expect(REPORT_KEYS.plByLocation({ from: 'a', to: 'b' })).toEqual([
			'reports',
			'pl-by-location',
			{ from: 'a', to: 'b' },
		]);
		expect([REPORT_KEYS.catalogue, REPORT_KEYS.saved]).toEqual([
			['reports', 'catalogue'],
			['reports', 'saved'],
		]);
		expect(REPORT_KEYS.one('r1')).toEqual(['reports', 'saved', 'r1']);
		expect(REPORT_KEYS.run(run)).toEqual(['reports', 'run', run]);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(ReportsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/reports/`;
		const calls: [() => unknown, string, string][] = [
			[
				() => gateway.statement('profitLoss', query),
				'GET',
				'statements/profitLoss?asAt=2026-11-24&locationId=l1',
			],
			[
				() => gateway.plByLocation({ from: '2026-04-01', to: '2027-03-31' }),
				'GET',
				'pl-by-location?from=2026-04-01&to=2027-03-31',
			],
			[
				() => gateway.statementFile('balanceSheet', 'pdf', { asAt: '2026-03-31', notes: 'no' }),
				'GET',
				'statements/balanceSheet/pdf?asAt=2026-03-31&notes=no',
			],
			[
				() => gateway.plByLocationFile('xlsx', { from: '2025-04-01', to: '2026-03-31', notes: 'yes' }),
				'GET',
				'pl-by-location/xlsx?from=2025-04-01&to=2026-03-31&notes=yes',
			],
			[() => gateway.catalogue(), 'GET', 'catalogue'],
			[() => gateway.run(run), 'POST', 'run'],
			[() => gateway.saved(), 'GET', 'saved'],
			[() => gateway.one('r/1'), 'GET', 'saved/r%2F1'],
			[() => gateway.create({} as never), 'POST', 'saved'],
			[() => gateway.update('r/1', {} as never), 'PUT', 'saved/r%2F1'],
			[() => gateway.remove('r/1'), 'DELETE', 'saved/r%2F1'],
		];
		for (const [call, method, path] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			const req = http.expectOne((r) => r.method === method && r.urlWithParams === api + path);
			// The statements' files come back as blobs.
			req.flush(req.request.responseType === 'blob' ? new Blob(['x']) : {});
		}
		http.verify();
	});
});

const SAVED = [
	{ id: 's1', name: 'Monthly sales by city', folder: 'Sales' },
	{ id: 's2', name: 'GST balance check', folder: 'Saved by you' },
	{ id: 's3', name: 'Weekly sales', folder: 'Sales' },
];

describe('the ageing and audit routes', () => {
	it('names their keys and calls them', () => {
		const query = { from: '2026-11-01', to: '2026-11-30', chip: 'edits', page: 2, q: 'INV' } as const;
		expect(REPORT_KEYS.ageing('suppliers')).toEqual(['reports', 'ageing', 'suppliers']);
		expect(REPORT_KEYS.audit(query)).toEqual(['reports', 'audit', query]);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(ReportsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/reports/`;
		gateway.ageing('customers').subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}ageing/customers`).flush({});
		// Order to Invoice brief, picture 20.
		expect(REPORT_KEYS.customerMoney).toEqual(['reports', 'customer-money']);
		gateway.customerMoney().subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === `${api}customer-money`).flush({});
		gateway.audit(query).subscribe();
		http.expectOne(
			(req) =>
				req.method === 'GET' &&
				req.urlWithParams === `${api}audit?from=2026-11-01&to=2026-11-30&chip=edits&page=2&q=INV`,
		).flush({});
		http.verify();
	});
});

describe('the cash flow and ratios routes', () => {
	it('names their keys and calls them for the period', () => {
		const period = { from: '2026-04-01', to: '2027-03-31' };
		expect(REPORT_KEYS.cashFlow(period)).toEqual(['reports', 'cash-flow', period]);
		expect(REPORT_KEYS.ratios(period)).toEqual(['reports', 'ratios', period]);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(ReportsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/reports/`;
		const url = (path: string) => `${api}${path}?from=2026-04-01&to=2027-03-31`;
		gateway.cashFlow(period).subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === url('cash-flow')).flush({});
		gateway.ratios(period).subscribe();
		http.expectOne((req) => req.method === 'GET' && req.urlWithParams === url('ratios')).flush({});
		http.verify();
	});
});

describe('the reports library (U1)', () => {
	it('shows every group in order with the saved reports by folder, each linking where it opens', async () => {
		const { fixture, page } = mount(ReportsLibraryPage, [
			{ provide: ReportsGateway, useValue: { saved: vi.fn(() => of(SAVED)) } },
		]);
		await settle(fixture);
		expect(REPORT_LIBRARY.map((g) => g.group)).toEqual([
			'financial',
			'books',
			'receivables',
			'gst',
			'stock',
			'sales',
			'assets',
			'cash',
		]);
		expect(page.groups()).toHaveLength(8);
		expect(page.folders()).toEqual([
			{
				folder: 'Sales',
				items: [
					{ id: 's1', name: 'Monthly sales by city' },
					{ id: 's3', name: 'Weekly sales' },
				],
			},
			{ folder: 'Saved by you', items: [{ id: 's2', name: 'GST balance check' }] },
		]);
		const href = (text: string) =>
			all(fixture, 'a')
				.find((a) => a.textContent?.trim() === text)
				?.getAttribute('href') ?? null;
		expect(href('Balance sheet')).toBe('/accounts/reports/statement/balanceSheet');
		expect(href('report_supplier_outstanding')).toBe('/stock/reports?tab=unpaid');
		expect(href('report_small_supplier_dues')).toBe('/accounts/reports/small-supplier-dues');
		expect(href('report_sales_builder')).toBe('/accounts/reports/new?data=invoices');
		expect(href('Weekly sales')).toBe('/accounts/reports/saved/s3');
		expect(href('report_customer_ageing')).toBe('/accounts/reports/ageing/customers');
		expect(href('report_supplier_ageing')).toBe('/accounts/reports/ageing/suppliers');
		expect(href('report_audit_report')).toBe('/accounts/reports/audit');
		expect(href('report_cash_flow')).toBe('/accounts/reports/cash-flow');
		expect(href('report_ratios')).toBe('/accounts/reports/ratios');
		expect(href('report_asset_register')).toBe('/accounts/assets');
		expect(href('report_depreciation')).toBe('/accounts/assets/depreciation');
		expect(REPORT_LIBRARY[0]?.items.map((i) => i.key)).toEqual([
			'balance_sheet',
			'profit_loss',
			'pl_by_location',
			'trial_balance',
			'cash_flow',
			'ratios',
		]);
		expect(REPORT_LIBRARY.find((g) => g.group === 'receivables')?.items.map((i) => i.key)).toEqual([
			'customer_ageing',
			'customer_money',
			'supplier_ageing',
			'business_statements',
			'supplier_outstanding',
			'small_supplier_dues',
		]);
		expect(el(fixture, '#reports_new')?.getAttribute('href')).toBe('/accounts/reports/new');
	});

	it('narrows every group and folder to what was typed, dropping the empty ones', async () => {
		const { fixture, page } = mount(ReportsLibraryPage, [
			{ provide: ReportsGateway, useValue: { saved: vi.fn(() => of(SAVED)) } },
		]);
		await settle(fixture);
		pick(el(fixture, '#reports_find'), '  BALANCE ', 'input');
		await settle(fixture);
		expect(page.groups()).toEqual([
			{
				group: 'financial',
				items: [REPORT_LIBRARY[0]?.items[0], REPORT_LIBRARY[0]?.items[3]],
			},
		]);
		expect(page.folders()).toEqual([{ folder: 'Saved by you', items: [{ id: 's2', name: 'GST balance check' }] }]);
		expect(all(fixture, 'h6').map((h) => h.textContent?.trim())).toEqual([
			'report_group_financial',
			'Saved by you',
		]);
		page.find.set('stock value');
		expect(page.groups().map((g) => g.group)).toEqual(['stock']);
		page.find.set('nothing like this');
		expect([page.groups(), page.folders()]).toEqual([[], []]);
	});

	it('shows only the built-in reports while the saved ones are not read', () => {
		const { page } = mount(ReportsLibraryPage, [
			{ provide: ReportsGateway, useValue: { saved: vi.fn(() => of()) } },
		]);
		expect(page.folders()).toEqual([]);
	});
});

describe('a statement’s figures', () => {
	it('shows a credit-side figure with its sign, and a dash for none', () => {
		expect(statementFigure(null)).toBe('—');
		expect(statementFigure(150_000)).toBe('₹1,500.00');
		expect(statementFigure(-150_000)).toBe('−₹1,500.00');
		expect(statementFigure(0)).toBe('₹0.00');
	});

	it('indents a row by its depth, as Chart of accounts does, up to four steps', () => {
		expect([0, 1, 2, 3, 4, 9].map(indent)).toEqual(['ps-2', 'ps-4', 'ps-5', 'ps-5 ms-3', 'ps-5 ms-5', 'ps-5 ms-5']);
		expect(indent(-1)).toBe('ps-2');
	});
});

const at = '2026-01-01T00:00:00.000Z';
const group = (id: string, name: string, parentId: string | null, order = 0) => ({
	id,
	name,
	parentId,
	order,
	nature: 'asset',
	createdAt: at,
	updatedAt: at,
});
const ledger = (id: string, name: string, groupId: string) => ({
	id,
	name,
	groupId,
	nature: 'asset',
	createdAt: at,
	updatedAt: at,
});
const CHART = {
	groups: [
		group('assets', 'Assets', null, 0),
		group('current', 'Current assets', 'assets'),
		group('liabilities', 'Liabilities', null, 1),
		group('income', 'Income', null, 2),
		group('expenses', 'Expenses', null, 3),
		group('direct', 'Direct expenses', 'expenses'),
		group('suspense', 'Suspense', null, 4),
	],
	ledgers: [
		ledger('cash', 'Cash', 'current'),
		ledger('bank', 'Bank', 'current'),
		ledger('capital', 'Capital', 'liabilities'),
		ledger('sales', 'Sales', 'income'),
		ledger('wages', 'Wages', 'direct'),
		ledger('in', 'Suspense in', 'suspense'),
		ledger('out', 'Suspense out', 'suspense'),
	],
};
const BALANCES = { cash: 500_000, capital: -520_000, wages: 20_000, in: 7_000, out: -7_000 };

describe('the trial balance’s rows (U4)', () => {
	it('shows each top group with a balance at group level, debit when positive and credit when negative', () => {
		expect(trialRows(CHART as never, BALANCES, 'group')).toEqual([
			{ name: 'Assets', depth: 0, debitPaise: 500_000, creditPaise: 0 },
			{ name: 'Liabilities', depth: 0, debitPaise: 0, creditPaise: 520_000 },
			{ name: 'Expenses', depth: 0, debitPaise: 20_000, creditPaise: 0 },
		]);
	});

	it('shows every ledger with a balance under its groups at ledger level, leaving out groups with none', () => {
		expect(trialRows(CHART as never, BALANCES, 'ledger')).toEqual([
			{ name: 'Assets', depth: 0, debitPaise: 0, creditPaise: 0 },
			{ name: 'Current assets', depth: 1, debitPaise: 0, creditPaise: 0 },
			{ name: 'Cash', depth: 2, debitPaise: 500_000, creditPaise: 0 },
			{ name: 'Liabilities', depth: 0, debitPaise: 0, creditPaise: 0 },
			{ name: 'Capital', depth: 1, debitPaise: 0, creditPaise: 520_000 },
			{ name: 'Expenses', depth: 0, debitPaise: 0, creditPaise: 0 },
			{ name: 'Direct expenses', depth: 1, debitPaise: 0, creditPaise: 0 },
			{ name: 'Wages', depth: 2, debitPaise: 20_000, creditPaise: 0 },
			{ name: 'Suspense', depth: 0, debitPaise: 0, creditPaise: 0 },
			{ name: 'Suspense in', depth: 1, debitPaise: 7_000, creditPaise: 0 },
			{ name: 'Suspense out', depth: 1, debitPaise: 0, creditPaise: 7_000 },
		]);
	});
});

describe('the trial balance page (U4)', () => {
	// V-18: the page reads the trial balance's own figures, not the raw balances.
	function open(balances = vi.fn((on: string) => of({ on, balances: on ? BALANCES : {}, beforeClosing: false }))) {
		const harness = mount(TrialBalancePage, [
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of(CHART)), trialBalance: balances } },
		]);
		return { ...harness, balances };
	}

	it('totals the group level as at today, switches to ledger level, and saves the rows as a spreadsheet', async () => {
		const { fixture, page, balances } = open();
		expect(page.rows()).toEqual([]);
		await settle(fixture);
		expect(balances).toHaveBeenCalledWith(todayInIndia());
		expect(page.totals()).toEqual({ debit: 520_000, credit: 520_000 });
		expect([page.money(0), page.money(520_000)]).toEqual(['', '₹5,200.00']);
		const rows = all(fixture, 'tbody tr');
		expect(rows).toHaveLength(4);
		expect(rows[3]?.textContent).toContain('total');
		expect(rows[3]?.textContent).toContain('₹5,200.00');
		choose(el(fixture, '#tb_level'), 'ledger');
		await settle(fixture);
		expect(page.level()).toBe('ledger');
		expect(all(fixture, 'tbody tr')).toHaveLength(12);
		expect(all(fixture, 'tbody td')[0]?.classList.contains('ps-2')).toBe(true);
		expect(el(fixture, '#tb_export')).not.toBeNull();
		const source = page.exportSource();
		expect([source.fileName, source.header, source.area, source.whole]).toEqual([
			`trial-balance-${todayInIndia()}`,
			['', 'accounts_debit', 'accounts_credit'],
			'accounts',
			true,
		]);
		page.download();
		const [name, header, csv] = vi.mocked(downloadCsv).mock.lastCall as [string, string[], unknown[][]];
		expect([name, header]).toEqual([
			`trial-balance_${todayInIndia()}.csv`,
			['', 'accounts_debit', 'accounts_credit'],
		]);
		expect(source.rows.slice(0, 3)).toEqual(csv.slice(0, 3));
		expect(csv.slice(0, 3)).toEqual([
			['Assets', null, null],
			['  Current assets', null, null],
			['    Cash', 5_000, null],
		]);
		expect(csv[4]).toEqual(['  Capital', null, 5_200]);
		expect(page.day(todayInIndia())).toBeTruthy();
	});

	it('reads no balances for a day not filled in', async () => {
		const { fixture, page, balances } = open();
		await settle(fixture);
		const calls = balances.mock.calls.length;
		page.asAt.set('');
		await settle(fixture);
		expect(page.asAt()).toBe('');
		expect(balances).toHaveBeenCalledTimes(calls);
	});
});

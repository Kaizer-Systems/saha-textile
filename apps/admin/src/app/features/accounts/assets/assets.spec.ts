// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { AssetCancellation } from '@saha-textile/contracts';
import { dayAfter, dayBefore, istDay, monthPlus } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { refused, speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, isList, optionsOf } from '@shared/ui/select/select.testing';

import { AssetFormPage, assetCostLedgers, monthlySlm, payingLedgers } from './asset-form';
import { AssetsRegisterPage, bookValue } from './assets-register';
import { DepreciationPage } from './depreciation-page';
import { firstMonthOn } from './first-month-policy';

import type { ReasonAsk } from '@features/purchasing/shared/reason-popup';

/** Fixed assets (accounts brief R1–R4): the register, adding and changing an asset, and the month's depreciation. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const refusal = (code: string) => ({ error: { message: code } });
const ALL = ['accounts.index', 'accounts.edit', 'accounts.post'];

const at = '2026-04-10T00:00:00.000Z';
const asset = (over: Record<string, unknown> = {}) => ({
	id: 'as1',
	tag: 'FA-0001',
	name: 'Billing counter',
	categoryKey: 'furniture',
	locationId: 'l2',
	costINR: 50_000,
	putToUseOn: '2026-04-10',
	method: 'slm',
	lifeMonths: 120,
	residualINR: 2_500,
	run: 'monthly',
	taxRatePct: 10,
	inputGst: 'claimed',
	reference: 'Bill 77',
	status: 'active',
	disposedOn: null,
	disposalINR: null,
	accumulatedPaise: 300_000,
	depreciatedThrough: '2026-10',
	charges: [],
	disposal: null,
	disposalRuns: 0,
	cancellation: null,
	assetLedgerId: 'led_fa',
	acquisitionVoucherId: null,
	createdBy: 'u1',
	createdAt: at,
	updatedAt: at,
	version: 4,
	...over,
});
const CATEGORIES = {
	categories: [
		{ key: 'furniture', lifeYears: 10, taxRatePct: 10 },
		{ key: 'computers', lifeYears: 3, taxRatePct: 40 },
	],
	residualPercent: 5,
};
const LOCATIONS = [
	{ id: 'l0', name: 'Old shop', active: false },
	{ id: 'l1', name: 'Barasat', active: true },
	{ id: 'l2', name: 'Head office', active: true },
];
const group = (id: string, systemKey: string | null, parentId: string | null = null) => ({
	id,
	systemKey,
	parentId,
	name: id,
	nature: 'asset',
	order: 0,
	createdAt: at,
	updatedAt: at,
});
const ledger = (id: string, groupId: string, active = true) => ({
	id,
	name: `Ledger ${id}`,
	groupId,
	active,
	handPosting: true,
	roles: [],
	systemKey: null,
	nature: 'asset',
	createdAt: at,
	updatedAt: at,
});
const CHART = {
	groups: [
		group('g_cash', 'cash_in_hand'),
		group('g_bank', 'bank_accounts'),
		group('g_branch', null, 'g_bank'),
		group('g_od', 'bank_od'),
		group('g_cred', 'sundry_creditors'),
		group('g_exp', 'indirect_expenses'),
		group('g_fixed', 'fixed_assets'),
		group('g_office', null, 'g_fixed'),
		group('g_loose', null),
	],
	ledgers: [
		ledger('cash', 'g_cash'),
		ledger('hdfc', 'g_branch'),
		ledger('od', 'g_od'),
		ledger('nadia', 'g_cred'),
		ledger('old_cash', 'g_cash', false),
		ledger('rent', 'g_exp'),
		ledger('orphan', 'g_missing'),
		ledger('loose', 'g_loose'),
		ledger('led_fa', 'g_fixed'),
		ledger('led_pc', 'g_office'),
		{ ...ledger('led_dep', 'g_fixed'), roles: ['accumulated_depreciation'] },
	],
};
const COMPANY = { booksStartOn: '2026-04-01', updatedAt: at };
const TIE = { on: '2026-11-20', ledgers: [], accumulated: null };

function mount<T>(
	component: Type<T>,
	assets: Record<string, unknown>,
	options: {
		id?: string | null;
		month?: string;
		permissions?: string[];
		categories?: unknown;
		locations?: unknown[];
		company?: unknown;
		older?: number;
	} = {},
) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
	const invalidate = vi.spyOn(queries, 'invalidateQueries');
	const calls = {
		list: vi.fn(() => of([asset()])),
		categories: vi.fn(() => of(options.categories ?? CATEGORIES)),
		one: vi.fn(() => of(asset())),
		create: vi.fn(() => of(asset())),
		update: vi.fn(() => of(asset())),
		dispose: vi.fn(() => of(asset({ status: 'disposed' }))),
		disposalFigures: vi.fn(() =>
			of({
				depreciationPaise: 28_000,
				accumulatedPaise: 328_000,
				bookValuePaise: 4_672_000,
				pricePaise: 0,
				cgstPaise: 0,
				sgstPaise: 0,
				igstPaise: 0,
				roundOffPaise: 0,
				receivedPaise: 0,
				extraGstPaise: 0,
				resultPaise: -4_672_000,
			}),
		),
		methodCheck: vi.fn(() => of({ rows: [] })),
		ledgerTie: vi.fn(() => of(TIE)),
		preview: vi.fn(() =>
			of({ month: '2026-11', rows: [], totalPaise: 0, voucherId: null, needResidual: [], needEarlier: [] }),
		),
		post: vi.fn(() => of({})),
		undoMonth: vi.fn(() => of({})),
		undoPurchase: vi.fn(() => of(asset({ status: 'cancelled' }))),
		...assets,
	};
	const saveAssetFirstMonth = vi.fn(() => of([]));
	// The reason pop-up, answered at once: what it asked is kept, and its answer runs as the pop-up runs it.
	const asked: ReasonAsk[] = [];
	const said: string[] = [];
	const open = () => {
		let answer: Promise<unknown> = Promise.resolve(null);
		return {
			componentInstance: {
				start: (ask: ReasonAsk) => {
					asked.push(ask);
					answer = Promise.resolve(ask.act('Entered twice')).catch((error) => {
						said.push((error as { error: { message: string } }).error.message);
						throw error;
					});
				},
			},
			get result() {
				return answer;
			},
		};
	};
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						assets_problem_depreciation_posted: 'Posted already',
						assets_problem_asset_location_unknown: 'No such location',
						assets_problem_asset_earlier_depreciation_needed: 'Needs {{tag}}',
						undo_problem_depreciation_undo_latest_first: 'Latest first',
						undo_problem_asset_purchase_sold: 'Sold since',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: AssetsGateway, useValue: calls },
			{
				provide: LedgerGateway,
				useValue: {
					chart: vi.fn(() => of(CHART)),
					vouchersBeforeBooks: vi.fn(() =>
						of({
							items: [],
							total: options.older ?? 0,
							page: 1,
							pageSize: 25,
							booksStartOn: COMPANY.booksStartOn,
						}),
					),
				},
			},
			{
				provide: CompanyGateway,
				useValue: { profile: vi.fn(() => of(options.company ?? COMPANY)), saveAssetFirstMonth },
			},
			{ provide: NgbModal, useValue: { open } },
			{ provide: ExpenseBillsGateway, useValue: { gstRates: vi.fn(() => of({ rates: [0, 5, 18] })) } },
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of(options.locations ?? LOCATIONS)) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ALL) } },
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(options.id ? { id: options.id } : {})),
					snapshot: { paramMap: convertToParamMap(options.month ? { month: options.month } : {}) },
				},
			},
		],
	});
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return {
		fixture,
		page: fixture.componentInstance,
		notifier,
		invalidate,
		navigate,
		calls,
		asked,
		said,
		saveAssetFirstMonth,
	};
}

const el = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as HTMLElement | null;
const all = (fixture: { nativeElement: HTMLElement }, selector: string) =>
	[...fixture.nativeElement.querySelectorAll(selector)] as HTMLElement[];
const enter = (control: HTMLElement | null, value: string) => {
	const box = control as HTMLInputElement;
	if (isList(box)) return choose(box, value);
	box.value = value;
	box.dispatchEvent(new Event('input'));
};

/** Whatever language a case spoke, the next one reads dates in English. */
afterEach(() => setDateLanguage('en'));

describe('the assets gateway', () => {
	it('names its keys and calls each route', () => {
		expect([ASSET_KEYS.all, ASSET_KEYS.list, ASSET_KEYS.categories]).toEqual([
			['assets'],
			['assets', 'list'],
			['assets', 'categories'],
		]);
		expect(ASSET_KEYS.one('as1')).toEqual(['assets', 'one', 'as1']);
		expect(ASSET_KEYS.run('2026-11')).toEqual(['assets', 'depreciation', '2026-11']);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(AssetsGateway);
		const http = TestBed.inject(HttpTestingController);
		const api = `${runtimeConfig.apiUrl}/admin/accounts/assets`;
		const calls: [() => unknown, string, string][] = [
			[() => gateway.list(), 'GET', ''],
			[() => gateway.categories(), 'GET', '/categories'],
			[() => gateway.one('a/1'), 'GET', '/a%2F1'],
			[() => gateway.create({} as never), 'POST', ''],
			[() => gateway.update('a/1', {} as never), 'PUT', '/a%2F1'],
			[() => gateway.dispose('a/1', {} as never), 'POST', '/a%2F1/dispose'],
			[() => gateway.preview('2026-11'), 'GET', '/depreciation/2026-11'],
			[() => gateway.post('2026-11'), 'POST', '/depreciation/2026-11'],
			[() => gateway.undoMonth('2026-11', {} as never), 'POST', '/depreciation/2026-11/undo'],
			[() => gateway.undoPurchase('a/1', {} as never), 'POST', '/a%2F1/purchase/undo'],
			[() => gateway.ledgerTie('2026-03-31'), 'GET', '/ledger-tie?on=2026-03-31'],
		];
		for (const [call, method, path] of calls) {
			(call() as { subscribe: () => void }).subscribe();
			http.expectOne((req) => req.method === method && req.urlWithParams === api + path).flush({});
		}
		http.verify();
	});
});

describe('the fixed assets register (R1)', () => {
	it('shows the active assets with their book value, counts each chip, and switches to the disposed ones', async () => {
		const disposed = asset({ id: 'as2', tag: 'FA-0002', name: 'Old scale', status: 'disposed' });
		const { fixture, page } = mount(AssetsRegisterPage, {
			list: vi.fn(() => of([asset(), asset({ id: 'as3', tag: 'FA-0003', name: 'Laptop' }), disposed])),
		});
		expect(page.rows()).toEqual([]);
		await settle(fixture);
		expect(bookValue(asset() as never)).toBe(4_700_000);
		expect(bookValue({ costINR: 1_234.56, accumulatedPaise: 23_456 })).toBe(100_000);
		expect(page.chips()).toEqual([
			{ key: 'active', count: 2 },
			{ key: 'disposed', count: 1 },
		]);
		const chips = all(fixture, 'button').filter((b) => b.textContent?.includes('assets_chip_'));
		expect(chips.map((c) => c.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'assets_chip_active 2',
			'assets_chip_disposed 1',
		]);
		const rows = [...(el(fixture, 'table')?.querySelectorAll('tbody tr') ?? [])] as HTMLElement[];
		expect(rows).toHaveLength(2);
		expect(rows[0]?.textContent).toContain('₹47,000.00');
		expect(rows[0]?.querySelector('a[title="view"]')?.getAttribute('href')).toBe('/accounts/assets/as1');
		chips[1]?.click();
		await settle(fixture);
		expect(page.rows().map((a) => a.id)).toEqual(['as2']);
		expect(page.day('2026-04-10')).toBeTruthy();
		expect(el(fixture, '#assets_depreciation')?.getAttribute('href')).toBe('/accounts/assets/depreciation');
		expect(el(fixture, '#assets_add')?.getAttribute('href')).toBe('/accounts/assets/new');
	});

	it('says when there are no assets', async () => {
		const { fixture } = mount(AssetsRegisterPage, { list: vi.fn(() => of([])) });
		await settle(fixture);
		expect(fixture.nativeElement.textContent).toContain('assets_none');
	});

	it('sets the register beside the books ledger by ledger, on today and on the books’ eve', async () => {
		const row = (ledgerId: string, booksPaise: number) => ({
			ledgerId,
			name: `Ledger ${ledgerId}`,
			assets: 1,
			registerPaise: 5_000_000,
			booksPaise,
			differencePaise: booksPaise - 5_000_000,
		});
		const ledgerTie = vi.fn(() =>
			of({
				on: '2026-11-20',
				ledgers: [row('led_fa', 5_000_000), row('led_pc', 0)],
				accumulated: { ledgerId: 'led_dep', registerPaise: 0, booksPaise: 0, differencePaise: 0 },
			}),
		);
		const { fixture } = mount(AssetsRegisterPage, { ledgerTie }, { older: 3 });
		await settle(fixture);
		const rows = [...(all(fixture, 'table')[1]?.querySelectorAll('tbody tr') ?? [])] as HTMLElement[];
		expect(rows).toHaveLength(3);
		expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/accounts/ledgers/led_fa');
		expect(rows[0]?.querySelector('.ri-check-line')).not.toBeNull();
		expect(rows[1]?.querySelector('.text-warning')?.textContent).toContain('50,000.00');
		expect(rows[2]?.querySelector('a')?.getAttribute('href')).toBe('/accounts/ledgers/led_dep');
		expect(el(fixture, '#tie_older')?.getAttribute('href')).toBe('/accounts/vouchers/before-books');
		(el(fixture, '#tie_eve') as HTMLButtonElement).click();
		await settle(fixture);
		expect(ledgerTie).toHaveBeenLastCalledWith('2026-03-31');
		expect(dayBefore('2026-03-01')).toBe('2026-02-28');
	});

	it('says why the depreciation is not compared on a day between, and names no older entry when none stands', async () => {
		const { fixture } = mount(AssetsRegisterPage, {});
		await settle(fixture);
		expect(fixture.nativeElement.textContent).toContain('assets_tie_unknown');
		expect(el(fixture, '#tie_older')).toBeNull();
	});
});

const RUN = {
	month: '2026-11',
	rows: [
		{
			assetId: 'as1',
			tag: 'FA-0001',
			name: 'Billing counter',
			method: 'slm',
			lifeMonths: 120,
			costPaise: 5_000_000,
			thisMonthPaise: 39_583,
			bookValueAfterPaise: 4_660_417,
		},
	],
	totalPaise: 39_583,
	needResidual: [],
	needEarlier: [] as string[],
	voucherId: null,
};

/** The latest month that is over, or this one on its last day: the month the page opens on. */
const LATEST = monthPlus(dayAfter(istDay(new Date())).slice(0, 7), -1);

describe('the month’s depreciation (R3)', () => {
	it('previews each asset’s amount and book value after, totals them, and posts the month once', async () => {
		const preview = vi.fn(() => of(RUN));
		const harness = mount(DepreciationPage, { preview });
		const { fixture, page } = harness;
		await settle(fixture);
		// It opens on the month its box fills in, and asks for nothing before.
		expect(preview.mock.calls).toEqual([[LATEST]]);
		const rows = all(fixture, 'tbody tr');
		expect(rows[0]?.textContent).toContain('FA-0001 · Billing counter');
		expect(rows[0]?.textContent).toContain('assets_method_short');
		expect(rows[0]?.textContent).toContain('₹46,604.17');
		expect(rows[1]?.textContent).toContain('total');
		expect(rows[1]?.textContent).toContain('₹395.83');
		(el(fixture, '#dep_post') as HTMLButtonElement).click();
		await settle(fixture);
		expect(harness.calls.post).toHaveBeenCalledWith(LATEST);
		expect(harness.notifier.showSuccess).toHaveBeenCalledWith('assets_depreciation_posted');
		expect(harness.invalidate).toHaveBeenCalledWith({ queryKey: ['assets'] });
		expect(page.busy()).toBe(false);
		pickDay(el(fixture, '#dep_month'), '2026-10');
		await settle(fixture);
		expect(preview).toHaveBeenLastCalledWith('2026-10');
		const calls = preview.mock.calls.length;
		page.month.set('');
		await settle(fixture);
		expect(preview).toHaveBeenCalledTimes(calls);
	});

	it('shows a posted month with its journal, and offers no Post for a month with nothing to take', async () => {
		const posted = mount(DepreciationPage, { preview: vi.fn(() => of({ ...RUN, voucherId: 'jv9' })) });
		await settle(posted.fixture);
		expect(el(posted.fixture, '.alert-info a')?.getAttribute('href')).toBe('/accounts/vouchers/jv9');
		expect(el(posted.fixture, '#dep_post')).toBeNull();
		expect(el(posted.fixture, 'table')).toBeNull();

		const empty = mount(DepreciationPage, {});
		await settle(empty.fixture);
		expect(empty.fixture.nativeElement.textContent).toContain('assets_depreciation_none');
		expect(el(empty.fixture, '#dep_post')).toBeNull();

		const reader = mount(DepreciationPage, { preview: vi.fn(() => of(RUN)) }, { permissions: ['accounts.index'] });
		await settle(reader.fixture);
		expect(el(reader.fixture, '#dep_post')).toBeNull();
	});

	it.each(['en', 'bn'] as const)('says why a month still running is refused, in %s', async (lang) => {
		const post = vi.fn(() =>
			throwError(() =>
				refused('date_not_ended', {
					field: 'depreciation.month',
					sent: '2026-11',
					boundary: '2026-10',
					last: '2026-10',
				}),
			),
		);
		const { page, notifier } = mount(DepreciationPage, { post });
		speak(lang);
		await page.post();
		expect(notifier.showError).toHaveBeenLastCalledWith(
			{
				en: 'Depreciation of November 2026: that month or year is not over yet. Choose a month up to October 2026.',
				bn: 'অবচয়ের মাস নভেম্বর 2026: ওই মাস বা বছর এখনও শেষ হয়নি। অক্টোবর 2026 বা তার আগের একটি মাস বেছে নিন।',
			}[lang],
		);
	});

	it('names a refused post, or says it failed', async () => {
		const post = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal('depreciation_posted')))
			.mockReturnValueOnce(throwError(() => new Error('down')));
		const { page, notifier } = mount(DepreciationPage, { post });
		await page.post();
		expect(notifier.showError).toHaveBeenLastCalledWith('Posted already');
		await page.post();
		expect(notifier.showError).toHaveBeenLastCalledWith('assets_problem_failed');
		expect(page.busy()).toBe(false);
	});

	it('opens on the month a voucher names, and takes that month back with a reason', async () => {
		const preview = vi.fn(() => of({ ...RUN, month: '2026-10', voucherId: 'jv9' }));
		const { fixture, calls, asked, notifier, invalidate } = mount(
			DepreciationPage,
			{ preview },
			{ month: '2026-10' },
		);
		await settle(fixture);
		expect(preview).toHaveBeenCalledWith('2026-10');
		(el(fixture, '#dep_undo') as HTMLButtonElement).click();
		await settle(fixture);
		expect(asked[0]).toMatchObject({ title: 'assets_dep_undo_title', params: { month: '2026-10' } });
		expect(calls.undoMonth).toHaveBeenCalledWith('2026-10', { reason: 'Entered twice' });
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_dep_undone');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['assets'] });
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['accounts'] });
		const reader = mount(DepreciationPage, { preview }, { permissions: ['accounts.index'] });
		await settle(reader.fixture);
		expect(el(reader.fixture, '#dep_undo')).toBeNull();
	});

	it('keeps a refused undo in its pop-up, in words', async () => {
		const undoMonth = vi.fn(() => throwError(() => refusal('depreciation_undo_latest_first')));
		const { page, said, notifier } = mount(DepreciationPage, { undoMonth });
		await page.undo();
		expect(said).toEqual(['Latest first']);
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('names the assets that wait for the earlier books’ depreciation', async () => {
		const { fixture } = mount(DepreciationPage, {
			preview: vi.fn(() => of({ ...RUN, needEarlier: ['FA-0004', 'FA-0005'] })),
		});
		await settle(fixture);
		expect(el(fixture, '#dep_need_earlier')?.textContent?.trim()).toBe('Needs FA-0004, FA-0005');
	});
});

describe('the first month of use (V-14)', () => {
	const choice = (from: string, basis: 'full_month' | 'by_days') => ({ from, basis, by: 'u1', at });

	it('charges the whole month until a choice says otherwise, each asset by its own day', () => {
		const choices = [choice('2026-06-01', 'by_days'), choice('2026-09-01', 'full_month')] as const;
		expect(firstMonthOn([], '2026-11-20')).toBe('full_month');
		expect(firstMonthOn(choices, '2026-05-31')).toBe('full_month');
		expect(firstMonthOn(choices, '2026-06-01')).toBe('by_days');
		expect(firstMonthOn(choices, '2026-09-01')).toBe('full_month');
	});

	it('saves a choice from a day on, only for someone who may change the company', async () => {
		const permissions = [...ALL, 'company.edit'];
		const { fixture, saveAssetFirstMonth, notifier, invalidate } = mount(
			DepreciationPage,
			{},
			{ permissions, company: { ...COMPANY, assetFirstMonth: [choice('2026-06-01', 'by_days')] } },
		);
		await settle(fixture);
		expect(el(fixture, '#first_month_now')).not.toBeNull();
		pickDay(el(fixture, '#first_month_from'), '2099-04-01');
		await settle(fixture);
		(el(fixture, '#first_month_save') as HTMLButtonElement).click();
		await settle(fixture);
		expect(saveAssetFirstMonth).toHaveBeenCalledWith({
			from: '2099-04-01',
			basis: 'by_days',
			expectedUpdatedAt: at,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_first_month_saved');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['company', 'profile'] });
		pickDay(el(fixture, '#first_month_from'), '2020-01-01');
		await settle(fixture);
		expect((el(fixture, '#first_month_save') as HTMLButtonElement).disabled).toBe(true);
		const reader = mount(DepreciationPage, {});
		await settle(reader.fixture);
		expect(el(reader.fixture, '#first_month_now')).not.toBeNull();
		expect(el(reader.fixture, '#first_month_save')).toBeNull();
	});
});

describe('what an asset can be paid from, and its monthly charge', () => {
	it('offers the ledgers under Fixed assets for its cost, never the depreciation taken', () => {
		expect(assetCostLedgers(CHART as never)).toEqual([
			{ value: 'led_fa', label: 'Ledger led_fa' },
			{ value: 'led_pc', label: 'Ledger led_pc' },
		]);
	});

	it('keeps active ledgers under cash, bank, overdraft or suppliers, however deep', () => {
		expect(payingLedgers(CHART as never)).toEqual([
			{ id: 'cash', name: 'Ledger cash' },
			{ id: 'hdfc', name: 'Ledger hdfc' },
			{ id: 'od', name: 'Ledger od' },
			{ id: 'nadia', name: 'Ledger nadia' },
		]);
		// R4-18: another location's cash box is not offered.
		expect(payingLedgers({ ...CHART, othersCashBoxes: ['cash'] } as never).map((l) => l.id)).toEqual([
			'hdfc',
			'od',
			'nadia',
		]);
	});

	it('spreads cost less residual over the life, and charges nothing with no life', () => {
		expect(monthlySlm(50_000, 2_500, 120)).toBe(39_583);
		expect(monthlySlm(50_000, 2_500, 0)).toBe(0);
	});
});

describe('adding an asset (R2)', () => {
	async function blank(over: Record<string, unknown> = {}, options: Parameters<typeof mount>[2] = {}) {
		const harness = mount(AssetFormPage, over, options);
		await settle(harness.fixture);
		return harness;
	}

	it('picks the first active location, sets the residual from the cost, and takes a kind’s presets', async () => {
		const { fixture, page } = await blank();
		expect(page.locationId()).toBe('l1');
		expect(optionsOf(el(fixture, '#asset_location')).map((o) => o.value)).toEqual(['l1', 'l2']);
		enter(el(fixture, '#asset_cost'), '50000');
		expect([page.cost(), page.residual()]).toEqual([50_000, 2_500]);
		enter(el(fixture, '#asset_kind'), 'computers');
		expect([page.categoryKey(), page.lifeMonths(), page.taxRatePct(), page.residual()]).toEqual([
			'computers',
			36,
			40,
			2_500,
		]);
		page.pickCategory('vehicles');
		expect([page.categoryKey(), page.lifeMonths(), page.taxRatePct()]).toEqual(['vehicles', 36, 40]);
		await settle(fixture);
		expect(fixture.nativeElement.textContent).toContain('assets_schedule_line');
		expect(el(fixture, '#asset_cost')?.hasAttribute('disabled')).toBe(false);
		expect(fixture.nativeElement.textContent).not.toContain('assets_taken_so_far');
	});

	it('cannot be saved with no active location, and has nothing to pay from before the chart is read', async () => {
		const harness = mount(AssetFormPage, {}, { locations: [LOCATIONS[0]] });
		expect(harness.page.paying()).toEqual([]);
		await settle(harness.fixture);
		harness.page.name.set('Laptop');
		harness.page.setCost(60_000);
		await settle(harness.fixture);
		expect(harness.page.locationId()).toBe('');
		expect((el(harness.fixture, '#asset_save') as HTMLButtonElement).disabled).toBe(true);
	});

	it('suggests no residual of its own while the asset rules are not read yet', async () => {
		const unread = await blank({ categories: vi.fn(() => NEVER) });
		unread.page.residual.set(700);
		unread.page.setCost(20_000);
		expect(unread.page.residual()).toBe(700);
	});

	it('needs a name, a location and a cost, and saves an asset already in the books', async () => {
		const { fixture, page, calls, notifier, navigate, invalidate } = await blank();
		const save = () => el(fixture, '#asset_save') as HTMLButtonElement;
		expect(save().disabled).toBe(true);
		enter(el(fixture, '#asset_name'), '  Billing counter  ');
		enter(el(fixture, '#asset_cost'), '50000');
		enter(el(fixture, '#asset_reference'), ' Bill 77 ');
		await settle(fixture);
		expect(save().disabled).toBe(false);
		save().click();
		await settle(fixture);
		expect(calls.create).toHaveBeenCalledWith({
			name: 'Billing counter',
			categoryKey: 'furniture',
			locationId: 'l1',
			method: 'slm',
			lifeMonths: 120,
			residualINR: 2_500,
			run: 'monthly',
			taxRatePct: 10,
			inputGst: 'claimed',
			reference: 'Bill 77',
			requestKey: expect.stringMatching(/^fixed-asset-[\w-]{36}$/),
			costINR: 50_000,
			putToUseOn: page.putToUseOn(),
			acquisition: { kind: 'books' },
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_saved');
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ['assets'] });
		expect(navigate).toHaveBeenCalledWith(['/accounts/assets']);
	});

	it('posts a new asset against the ledger it was paid from, which must be picked', async () => {
		const { fixture, page, calls } = await blank();
		page.name.set('Laptop');
		page.setCost(60_000);
		const radios = all(fixture, 'input[type="radio"]');
		expect(radios).toHaveLength(2);
		radios[1]?.dispatchEvent(new Event('change'));
		await settle(fixture);
		expect(page.acquisition()).toBe('post');
		expect(optionsOf(el(fixture, '#asset_paid_from')).map((o) => o.value)).toEqual([
			'',
			'cash',
			'hdfc',
			'od',
			'nadia',
		]);
		expect((el(fixture, '#asset_save') as HTMLButtonElement).disabled).toBe(true);
		enter(el(fixture, '#asset_paid_from'), 'hdfc');
		await settle(fixture);
		(el(fixture, '#asset_save') as HTMLButtonElement).click();
		await settle(fixture);
		expect(calls.create).toHaveBeenCalledWith(
			expect.objectContaining({ acquisition: { kind: 'post', ledgerId: 'hdfc' } }),
		);
		radios[0]?.dispatchEvent(new Event('change'));
		expect(page.acquisition()).toBe('books');
	});

	it('asks one used before the books start for its cost ledger and what the earlier books charged', async () => {
		const { fixture, page, calls } = await blank();
		page.name.set('Old computer');
		page.setCost(100_000);
		await settle(fixture);
		expect(el(fixture, '#asset_cost_ledger')).not.toBeNull();
		expect(el(fixture, '#asset_earlier')).toBeNull();
		pickDay(el(fixture, '#asset_in_use'), '2023-06-15');
		await settle(fixture);
		expect(page.handover()).toEqual({ eve: '31 Mar 2026', month: '2026-04' });
		// Silence is not nil: nothing typed is sent as nothing, and the server asks.
		await page.save();
		const sent = () => calls.create.mock.lastCall as unknown as [Record<string, unknown>];
		expect(sent()[0]).not.toHaveProperty('depreciationBeforeBooksINR');
		expect(sent()[0]).toMatchObject({ acquisition: { kind: 'books' } });
		page.pickCostLedger({ value: null } as never);
		expect(page.costLedgerId()).toBe('');
		page.pickCostLedger({ value: 'led_pc' } as never);
		enter(el(fixture, '#asset_earlier'), '42000.5');
		await page.save();
		expect(sent()[0]).toMatchObject({
			depreciationBeforeBooksINR: 42_000.5,
			acquisition: { kind: 'books', ledgerId: 'led_pc' },
		});
		page.setEarlier('0');
		await page.save();
		expect(sent()[0]).toMatchObject({ depreciationBeforeBooksINR: 0 });
		page.setEarlier('');
		expect(page.earlier()).toBeNull();
		// Used from a later day it came into these books new, so nothing earlier is sent.
		page.setEarlier(500);
		pickDay(el(fixture, '#asset_in_use'), '2026-04-01');
		await settle(fixture);
		expect(el(fixture, '#asset_earlier')).toBeNull();
		await page.save();
		expect(sent()[0]).not.toHaveProperty('depreciationBeforeBooksINR');
		page.acquisition.set('post');
		await settle(fixture);
		expect(el(fixture, '#asset_cost_ledger')).toBeNull();
	});

	it('names a refusal and stays, and needs accounts.post to add', async () => {
		const refused = await blank({ create: vi.fn(() => throwError(() => refusal('asset_location_unknown'))) });
		await refused.page.save();
		expect(refused.notifier.showError).toHaveBeenCalledWith('No such location');
		expect(refused.navigate).not.toHaveBeenCalled();
		expect(refused.page.busy()).toBe(false);
		const accountant = await blank({}, { permissions: ['accounts.index', 'accounts.edit'] });
		expect(el(accountant.fixture, '#asset_save')).toBeNull();
	});
});

describe('changing and disposing of an asset (R2, R4)', () => {
	async function saved(over: Record<string, unknown> = {}, options: Parameters<typeof mount>[2] = {}) {
		const harness = mount(AssetFormPage, over, { id: 'as1', ...options });
		await settle(harness.fixture);
		return harness;
	}

	it('opens the asset once with what was taken so far, keeps its cost and day, and saves the change', async () => {
		let version = 4;
		const one = vi.fn(() => of(asset({ version: version++ })));
		const { fixture, page, calls, navigate } = await saved({ one });
		expect(one).toHaveBeenCalledWith('as1');
		expect([page.name(), page.locationId(), page.cost(), page.reference()]).toEqual([
			'Billing counter',
			'l2',
			50_000,
			'Bill 77',
		]);
		expect(fixture.nativeElement.textContent).toContain('assets_taken_so_far');
		expect(el(fixture, '#asset_cost')?.hasAttribute('disabled')).toBe(true);
		expect(el(fixture, '#asset_in_use')?.hasAttribute('disabled')).toBe(true);
		expect(all(fixture, 'input[type="radio"]')).toHaveLength(0);
		page.name.set('Main billing counter');
		await page.asset.refetch();
		await settle(fixture);
		expect(page.name()).toBe('Main billing counter');
		(el(fixture, '#asset_save') as HTMLButtonElement).click();
		await settle(fixture);
		const [id, edit] = calls.update.mock.lastCall as unknown as [string, Record<string, unknown>];
		expect(id).toBe('as1');
		expect(edit).toMatchObject({ name: 'Main billing counter', version: 5 });
		expect(edit).not.toHaveProperty('costINR');
		expect(edit).not.toHaveProperty('putToUseOn');
		expect(navigate).toHaveBeenCalledWith(['/accounts/assets']);
	});

	it('disposes of an active asset on a day, the figures shown first', async () => {
		const { fixture, calls, notifier } = await saved();
		expect(el(fixture, '#asset_dispose')).not.toBeNull();
		pickDay(el(fixture, '#asset_dispose_on'), '2026-11-20');
		await settle(fixture);
		expect(el(fixture, '#asset_disposal_figures')?.textContent).toContain('assets_fig_loss');
		(el(fixture, '#asset_dispose') as HTMLButtonElement).click();
		await settle(fixture);
		expect(calls.dispose).toHaveBeenCalledWith('as1', {
			on: '2026-11-20',
			proceedsINR: 0,
			receivedInLedgerId: null,
			sale: null,
			extraGst: null,
			bookOn: null,
			version: 4,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_disposed');
		// A price needs the place its money went to first.
		enter(el(fixture, '#asset_proceeds'), '12000');
		await settle(fixture);
		expect((el(fixture, '#asset_dispose') as HTMLButtonElement).disabled).toBe(true);
		expect(el(fixture, '#asset_received_in')).not.toBeNull();
	});

	it('takes a sale back with a credit note from the day of the sale on', async () => {
		const sold = asset({
			status: 'disposed',
			disposedOn: '2026-11-10',
			disposalINR: 11_800,
			disposal: {
				voucherId: 'jv_9',
				journalNumber: 'JV/26-27/000009',
				sale: { buyerName: 'Rina Das', invoiceNumber: 'AS/1' },
				figures: null,
			},
		});
		const { fixture } = await saved({ one: vi.fn(() => of(sold)) });
		enter(el(fixture, '#asset_note_no'), 'ACN/1');
		enter(el(fixture, '#asset_note_why'), 'Came back');
		const give = async (day: string) => {
			pickDay(el(fixture, '#asset_note_on'), day);
			await settle(fixture);
			return (el(fixture, '#asset_note') as HTMLButtonElement).disabled;
		};
		expect([await give('2026-11-09'), await give('2026-11-10')]).toEqual([true, false]);
	});

	it('shows when a disposed asset went, and lets only accounts.edit change and accounts.post dispose', async () => {
		const disposal = { voucherId: 'jv_1', journalNumber: null, bookedOn: '2026-11-20', figures: null, sale: null };
		const gone = await saved({
			one: vi.fn(() => of(asset({ status: 'disposed', disposedOn: '2026-11-20', disposal }))),
		});
		expect(el(gone.fixture, '#asset_dispose')).toBeNull();
		expect(el(gone.fixture, '.alert-info')?.textContent).toContain('assets_disposed_on');
		const editor = await saved({}, { permissions: ['accounts.index', 'accounts.edit'] });
		expect(el(editor.fixture, '#asset_save')).not.toBeNull();
		expect(el(editor.fixture, '#asset_dispose')).toBeNull();
	});

	it('says how an asset left the register without a sale, in words both languages have', async () => {
		const shipped = (['en', 'bn'] as const).map((lang) => shippedWords(lang, /^assets_cancelled_/));
		for (const kind of AssetCancellation.shape.kind.options) {
			const cancellation = { kind, on: '2026-11-20', reason: 'Entered twice', voucherId: null, ledgerId: null };
			const { fixture } = await saved({ one: vi.fn(() => of(asset({ status: 'cancelled', cancellation }))) });
			const key = el(fixture, '#asset_cancelled')?.textContent?.trim().split(/\s/)[0] ?? '';
			expect(shipped.map((words) => words[key] ?? `no words: ${key}`)).toEqual([
				expect.stringContaining('{{date}}'),
				expect.stringContaining('{{date}}'),
			]);
		}
	});

	it('asks an older asset for the earlier books’ depreciation until these books have charged it', async () => {
		const older = { putToUseOn: '2023-06-15', accumulatedPaise: 0, depreciatedThrough: null };
		const silent = await saved({ one: vi.fn(() => of(asset(older))) });
		expect((el(silent.fixture, '#asset_earlier') as HTMLInputElement).disabled).toBe(false);
		silent.page.setEarlier(12_000);
		silent.page.pickCostLedger({ value: 'led_pc' } as never);
		await silent.page.save();
		expect(silent.calls.update).toHaveBeenCalledWith(
			'as1',
			expect.objectContaining({ depreciationBeforeBooksINR: 12_000, assetLedgerId: 'led_pc' }),
		);
		const used = await saved({
			one: vi.fn(() =>
				of(asset({ ...older, depreciationBeforeBooksINR: 12_000, depreciatedThrough: '2026-04' })),
			),
		});
		expect((el(used.fixture, '#asset_earlier') as HTMLInputElement).disabled).toBe(true);
		expect(used.page.earlier()).toBe(12_000);
		await used.page.save();
		const [, edit] = used.calls.update.mock.lastCall as unknown as [string, Record<string, unknown>];
		expect(edit).not.toHaveProperty('depreciationBeforeBooksINR');
	});

	it('takes back a purchase posted here, with a reason; a refusal stays in the pop-up in its own words', async () => {
		const posted = vi.fn(() => of(asset({ acquisitionVoucherId: 'jv_7' })));
		const { fixture, calls, notifier, navigate } = await saved({ one: posted });
		expect(el(fixture, '#asset_cost_ledger')).toBeNull();
		(el(fixture, '#asset_undo_purchase') as HTMLButtonElement).click();
		await settle(fixture);
		expect(calls.undoPurchase).toHaveBeenCalledWith('as1', { reason: 'Entered twice', version: 4 });
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_purchase_undone');
		expect(navigate).toHaveBeenCalledWith(['/accounts/assets']);
		const refused = await saved({
			one: posted,
			undoPurchase: vi.fn(() => throwError(() => refusal('asset_purchase_sold'))),
		});
		await refused.page.undoPurchase(asset({ acquisitionVoucherId: 'jv_7' }) as never);
		expect(refused.said).toEqual(['Sold since']);
		expect(refused.notifier.showSuccess).not.toHaveBeenCalled();
		const booked = await saved();
		expect(el(booked.fixture, '#asset_undo_purchase')).toBeNull();
	});

	it('keeps the cost ledger of an asset whose purchase was posted here when the rest is changed', async () => {
		const { page, calls } = await saved({ one: vi.fn(() => of(asset({ acquisitionVoucherId: 'jv_7' }))) });
		await page.save();
		const [, edit] = calls.update.mock.lastCall as unknown as [string, Record<string, unknown>];
		expect(edit).not.toHaveProperty('assetLedgerId');
	});

	it('sends nothing for an asset that could not be read', async () => {
		const { page, calls } = await saved({ one: vi.fn(() => throwError(() => new Error('gone'))) });
		await page.save();
		expect([calls.update.mock.calls, calls.create.mock.calls]).toEqual([[], []]);
	});
});

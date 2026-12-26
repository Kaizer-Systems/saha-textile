import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedStep } from '@core/accounts/refused-screen.testing';
import { ReportsGateway } from '@core/accounts/reports.gateway';
import { CashGateway } from '@core/cash/cash.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { LocationPageView } from './location-page';
import { locationProblemText } from './location-problems';

import type { LocationPage } from '@saha-textile/contracts';

/** A location's page (accounts brief K3, D20). */

const pageOf = (patch: Partial<LocationPage> = {}): LocationPage =>
	({
		location: {
			id: 'loc_grh',
			name: 'Gariahat store',
			shortCode: 'GRH',
			store: true,
			warehouse: true,
			office: false,
			active: true,
		},
		gstin: '19ABCDE1234F1Z5',
		stockValuePaise: 62_500_000,
		pieces: 412,
		openOrders: 3,
		cashToday: { state: 'open', openedAt: '2026-11-30T04:32:00.000Z' },
		people: [{ userId: 'usr_meera', name: 'Meera Sharma', email: null, roles: ['Location manager'] }],
		orders: [],
		transfers: [],
		mayEdit: true,
		...patch,
	}) as LocationPage;

const words = {
	location_store: 'Store',
	location_warehouse: 'Warehouse',
	location_office: 'Office',
	location_page_cash_open: 'Open since {{time}}',
	location_page_cash_closed: 'Closed',
	location_page_cash_none: 'Not opened',
	location_problem_in_use: 'Still in use: {{list}}',
	location_in_use_openOrders: '{{count}} open orders',
	location_in_use_openSheets: '{{count}} cash sheets open',
	location_problem_shift_in_use: '{{shift}} is worked by {{people}}',
	location_problem_short_code_taken: 'Short code taken',
	location_save_failed: 'Couldn’t save',
};

function setup(
	page: LocationPage | Error = pageOf(),
	params: Record<string, string> = { id: 'loc_grh' },
	permissions: string[] = ['stock.cost', 'cash.index', 'accounts.index'],
) {
	const gateway = {
		page: vi.fn(() => (page instanceof Error ? throwError(() => page) : of(page))),
		stockHere: vi.fn((_id: string, query: { page: number }) =>
			of({
				items: [
					{
						variantId: 'v1',
						sku: 'BAN-3',
						title: 'Banarasi',
						onHand: 4,
						held: 1,
						free: 3,
						valuePaise: 1_248_000,
					},
				],
				total: query.page === 1 ? 30 : 30,
			}),
		),
		setActive: vi.fn(() => of({})),
	};
	const cash = {
		sheets: vi.fn(() =>
			of({
				items: [
					{ id: 'cs_1', date: '2026-12-01', boxName: 'Counter', status: 'closed', countedPaise: 500_000 },
					{ id: 'cs_2', date: '2026-12-02', boxName: 'Counter', status: 'open', countedPaise: null },
				],
				total: 2,
				counts: {},
			}),
		),
	};
	const reports = {
		plByLocation: vi.fn(() =>
			of({
				from: '2026-04-01',
				to: '2027-03-31',
				locations: [{ id: 'loc_grh', name: 'Gariahat store' }],
				rows: [
					{
						key: 'sales',
						label: 'Sales',
						depth: 0,
						side: 'credit',
						byLocation: { loc_grh: 1_000_000 },
						totalPaise: 1,
					},
					{ key: 'rent', label: 'Rent', depth: 1, side: 'debit', byLocation: {}, totalPaise: 1 },
				],
			}),
		),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			LocationPageView,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap(params)) } },
			{ provide: LocationsGateway, useValue: gateway },
			{ provide: CashGateway, useValue: cash },
			{ provide: ReportsGateway, useValue: reports },
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: () => ['stock.cost', 'cash.index', 'accounts.index', 'location.edit'] },
			},
		],
	});
	const fixture = TestBed.createComponent(LocationPageView);
	return { fixture, view: fixture.componentInstance, gateway, cash, reports, notifier };
}
const settle = async (fixture: ReturnType<typeof setup>['fixture']) => {
	for (let i = 0; i < 5; i++) {
		fixture.detectChanges();
		await fixture.whenStable();
		await new Promise((r) => setTimeout(r));
	}
	fixture.detectChanges();
};
const text = (fixture: ReturnType<typeof setup>['fixture'], id: string) =>
	((fixture.nativeElement as HTMLElement).querySelector(`#${id}`)?.textContent ?? '').trim();

describe('a location’s page (K3)', () => {
	it('shows its four figures, its kinds and GSTIN, and the stock tab first', async () => {
		const { fixture, view, gateway } = setup();
		await settle(fixture);
		expect(gateway.page).toHaveBeenCalledWith('loc_grh');
		// As the K3 picture writes the kinds: "Store and warehouse" (browser check, 2 Dec).
		expect(text(fixture, 'location_page_subline')).toBe('GRH · Store and warehouse · 19ABCDE1234F1Z5');
		expect(text(fixture, 'location_page_value')).toBe('₹6,25,000.00');
		expect(text(fixture, 'location_page_pieces')).toBe('412');
		expect(text(fixture, 'location_page_cash')).toBe('Open since 10:02');
		expect(gateway.stockHere).toHaveBeenCalledWith('loc_grh', { search: '', page: 1, pageSize: 25 });
		expect(view.tab()).toBe('stock');
		// A search starts again from the first page.
		view.stockPage.set(2);
		view.findStock('  banarasi ');
		expect([view.search(), view.stockPage()]).toEqual(['banarasi', 1]);
	});

	it('says when today’s sheet is closed or not opened, and leaves out a GSTIN it has none of', async () => {
		const { view } = setup();
		const closed = pageOf({ cashToday: { state: 'closed', openedAt: null }, gstin: null });
		expect(view.cashLine(closed)).toBe('Closed');
		expect(view.cashLine(pageOf({ cashToday: { state: 'none', openedAt: null } }))).toBe('Not opened');
		expect(view.cashLine(pageOf({ cashToday: { state: 'open', openedAt: null } }))).toBe('Not opened');
		const office = pageOf({ gstin: null });
		office.location = { ...office.location, store: false, warehouse: false, office: true };
		expect(view.subline(office)).toBe('GRH · Office');
	});

	it('lists every cash sheet of the month, however many pages they take', async () => {
		const { fixture, view, cash } = setup();
		const sheet = (id: string, date: string) => ({
			id,
			date,
			boxName: 'Counter',
			status: 'closed',
			countedPaise: 500_000,
		});
		cash.sheets
			.mockReturnValueOnce(of({ items: [sheet('cs_2', '2026-12-02')], total: 2, counts: {} }))
			.mockReturnValueOnce(of({ items: [sheet('cs_1', '2026-12-01')], total: 2, counts: {} }));
		view.tab.set('cash');
		await settle(fixture);
		const days = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr td:first-child')].slice(
			0,
			2,
		);
		expect(days.map((cell) => cell.textContent?.trim())).toEqual(['2 Dec 2026', '1 Dec 2026']);
		expect(cash.sheets).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 100 }));
	});

	it('reads the cash sheets and this location’s column of the P&L only when their tabs open', async () => {
		const { fixture, view, cash, reports } = setup();
		await settle(fixture);
		expect(cash.sheets).not.toHaveBeenCalled();
		view.tab.set('cash');
		await settle(fixture);
		expect(cash.sheets).toHaveBeenCalledWith(expect.objectContaining({ locationId: 'loc_grh', pageSize: 100 }));
		// Sheet days in words, as the cash screens write them.
		expect((fixture.nativeElement as HTMLElement).querySelector('tbody td')?.textContent?.trim()).toBe(
			'1 Dec 2026',
		);
		expect(cash.sheets).toHaveBeenCalledTimes(1);
		view.tab.set('pl');
		await settle(fixture);
		expect(reports.plByLocation).toHaveBeenCalled();
		expect(view.plRows()).toEqual([
			{ key: 'sales', label: 'Sales', depth: 0, paise: 1_000_000 },
			{ key: 'rent', label: 'Rent', depth: 1, paise: 0 },
		]);
		// Each line indents by its class, never by printing the class (browser check, 2 Dec: "ps-2Income").
		const firstCell = (fixture.nativeElement as HTMLElement).querySelector('tbody td') as HTMLElement;
		expect([firstCell.textContent?.trim(), firstCell.classList.contains('ps-2')]).toEqual(['Sales', true]);
		expect(view.yearWords.from).toMatch(/^1 Apr 20\d\d$/);
		for (const tab of ['orders', 'transfers', 'users'] as const) {
			view.tab.set(tab);
			await settle(fixture);
		}
		expect(view.tab()).toBe('users');
	});

	it('switches the location off, or says in words why it can’t', async () => {
		const { fixture, view, gateway, notifier } = setup();
		await settle(fixture);
		const p = pageOf();
		await view.toggleActive(p);
		expect(gateway.setActive).toHaveBeenCalledWith('loc_grh', false);
		await view.toggleActive(pageOf({ location: { ...p.location, active: false } }));
		expect(gateway.setActive).toHaveBeenLastCalledWith('loc_grh', true);
		gateway.setActive.mockReturnValueOnce(
			throwError(
				() =>
					new HttpErrorResponse({
						status: 400,
						...refusedStep('in_use', { openOrders: 3, openSheets: 1 }),
					}),
			),
		);
		await view.toggleActive(p);
		expect(notifier.showError).toHaveBeenCalledWith('Still in use: 3 open orders, 1 cash sheets open');
		expect(view.busy()).toBe(false);
	});

	it('draws no cost, and offers no tab whose figures the server would refuse, to someone without those permissions', async () => {
		const { fixture, view } = setup(pageOf(), { id: 'loc_grh' }, []);
		await settle(fixture);
		expect(view.tabs()).toEqual(['stock', 'orders', 'transfers', 'users']);
		const root = fixture.nativeElement as HTMLElement;
		expect(root.querySelector('#location_page_value')).toBeNull();
		expect(root.textContent).not.toContain('12,480');
		TestBed.resetTestingModule();
		const cashier = setup(pageOf(), { id: 'loc_grh' }, ['cash.index']);
		expect(cashier.view.tabs()).toEqual(['stock', 'orders', 'transfers', 'cash', 'users']);
	});

	it('asks for nothing without a location in the address', async () => {
		const { fixture, gateway } = setup(pageOf(), {});
		await settle(fixture);
		expect(gateway.page).not.toHaveBeenCalled();
	});

	it('shows nothing it can’t read', async () => {
		const { fixture, view } = setup(new Error('location_not_found'));
		await settle(fixture);
		expect(view.page.isError()).toBe(true);
	});
});

describe('a location’s refusal in words (K2, K3)', () => {
	it('names what is still in use, the shift and who works it, a plain problem, or the screen’s own fallback', () => {
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: { en: words },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
		});
		const t = TestBed.inject(TranslocoService);
		expect(locationProblemText(t, refusedStep('short_code_taken'), 'location_save_failed')).toBe(
			'Short code taken',
		);
		expect(
			locationProblemText(
				t,
				refusedStep('shift_in_use', { shift: 'Morning', people: 'Priya, Arjun' }),
				'location_save_failed',
			),
		).toBe('Morning is worked by Priya, Arjun');
		// A code this admin doesn't know: the API's own sentence, or the screen's fallback when it sent none.
		expect(locationProblemText(t, refusedStep('something_else'), 'location_save_failed')).toBe('In English');
		expect(
			locationProblemText(t, refusedStep('something_else', {}, 'something_else'), 'location_save_failed'),
		).toBe('Couldn’t save');
		expect(locationProblemText(t, new Error('offline'), 'location_save_failed')).toBe('Couldn’t save');
	});
});

describe('the location page reads (K3)', () => {
	it('asks for the page, and for a page of stock with only the filters set', () => {
		TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
		const gateway = TestBed.inject(LocationsGateway);
		const http = TestBed.inject(HttpTestingController);
		gateway.page('loc 1').subscribe();
		http.expectOne((r) => r.url.endsWith('/admin/locations/loc%201/page')).flush({});
		gateway.stockHere('loc_grh', { search: '', page: 2, pageSize: undefined }).subscribe();
		http.expectOne(
			(r) => r.url.endsWith('/admin/locations/loc_grh/stock') && r.params.toString() === 'page=2',
		).flush({});
		http.verify();
	});
});

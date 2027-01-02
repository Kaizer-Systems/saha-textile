import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompanyGateway } from '@core/company/company.gateway';
import { refusedOnce } from '@core/lists/too-many-calls.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { LocationsListPage, matchesSearch, underChip } from './locations-list';

import type { ExportPartsPopup } from '@shared/ui/export-menu/export-parts-popup';

const opened: Blob[] = [];
vi.mock('@core/purchasing/purchasing-format', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing-format')>()),
	openPdf: (blob: Blob) => void opened.push(blob),
}));
afterEach(() => {
	opened.length = 0;
});

/** Settings › Locations as the K1 picture draws it (browser check, 2 Dec). */

const WORDS = {
	location_warehouse: 'Warehouse',
	location_ships_online: 'Ships online',
	locations_kind_store: 'Store (and warehouse)',
	locations_kind_office: 'Office (no stock)',
	locations_kind_pickup: 'Courier pickup',
	locations_kind_stores_page: "On the shop's Stores page",
	location_page_stock_value: 'Stock at cost',
	location_tab_stock: 'Stock',
	item: 'Item',
	on_hand: 'On hand',
	held: 'Held',
	free_to_sell: 'Free to sell',
	value: 'Value',
	export_problem_failed: 'The export didn’t go through.',
};

const place = (over: Record<string, unknown> = {}) => ({
	id: 'loc_bar',
	name: 'Barasat warehouse',
	shortCode: 'BAR',
	warehouse: true,
	store: false,
	office: false,
	courierPickup: true,
	shipsOnline: true,
	showOnStoresPage: false,
	address: '12 Station Road',
	pin: '700124',
	city: 'Barasat',
	stateCode: '19',
	gstRegistrationId: 'reg_wb',
	active: true,
	people: 6,
	needsBank: false,
	stockValuePaise: 384_000_000,
	isDefault: true,
	...over,
});

const ROWS = [
	place(),
	place({
		id: 'loc_grh',
		name: 'Gariahat store',
		shortCode: 'GRH',
		store: true,
		courierPickup: false,
		shipsOnline: false,
		showOnStoresPage: true,
		city: 'Kolkata',
		pin: '700019',
		isDefault: false,
		stockValuePaise: 62_500_000,
	}),
	place({
		id: 'loc_ho',
		name: 'Head office',
		shortCode: 'HO',
		warehouse: false,
		office: true,
		courierPickup: false,
		shipsOnline: false,
		stockValuePaise: null,
		isDefault: false,
	}),
	place({
		id: 'loc_agt',
		name: 'Agartala branch',
		shortCode: 'AGT',
		store: true,
		active: false,
		city: 'Agartala',
		stateCode: '16',
		pin: '',
		stockValuePaise: null,
		isDefault: false,
	}),
];

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 5; i++) {
		fixture.detectChanges();
		await fixture.whenStable();
		await new Promise((r) => setTimeout(r));
	}
	fixture.detectChanges();
};

function setup(
	stockHere = vi.fn((_id: string, query: { page: number }) => of(stockPage(query.page))),
	permissions = ['location.edit', 'stock.cost'],
) {
	TestBed.resetTestingModule();
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			LocationsListPage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: LocationsGateway, useValue: { list: vi.fn(() => of(ROWS)), stockHere } },
			{
				provide: CompanyGateway,
				useValue: { registrations: () => of([{ id: 'reg_wb', gstin: '19ABCDE1234F1Z5' }]) },
			},
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(LocationsListPage);
	return {
		fixture,
		page: fixture.componentInstance,
		stockHere,
		notifier,
		http: TestBed.inject(HttpTestingController),
	};
}

/** Two pages of a location's stock: 150 items in all. */
function stockPage(page: number) {
	const count = page === 1 ? 100 : 50;
	return {
		items: Array.from({ length: count }, (_, i) => ({
			variantId: `v${page}_${i}`,
			sku: `SKU-${page}-${i}`,
			title: `Saree ${i}`,
			onHand: 4,
			held: 1,
			free: 3,
			valuePaise: 1_248_000,
		})),
		total: 150,
	};
}

describe('the locations list’s chips and search (K1)', () => {
	it('puts active warehouses and stores under their chips, and the switched-off ones under Inactive', () => {
		const [bar, grh, ho, agt] = ROWS as [ReturnType<typeof place>, ...ReturnType<typeof place>[]];
		expect(ROWS.map((l) => underChip(l, 'all'))).toEqual([true, true, true, true]);
		expect([bar, grh, ho, agt].map((l) => underChip(l!, 'warehouses'))).toEqual([true, true, false, false]);
		expect([bar, grh, ho, agt].map((l) => underChip(l!, 'stores'))).toEqual([false, true, false, false]);
		expect([bar, grh, ho, agt].map((l) => underChip(l!, 'inactive'))).toEqual([false, false, false, true]);
	});

	it('finds by name, code or city, ignoring case and spaces', () => {
		expect(matchesSearch(ROWS[0]!, '')).toBe(true);
		expect(matchesSearch(ROWS[0]!, '  barasat ')).toBe(true);
		expect(matchesSearch(ROWS[1]!, 'grh')).toBe(true);
		expect(matchesSearch(ROWS[1]!, 'kolkata')).toBe(true);
		expect(matchesSearch(ROWS[2]!, 'agartala')).toBe(false);
	});
});

describe('the locations list (K1)', () => {
	it('says it couldn’t load the locations, with Try again, instead of "No locations yet"', async () => {
		TestBed.resetTestingModule();
		const list = vi.fn(() => throwError(() => new Error('down')));
		TestBed.configureTestingModule({
			imports: [
				LocationsListPage,
				TranslocoTestingModule.forRoot({
					langs: { en: WORDS },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideRouter([]),
				provideHttpClient(),
				provideHttpClientTesting(),
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: LocationsGateway, useValue: { list, stockHere: vi.fn() } },
				{ provide: CompanyGateway, useValue: { registrations: () => of([]) } },
				{ provide: AuthStore, useValue: { permissions: signal([]) } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			],
		});
		const fixture = TestBed.createComponent(LocationsListPage);
		await settle(fixture);
		const root = fixture.nativeElement as HTMLElement;
		expect(root.querySelector('#locations_load_failed')?.textContent).toContain('locations_load_failed');
		expect(root.textContent).not.toContain('locations_empty');
		(root.querySelector('#locations_try_again') as HTMLButtonElement).click();
		await settle(fixture);
		expect(list).toHaveBeenCalledTimes(2);
	});

	it('counts each chip, filters the rows, and writes kinds, place, GSTIN, stock value and the default as drawn', async () => {
		const { fixture, page } = setup();
		await settle(fixture);
		expect(page.counts()).toEqual({ all: 4, warehouses: 2, stores: 1, inactive: 1 });
		expect(page.rows().map((l) => l.id)).toEqual(['loc_bar', 'loc_grh', 'loc_ho', 'loc_agt']);
		const [bar, grh, ho, agt] = page.rows();
		expect(page.kinds(bar!)).toBe('Warehouse · Courier pickup · Ships online');
		expect(page.kinds(grh!)).toBe("Store (and warehouse) · On the shop's Stores page");
		expect(page.kinds(ho!)).toBe('Office (no stock)');
		expect(page.place(bar!)).toBe('Barasat, West Bengal 700124');
		expect(page.place(agt!)).toBe('Agartala, Tripura');
		expect(page.place({ ...agt!, city: '' })).toBe('Tripura');
		// A code no State has is shown as it was saved.
		expect(page.stateName('00')).toBe('00');
		expect([page.money(bar!.stockValuePaise), page.money(ho!.stockValuePaise), page.money(undefined)]).toEqual([
			'₹38,40,000.00',
			'—',
			'—',
		]);
		expect([page.gstinOf('reg_wb'), page.gstinOf('reg_none'), page.gstinOf(null)]).toEqual([
			'19ABCDE1234F1Z5',
			'—',
			'—',
		]);
		const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
		expect(text).toContain('locations_default_online');
		const root = fixture.nativeElement as HTMLElement;
		// Each row's state is one of the admin's status pills, whose space inside comes from the class that stands first.
		expect([...root.querySelectorAll('tbody [class*="status-"]')].map((pill) => pill.className)).toEqual(
			page.rows().map((l) => (l.active ? 'status-success' : 'status-pending')),
		);
		// A printer only for an active warehouse; the eye for every row.
		expect(root.querySelectorAll('[id^="location_view_"]')).toHaveLength(4);
		expect([...root.querySelectorAll('[id^="location_print_"]')].map((a) => a.id)).toEqual([
			'location_print_loc_bar',
			'location_print_loc_grh',
		]);
		page.chip.set('stores');
		expect(page.rows().map((l) => l.id)).toEqual(['loc_grh']);
		page.chip.set('all');
		page.search.set('office');
		expect(page.rows().map((l) => l.id)).toEqual(['loc_ho']);
		page.search.set('nowhere');
		await settle(fixture);
		expect(root.querySelector('tbody td[colspan="8"]')).not.toBeNull();
	});

	it('prints a location’s stock, every page of it, through the export writer', async () => {
		const { fixture, page, stockHere, http } = setup();
		await settle(fixture);
		const done = page.printStock(page.rows()[0]!);
		expect(page.printing()).toBe('loc_bar');
		await vi.waitFor(() => expect(stockHere).toHaveBeenCalledTimes(2));
		const call = await vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/exports')));
		expect(call.request.body).toMatchObject({
			format: 'pdf',
			title: 'Stock at cost · Barasat warehouse',
			fileName: 'stock-bar',
		});
		expect(call.request.body.rows).toHaveLength(150);
		expect(call.request.body.rows[0]).toEqual({
			c0: 'Saree 0',
			c1: 'SKU-1-0',
			c2: 4,
			c3: 1,
			c4: 3,
			c5: 12_480,
		});
		call.flush(new Blob(['%PDF']));
		await done;
		expect([opened.length, page.printing()]).toEqual([1, null]);
	});

	it('leaves the cost out of the list and the print for someone who may not see it', async () => {
		const { fixture, page, http } = setup(undefined, ['location.edit']);
		await settle(fixture);
		const root = fixture.nativeElement as HTMLElement;
		expect(root.textContent).not.toContain('38,40,000');
		const done = page.printStock(page.rows()[0]!);
		const call = await vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/exports')));
		expect(call.request.body.title).toBe('Stock · Barasat warehouse');
		expect(call.request.body.rows[0]).toEqual({ c0: 'Saree 0', c1: 'SKU-1-0', c2: 4, c3: 1, c4: 3 });
		call.flush(new Blob(['%PDF']));
		await done;
		page.search.set('nowhere');
		await settle(fixture);
		expect(root.querySelector('tbody td[colspan="7"]')).not.toBeNull();
	});

	it('leaves the Value of a line empty where the server sends no cost', async () => {
		const lookedAt = vi.fn(() => {
			const { items } = stockPage(2);
			return of({ items: [{ ...items[0]!, valuePaise: undefined as never }], total: 1 });
		});
		const { fixture, page, http } = setup(lookedAt);
		await settle(fixture);
		const done = page.printStock(page.rows()[0]!);
		const call = await vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/exports')));
		expect(call.request.body.rows[0].c5).toBeNull();
		call.flush(new Blob(['%PDF']));
		await done;
	});

	it('opens the first file of a stock too long for one PDF, and the pop-up gives the others to open', async () => {
		const items = Array.from({ length: 3_500 }, (_, i) => ({ ...stockPage(1).items[0]!, variantId: `v${i}` }));
		const read = vi.fn((_: string, { page, pageSize }: { page: number; pageSize: number }) =>
			of({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length }),
		);
		const { fixture, page, http } = setup(read as never);
		const start = vi.fn<ExportPartsPopup['start']>();
		vi.spyOn(TestBed.inject(NgbModal), 'open').mockReturnValue({
			componentInstance: { start },
			result: new Promise(() => undefined),
		} as never);
		await settle(fixture);
		const done = page.printStock(page.rows()[0]!);
		const file = async () => vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/exports')));
		const first = await file();
		expect(first.request.body.fileName).toBe('stock-bar-rows-1-to-3333-part-1-of-2');
		first.flush(new Blob(['%PDF']));
		await done;
		expect(opened).toHaveLength(1);
		const [{ files }, , , maker] = start.mock.calls[0]!;
		const next = maker.make(files[1]!);
		const second = new Blob(['%PDF']);
		(await file()).flush(second);
		expect(await next).toBe(second);
		maker.give(files[1]!, second);
		expect(opened).toHaveLength(2);
	});

	it('waits out too many calls, its printer busy meanwhile', async () => {
		const seen: (string | null)[] = [];
		const read = vi.fn(
			refusedOnce(
				(_id: string, query: { page: number }) => query.page === 2,
				(_id: string, query: { page: number }) => of(stockPage(query.page)),
				() => seen.push(page.printing()),
			),
		);
		const { fixture, page, http, notifier } = setup(read);
		await settle(fixture);
		const done = page.printStock(page.rows()[0]!);
		const call = await vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/exports')));
		expect(call.request.body.rows).toHaveLength(150);
		call.flush(new Blob(['%PDF']));
		await done;
		expect(read.mock.calls.map(([, query]) => query.page)).toEqual([1, 2, 2]);
		expect(seen).toEqual(['loc_bar']);
		expect(notifier.showError).not.toHaveBeenCalled();
	});

	it('stops at an empty page, and says in words when the export fails', async () => {
		const empty = vi.fn(() => of({ items: [], total: 0 }));
		const { fixture, page, http, notifier } = setup(empty);
		await settle(fixture);
		const done = page.printStock(page.rows()[1]!);
		const call = await vi.waitFor(() => http.expectOne((r) => r.url.endsWith('/admin/exports')));
		expect(call.request.body.rows).toEqual([]);
		call.flush(new Blob(['{}']), { status: 500, statusText: 'Server Error' });
		await done;
		expect(notifier.showError).toHaveBeenCalledWith('The export didn’t go through.');
		expect(empty).toHaveBeenCalledTimes(1);
		// Fewer items came than the location says it holds: nothing is printed.
		const short = setup(vi.fn(() => of({ items: [], total: 9 })));
		await settle(short.fixture);
		await short.page.printStock(short.page.rows()[1]!);
		short.http.expectNone((r) => r.url.endsWith('/admin/exports'));
		expect(short.notifier.showError).toHaveBeenCalledWith('The export didn’t go through.');
		const broken = setup(vi.fn(() => throwError(() => new Error('down'))));
		await settle(broken.fixture);
		await broken.page.printStock(broken.page.rows()[0]!);
		expect(broken.notifier.showError).toHaveBeenCalledWith('The export didn’t go through.');
		// A field check's sentence, or a code with no words, never shows as a word key.
		const checked = setup(
			vi.fn(() => throwError(() => ({ error: { issues: [{ code: 'rows', message: 'Too big' }] } }))),
		);
		await settle(checked.fixture);
		await checked.page.printStock(checked.page.rows()[0]!);
		expect(checked.notifier.showError).toHaveBeenCalledWith('The export didn’t go through.');
		expect(broken.page.printing()).toBeNull();
	});
});

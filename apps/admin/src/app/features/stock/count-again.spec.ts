import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, RouterModule, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoModule, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ShortDatePipe, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { CategoryService } from '@data-access/services/category.service';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { CountList } from './count-list';
import { CountStart } from './count-start';

import type { CountAgainItem, PurchaseItemOption } from '@saha-textile/contracts';

/** Goods a stock count didn't see, whose bill was entered after it, wait on Stock counts until one counts them. */

const item = (sku: string, soldBy: 'piece' | 'metre' = 'piece') =>
	({ variantId: `v_${sku}`, productId: 'p1', sku, title: 'Tant saree', soldBy }) as PurchaseItemOption;
const row = (sku: string, over: Partial<CountAgainItem> = {}): CountAgainItem => ({
	item: item(sku),
	locationId: 'loc_shop',
	units: 4,
	entryId: `pe_${sku}`,
	entryNumber: 'PE/26-27/00041',
	goodsOn: '2026-12-08',
	countNumber: 'SC-9',
	countDay: '2026-12-10',
	...over,
});

function list(
	rows: CountAgainItem[],
	permissions = ['stock_count.count', 'stock_count.create'],
	lang: 'en' | 'bn' = 'en',
) {
	const popup = { preset: signal<string | null>(null), countThese: vi.fn() };
	const modals = { open: vi.fn(() => ({ componentInstance: popup, result: Promise.resolve({ id: 'sc_new' }) })) };
	const gateway = {
		counts: vi.fn(() => of({ items: [], total: 0, counts: {} })),
		toCountAgain: vi.fn(() => of(rows)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [CountList, TranslocoTestingModule.forRoot({ langs: {} })],
		providers: [
			provideRouter([{ path: '**', children: [] }]),
			provideTanStackQuery(new QueryClient()),
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
			{ provide: StockGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	TestBed.overrideComponent(CountList, {
		set: {
			imports: [HasPermissionDirective, RouterModule, ShortDatePipe, StockQuantityPipe, TranslocoModule],
			schemas: [CUSTOM_ELEMENTS_SCHEMA],
		},
	});
	speak(lang);
	const fixture = TestBed.createComponent(CountList);
	fixture.detectChanges();
	const box = () => fixture.nativeElement.querySelector('#count_again_list') as HTMLElement | null;
	const shown = () => vi.waitFor(() => (fixture.detectChanges(), expect(box()).not.toBeNull()));
	const said = () =>
		[...(box()?.querySelectorAll('small, h6') ?? [])].map((of) => of.textContent?.replace(/\s+/g, ' ').trim());
	return { fixture, box, shown, said, popup, modals, gateway };
}

afterEach(() => setDateLanguage('en'));

describe('items to count again', () => {
	it('says which goods, of which day, and which count didn’t see them', async () => {
		const page = list([row('TANT-1'), row('LINEN-2', { item: item('LINEN-2', 'metre'), units: 12 })]);
		await page.shown();
		expect(page.said()).toEqual([
			'Items to count again',
			"TANT-1 · Tant saree 4 came on 8 Dec 2026, but the count of 10 Dec 2026 (SC-9) didn't see them. PE/26-27/00041",
			"LINEN-2 · Tant saree 1.2 m came on 8 Dec 2026, but the count of 10 Dec 2026 (SC-9) didn't see them. PE/26-27/00041",
		]);
		expect(page.box()?.querySelector('a')?.getAttribute('href')).toBe('/purchase-entries/pe_TANT-1');
	});

	it('says it in Bengali', async () => {
		const page = list([row('TANT-1')], undefined, 'bn');
		await page.shown();
		expect(page.said()).toEqual([
			'আবার গোনার মাল',
			'TANT-1 · Tant saree 4 এসেছে 8 ডিসেঃ 2026, কিন্তু 10 ডিসেঃ 2026-এর গণনায় (SC-9) ধরা পড়েনি। PE/26-27/00041',
		]);
	});

	it('shows nothing while nothing waits, and no button to someone who may not start a count', async () => {
		const none = list([]);
		await vi.waitFor(() => expect(none.gateway.toCountAgain).toHaveBeenCalled());
		none.fixture.detectChanges();
		expect(none.box()).toBeNull();
		const counter = list([row('TANT-1')], ['stock_count.count']);
		await counter.shown();
		expect(counter.box()?.querySelector('button')).toBeNull();
	});

	it('starts a count of just those items, each once, at the first one’s place', async () => {
		const page = list([
			row('TANT-1'),
			row('TANT-1', { entryId: 'pe_other' }),
			row('SILK-3', { locationId: 'loc_depot' }),
			row('LINEN-2'),
		]);
		await page.shown();
		(page.box()?.querySelector('#count_again_start') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(page.popup.countThese).toHaveBeenCalled());
		expect(page.popup.countThese).toHaveBeenCalledWith([item('TANT-1'), item('LINEN-2')], 'loc_shop');
		await page.fixture.componentInstance.countAgain([]);
		expect(page.popup.countThese).toHaveBeenLastCalledWith([], null);
	});

	it('opens the start of a count with those items on its list, named for what it is', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [CountStart, TranslocoTestingModule.forRoot({ langs: {} })],
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: StockGateway, useValue: { places: () => of([]) } },
				{ provide: LocationsGateway, useValue: { chip: () => of({ current: null }) } },
				{ provide: AdminUsersGateway, useValue: { list: () => of({ items: [] }) } },
				{ provide: CategoryService, useValue: { getCategoryRows: () => of([]) } },
				{ provide: AuthStore, useValue: { permissions: () => [], user: () => ({ id: 'adm_1' }) } },
				{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			],
		});
		TestBed.overrideComponent(CountStart, { set: { imports: [], template: '' } });
		speak('en');
		const start = TestBed.createComponent(CountStart).componentInstance;
		start.countThese([item('TANT-1'), item('LINEN-2')], 'loc_shop');
		expect(start.preset()).toBe('loc_shop');
		expect(start.scope()).toEqual({ kind: 'skus', categoryIds: [], variantIds: ['v_TANT-1', 'v_LINEN-2'] });
		expect(start.label()).toBe('Items to count again');
	});
});

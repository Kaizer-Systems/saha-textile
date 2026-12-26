import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { CategoryService } from '@data-access/services/category.service';
import { NotificationService } from '@data-access/services/notification.service';

import { StockList, lastReceivedCell, toStockRow, whereLines } from './stock-list';

import type { StockListRow } from '@saha-textile/contracts';

/** What All stock says of an item: where its pieces are, how long ago it came, what is sold and still to ship. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);
const row = (over: Partial<StockListRow> = {}): StockListRow =>
	({
		productId: 'p1',
		variantId: 'v1',
		sku: 'ST-1',
		title: 'Silk saree',
		optionsLabel: null,
		imageUrl: null,
		categoryName: 'Sarees',
		soldBy: 'piece',
		onHand: 5,
		held: 0,
		inOrders: 0,
		freeToSell: 5,
		lowStockLevel: null,
		status: 'in_stock',
		valueAtCostINR: null,
		lastReceivedOn: '2026-11-06',
		lastReceivedDays: 9,
		oldestPieceDays: 9,
		beingChecked: 0,
		soldToShip: 0,
		heldBy: [],
		...over,
	}) as StockListRow;

describe('where an item’s pieces are', () => {
	it('names the pieces being checked for an order, then each reason some are held for', () => {
		expect(whereLines(row(), t)).toEqual([]);
		const held = [
			{ quantity: 2, reason: 'photoshoot' },
			{ quantity: 1, reason: 'damaged' },
		] as StockListRow['heldBy'];
		expect(whereLines(row({ beingChecked: 1, heldBy: held }), t)).toEqual([
			'stock_being_checked:{"qty":"1"}',
			'stock_held_as:{"qty":"2","reason":"stock_held_as_photoshoot"}',
			'stock_held_as:{"qty":"1","reason":"stock_held_as_damaged"}',
		]);
	});

	it('shows what is sold and still to ship, in the item’s own unit', () => {
		expect(toStockRow(row({ soldToShip: 3 }), t).sold).toBe('3');
		expect(toStockRow(row({ soldToShip: 25, soldBy: 'metre' }), t).sold).toBe('unit_metres:{"value":"2.5"}');
		expect(toStockRow(row(), t).sold).toBe('<span class="text-muted">0</span>');
	});
});

describe('when an item last came in', () => {
	it('says today, a day ago or so many days ago, and only the day when its age is not known', () => {
		const cell = (days: number | null) => lastReceivedCell(row({ lastReceivedDays: days }), t);
		expect(cell(0)).toContain('received_today');
		expect(cell(1)).toContain('received_1_day_ago');
		expect(cell(9)).toContain('received_n_days_ago:{"count":9}');
		expect(cell(null)).toBe('6 Nov 2026');
	});

	it('adds an older piece still on the shelf, in red only past 180 days', () => {
		const older = lastReceivedCell(row({ oldestPieceDays: 180 }), t);
		expect(older).toContain('stock_oldest_piece_days:{"count":180}');
		expect(older).not.toContain('text-danger');
		expect(lastReceivedCell(row({ oldestPieceDays: 181 }), t)).toContain('text-danger');
	});
});

describe('all stock for the Export menu', () => {
	it('leaves the oldest piece empty for an item with none on the shelf', async () => {
		const gateway = {
			list: vi.fn(() =>
				of({
					items: [row({ oldestPieceDays: null }), row({ variantId: 'v2', sku: 'ST-2', oldestPieceDays: 12 })],
					total: 2,
					counts: {},
					tiles: null,
				}),
			),
		};
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				StockList,
				TranslocoTestingModule.forRoot({
					langs: { en: { days_n: '{{count}} days' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				provideRouter([]),
				{
					provide: ActivatedRoute,
					useValue: { snapshot: { data: {}, queryParamMap: convertToParamMap({}) } },
				},
				{ provide: StockGateway, useValue: gateway },
				{ provide: CategoryService, useValue: { getCategoryRows: vi.fn(() => of([])) } },
				{ provide: NgbModal, useValue: { open: vi.fn() } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
				{ provide: AuthStore, useValue: { permissions: signal([]), user: signal({ id: 'adm_1' }) } },
			],
		});
		TestBed.overrideComponent(StockList, { set: { template: '' } });
		const fixture = TestBed.createComponent(StockList);
		fixture.detectChanges();
		const source = await fixture.componentInstance.exportListSource();
		expect(source?.rows.map((cells) => cells.at(-1))).toEqual([null, '12 days']);
	});
});

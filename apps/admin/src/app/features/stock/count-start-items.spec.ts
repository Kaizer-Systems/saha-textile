import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { CategoryService } from '@data-access/services/category.service';
import { LineSearch } from '@features/purchasing/shared/line-search';

import { CountStart } from './count-start';
import en from '../../../../public/assets/i18n/en.json';

import type { PurchaseItemOption } from '@saha-textile/contracts';

/**
 * The items of a count (c02, "A list of SKUs"), picked in the box itself. A count says what is on the shelf, so it takes
 * a discontinued item as well: its pieces may still be there, and a paper leaf may have sold one that stock didn't have.
 */
const item = (over: Partial<PurchaseItemOption> = {}): PurchaseItemOption => ({
	productId: 'p_ban',
	variantId: 'v_ban',
	sku: 'ST-BAN-0412',
	title: 'Banarasi Silk Saree',
	optionsLabel: '',
	imageUrl: null,
	soldBy: 'piece',
	status: 'live',
	blocked: null,
	disabled: false,
	hsnCode: '5007',
	sellingPriceINR: 5250,
	mrpINR: null,
	onHand: 0,
	lastCostINR: null,
	lastEntryNumber: null,
	supplierItemCode: null,
	variantCount: 1,
	...over,
});
const discontinued = item({ status: 'discontinued', blocked: 'discontinued' });

async function opened(found: PurchaseItemOption[]) {
	const startCount = vi.fn(() => of({ id: 'cnt_9' }));
	TestBed.configureTestingModule({
		imports: [
			CountStart,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: PurchasingGateway, useValue: { searchItems: vi.fn(() => of(found)) } },
			{ provide: StockGateway, useValue: { startCount, places: vi.fn(() => of([])) } },
			{ provide: LocationsGateway, useValue: { chip: vi.fn(() => of({ current: null })) } },
			{ provide: AdminUsersGateway, useValue: { list: vi.fn(() => of({ items: [] })) } },
			{ provide: CategoryService, useValue: { getCategoryRows: vi.fn(() => of([])) } },
			{ provide: AuthStore, useValue: { permissions: () => [], user: () => ({ id: 'adm_1' }) } },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
		],
	});
	// The category and counter pickers are drawn by their own component; the item box is the real one.
	TestBed.overrideComponent(CountStart, {
		set: { imports: [FormsModule, LineSearch, TranslocoModule], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(CountStart);
	fixture.componentInstance.kind.set('skus');
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const box = el.querySelector('app-line-search input') as HTMLInputElement;
	/** Typed, and the pause and the answer waited for. */
	const type = async (text: string) => {
		box.value = text;
		box.dispatchEvent(new Event('input'));
		await vi.waitFor(() => {
			fixture.detectChanges();
			expect(el.querySelector('app-line-search [role="option"]')).not.toBeNull();
		});
		return el.querySelector('app-line-search [role="option"]') as HTMLElement;
	};
	const enter = () => {
		box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		fixture.detectChanges();
	};
	const listed = () => [...el.querySelectorAll('li.border-bottom span')].map((line) => line.textContent?.trim());
	return { fixture, page: fixture.componentInstance, startCount, type, enter, listed };
}

describe('the items of a stock count', () => {
	it('takes a discontinued item: not greyed, named as what it is, and counted', async () => {
		const { fixture, page, startCount, type, listed } = await opened([discontinued]);
		const row = await type('banarasi');
		expect(row.classList.contains('pe-none')).toBe(false);
		expect(row.getAttribute('aria-disabled')).toBe('false');
		expect(row.textContent).toContain('Discontinued');
		expect(row.textContent).not.toContain("can't take stock");
		row.dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
		fixture.detectChanges();
		expect(listed()).toEqual(['ST-BAN-0412 · Banarasi Silk Saree']);
		await page.start();
		expect(startCount).toHaveBeenCalledWith(
			expect.objectContaining({ scope: { kind: 'skus', categoryIds: [], variantIds: ['v_ban'] } }),
		);
	});

	it('takes one whose code is scanned, and one with colours or sizes too', async () => {
		const scanned = await opened([discontinued]);
		await scanned.type('ST-BAN-0412');
		scanned.enter();
		expect(scanned.listed()).toEqual(['ST-BAN-0412 · Banarasi Silk Saree']);
		TestBed.resetTestingModule();
		const red = item({ variantId: 'v_kur_red_m', sku: 'ST-KUR-RED-M', title: 'Kurta', variantCount: 6 });
		const coloured = await opened([red]);
		await coloured.type('ST-KUR-RED-M');
		coloured.enter();
		expect(coloured.listed()).toEqual(['ST-KUR-RED-M · Kurta']);
	});

	it('never takes a set, which has no stock of its own', async () => {
		const { type, enter, listed } = await opened([item({ blocked: 'bundle' })]);
		const row = await type('ST-BAN-0412');
		expect(row.classList.contains('pe-none')).toBe(true);
		enter();
		expect(listed()).toEqual([]);
	});
});

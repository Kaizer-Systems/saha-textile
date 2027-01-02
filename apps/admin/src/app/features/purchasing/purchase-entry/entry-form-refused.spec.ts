// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dayRules } from '@core/date-rules/day-rules.testing';
import { PURCHASE_REFUSALS, refusedPurchase } from '@core/purchasing/purchase-refusals.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { EntryForm } from './entry-form';
import { lineFromItem } from './entry-lines';
import { LineSearch } from '../shared/line-search';

import type { PurchaseItemOption } from '@saha-textile/contracts';

/** A refused save of a supplier's bill says why beside the box or the line it is about, not only in the toast. */

vi.mock('../shared/purchase-places', async (original) => {
	const real = await original<typeof import('../shared/purchase-places')>();
	const { signal: make } = await import('@angular/core');
	const places = [
		{ id: 'loc_mad', name: 'Madhyamgram store', isDefault: true },
		{ id: 'loc_bar', name: 'Barasat warehouse', isDefault: false },
	] as never;
	return { ...real, injectPurchasePlaces: () => real.purchasePlacesFrom(make(places), make('loc_mad')) };
});
vi.mock('@core/purchasing/purchasing.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing.gateway')>()),
	injectSuppliersQuery: () => ({ data: () => undefined }),
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/stock.gateway')>()),
	injectInventorySettingsQuery: () => ({ data: () => ({ priceChangeWarnPct: 10, marginFloorPct: 20 }) }),
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: () => ({ data: () => undefined }),
}));

const item = (variantId: string, sku: string) =>
	({ variantId, sku, productId: 'p1', title: 'Katan saree', soldBy: 'piece', hsnCode: '5007' }) as PurchaseItemOption;
const saveEntry = vi.fn();
const showError = vi.fn();
const order = { id: 'po_2', supplierId: 'sup_1', deliverToLocationId: null, lines: [] };

type Lang = keyof typeof PURCHASE_REFUSALS;

/** The form filled in for a bill of two lines, in one of the admin's languages. */
function form(lang: Lang) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			EntryForm,
			TranslocoTestingModule.forRoot({
				langs: PURCHASE_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { paramMap: convertToParamMap({}), queryParamMap: convertToParamMap({}) } },
			},
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{
				provide: PurchasingGateway,
				useValue: {
					saveEntry,
					orders: () => of({ items: [], total: 0 }),
					order: () => of(order),
					receiveDraft: () => of({ locationId: null, lines: [] }),
					itemsByVariant: () => of([]),
					supplier: () => of({ id: 'sup_1', legalName: 'Banaras Silk Weavers' }),
				},
			},
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal<string[]>([]) } },
		],
	});
	TestBed.overrideComponent(EntryForm, {
		remove: { imports: [LineSearch] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(EntryForm);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	page.supplierId.set('sup_1');
	page.billNumber.set('NWC/2241');
	page.locationId.set('loc_mad');
	page.lines.set([
		{ ...lineFromItem(item('v1', 'ST-1'), 6, 9200, 5), key: 'k1' },
		{ ...lineFromItem(item('v2', 'ST-2'), 2, 1200, 12), key: 'k2' },
	]);
	const host = fixture.nativeElement as HTMLElement;
	const words = (selector: string) =>
		[...host.querySelectorAll(selector)].map((el) => el.textContent?.replace(/\s+/g, ' ').trim());
	return { fixture, page, host, words };
}

beforeEach(() => vi.clearAllMocks());

describe.each<Lang>(['en', 'bn'])('a refused save of a purchase entry, in %s', (lang) => {
	const its = (code: string, params: Record<string, string> = {}) =>
		Object.entries(params).reduce(
			(words, [name, value]) => words.replace(`{{${name}}}`, value),
			PURCHASE_REFUSALS[lang][`pur_problem_${code}`] as string,
		);

	it.each([
		['supplierId', 'pe_supplier', 'supplier_inactive', { supplier: 'Banaras Silk Weavers' }],
		['purchaseOrderId', 'pe_order', 'order_not_open', { number: 'PO/26-27/000004' }],
		['goodsReceivedOn', 'pe_received', 'received_in_future', {}],
		['locationId', 'pe_location', 'location_unknown', {}],
	])('says beside %s why, until the next change', async (target, box, code, params) => {
		const { fixture, page, host, words } = form(lang);
		saveEntry.mockReturnValueOnce(throwError(() => refusedPurchase(code, params, target)));
		expect(await page.save()).toBeNull();
		fixture.detectChanges();
		const said = its(code, params);
		expect(words('.invalid-feedback')).toEqual([said]);
		expect(
			host.querySelector('.invalid-feedback')?.closest('app-form-fields')?.querySelector(`#${box}`),
		).not.toBeNull();
		expect(showError).toHaveBeenCalledWith(said);
		page.changed();
		fixture.detectChanges();
		expect(words('.invalid-feedback')).toEqual([]);
	});

	// During a release a copy of the API from before still refuses a day inside closed books.
	it('says beside the bill’s date what is wrong with that day, and marks the box', async () => {
		const { fixture, page, host, words } = form(lang);
		const refused = refusedPurchase('books_closed', { closedOn: '2026-11-30', dayOn: '2026-11-20' }, 'billDate');
		saveEntry.mockReturnValueOnce(throwError(() => refused));
		await page.save();
		fixture.detectChanges();
		expect(words('.invalid-feedback')).toEqual([showError.mock.lastCall?.[0]]);
		expect(host.querySelector('#pe_bill_date')?.classList.contains('is-invalid')).toBe(true);
		expect(host.querySelector('#pe_received')?.classList.contains('is-invalid')).toBe(false);
	});

	it('says under the line itself what is wrong with it, and over the lines what is wrong with them all', async () => {
		const { fixture, page, words } = form(lang);
		const discontinued = refusedPurchase('item_discontinued', { sku: 'ST-2' }, '1');
		saveEntry.mockReturnValueOnce(throwError(() => discontinued));
		await page.save();
		fixture.detectChanges();
		expect(words('tbody tr:nth-child(1) .text-danger.text-start')).toEqual([]);
		expect(words('tbody tr:nth-child(2) .text-danger.text-start')).toEqual([
			its('item_discontinued', { sku: 'ST-2' }),
		]);
		const tooLarge = refusedPurchase('bill_too_large', { limitINR: 1_000 }, 'lines');
		saveEntry.mockReturnValueOnce(throwError(() => tooLarge));
		await page.save();
		fixture.detectChanges();
		expect(words('tbody .text-danger.text-start')).toEqual([]);
		expect(words('.invalid-feedback')).toEqual([its('bill_too_large', { limit: '₹1,000' })]);
	});

	it('another order chosen takes the refusal of the one before away', async () => {
		const { page } = form(lang);
		const notOpen = refusedPurchase('order_not_open', { number: 'PO/26-27/000004' }, 'purchaseOrderId');
		saveEntry.mockReturnValueOnce(throwError(() => notOpen));
		await page.save();
		expect(Object.keys(page.fieldErrors())).toEqual(['purchaseOrderId']);
		await page.chooseOrder('po_2');
		expect(page.fieldErrors()).toEqual({});
	});
});

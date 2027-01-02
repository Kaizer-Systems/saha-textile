// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, type Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { LineSearch } from './line-search';
import { ExpenseBillFormPage } from '../expense-bill/bill-form';
import { EntryForm } from '../purchase-entry/entry-form';
import { OrderForm } from '../purchase-order/order-form';

/**
 * A draft opened again shows its supplier in the real box, whichever answer comes first: the draft's, the supplier's own
 * or the list's. The box takes its option when its value is given, so a supplier it has no option for then would leave
 * "Pick a supplier" standing for good.
 */

const WEAVERS = {
	id: 'sup_1',
	shortName: 'Fulia Weavers',
	legalName: 'Fulia Weavers',
	gstin: '19AABCF1234K1Z5',
	stateName: 'West Bengal',
	taxType: 'intra_state',
	paymentTermsDays: 30,
	active: true,
};
const RUBY = { ...WEAVERS, id: 'sup_2', shortName: 'Ruby', legalName: 'Ruby Electricals' };
const SAVED = {
	number: null,
	status: 'draft',
	supplierId: 'sup_1',
	supplierName: 'Fulia Weavers',
	locationId: 'loc_1',
	version: 1,
	lines: [],
};
const ENTRY = {
	...SAVED,
	id: 'pe_1',
	purchaseOrderId: null,
	billNumber: 'FW/0418',
	billDate: '2026-12-10',
	goodsReceivedOn: '2026-12-11',
	pricesIncludeGst: false,
	freightINR: 0,
	roundOffINR: 0,
	totals: { printedTotalINR: null },
	billAttachment: null,
	warnings: [],
};
const ORDER = { ...SAVED, id: 'po_1', expectedBy: '2026-12-30', deliverToLocationId: 'loc_1' };
const BILL = { ...SAVED, id: 'eb_1', billNumber: 'BP-77', billDate: '2026-12-10', note: '', totalINR: 0, paidINR: 0 };

const FORMS: [string, Type<unknown>, string][] = [
	['a purchase entry', EntryForm, '#pe_supplier'],
	['a purchase order', OrderForm, '#po_supplier'],
	['an expense bill', ExpenseBillFormPage, '#eb_supplier'],
];

/** The page of a draft, with the supplier's own answer and the list's held back until they are sent. */
function open(page: Type<unknown>, box: string) {
	const supplier = new Subject<unknown>();
	const list = new Subject<unknown>();
	const route = convertToParamMap({ id: 'draft' });
	const none = () => NEVER;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			page,
			TranslocoTestingModule.forRoot({
				langs: { en: { pick_supplier: 'Pick a supplier' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(route), snapshot: { paramMap: route, queryParamMap: convertToParamMap({}) } },
			},
			{
				provide: PurchasingGateway,
				useValue: {
					entry: () => of(ENTRY),
					order: () => of(ORDER),
					supplier: () => supplier,
					suppliers: () => list,
					orders: none,
					places: none,
					gstRates: none,
					hsnRates: none,
					twoPlaces: none,
				},
			},
			{
				provide: ExpenseBillsGateway,
				useValue: {
					get: () => of(BILL),
					form: none,
					prepayments: none,
					attachments: none,
					paymentVouchers: none,
				},
			},
			{ provide: StockGateway, useValue: { settings: none } },
			{ provide: LocationsGateway, useValue: { chip: none } },
			{ provide: LedgerGateway, useValue: { chart: none } },
			{ provide: GstReturnsGateway, useValue: { claimedOn: none } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.edit']) } },
		],
	});
	TestBed.overrideComponent(page, { remove: { imports: [LineSearch] }, add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
	const fixture = TestBed.createComponent(page);
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			fixture.detectChanges();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	/** The chosen option's words; the placeholder stands in the same box and is only hidden, so it isn't read. */
	const shown = () =>
		(fixture.nativeElement as HTMLElement)
			.querySelector(`${box} .select2-selection__rendered`)
			?.getAttribute('title');
	return { settle, shown, supplier, list };
}

describe.each(FORMS)('the Supplier box of %s opened again', (_name, page, box) => {
	it('names the supplier while neither the list nor the supplier’s own answer has come, and after both', async () => {
		const { settle, shown, supplier, list } = open(page, box);
		await settle();
		expect(shown()).toBe('Fulia Weavers');
		supplier.next(WEAVERS);
		supplier.complete();
		await settle();
		expect(shown()).toBe('Fulia Weavers');
		list.next({ items: [RUBY, WEAVERS], total: 2 });
		list.complete();
		await settle();
		expect(shown()).toBe('Fulia Weavers');
	});

	it('names it too when the list comes without that supplier', async () => {
		const { settle, shown, list } = open(page, box);
		list.next({ items: [RUBY], total: 1 });
		list.complete();
		await settle();
		expect(shown()).toBe('Fulia Weavers');
	});
});

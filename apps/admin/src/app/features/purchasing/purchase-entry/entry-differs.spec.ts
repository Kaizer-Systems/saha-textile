// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { dayRules } from '@core/date-rules/day-rules.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { EntryForm } from './entry-form';
import {
	lineFromEntry,
	lineFromItem,
	lineWrite,
	previewEntry,
	warningText,
	type EntryFormLine,
	type EntryHeader,
} from './entry-lines';
import { LineSearch } from '../shared/line-search';

import type { PurchaseEntryLine, PurchaseItemOption, TaxRuleEntry } from '@saha-textile/contracts';

/** RS-HSN-RATES as the API answers it for a bill of 10 Nov 2026 (silk 5%; a garment 5% up to ₹2,500, 18% above). */
const band = (aboveINR: number | null, upToINR: number | null) => ({
	aboveINR,
	upToINR,
	priceBasis: 'tax_included_unit_price' as const,
});
const HSN_RATES = [
	{ code: '50', ratePercent: 5, from: '2017-07-01', to: null, hsnRate: null },
	{ code: '62', ratePercent: 5, from: '2025-09-22', to: null, hsnRate: band(null, 2_500) },
	{ code: '62', ratePercent: 18, from: '2025-09-22', to: null, hsnRate: band(2_500, null) },
] as unknown as TaxRuleEntry[];

/**
 * A bill's lines as billed (brief 26 B12): each line keeps the supplier's description, and a line whose HSN or GST
 * rate differs from our product asks for the reason, in red until it is given.
 */

vi.mock('@core/purchasing/purchasing.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/purchasing.gateway')>()),
	injectSuppliersQuery: () => ({ data: () => undefined }),
}));
vi.mock('@core/purchasing/stock.gateway', async (original) => ({
	...(await original<typeof import('@core/purchasing/stock.gateway')>()),
	injectInventorySettingsQuery: () => ({ data: () => ({ priceChangeWarnPct: 10, marginFloorPct: 20 }) }),
}));
// The form's queries answer nothing here, but RS-HSN-RATES of the bill's date (owner lock 12 Dec 2026).
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) => ({
		data: () => (options().queryKey[0] === 'gst-hsn-rates' ? { entries: HSN_RATES } : undefined),
	}),
}));

const item = (over: Partial<PurchaseItemOption> = {}): PurchaseItemOption => ({
	productId: 'p1',
	variantId: 'v1',
	sku: 'ST-BAN-0412',
	title: 'Red Banarasi Katan Silk Saree',
	optionsLabel: '',
	imageUrl: null,
	soldBy: 'piece',
	status: 'live',
	blocked: null,
	disabled: false,
	hsnCode: '5007',
	sellingPriceINR: 15900,
	mrpINR: 18500,
	onHand: 3,
	lastCostINR: 8600,
	lastEntryNumber: 'PE/26-27/000009',
	supplierItemCode: 'BSW-K-118',
	variantCount: 1,
	...over,
});
const savedLine = (over: Partial<PurchaseEntryLine> = {}) =>
	({
		lineId: 'pel_1',
		variantId: 'v1',
		productId: 'p1',
		sku: 'ST-BAN-0412',
		title: 'Red Banarasi',
		optionsLabel: '',
		soldBy: 'piece',
		imageUrl: null,
		supplierItemCode: null,
		productHsn: '5007',
		sellingPriceINR: 15900,
		lastCostINR: 8600,
		gstRatePct: 5,
		hsnOnBill: '6211',
		descriptionOnBill: 'Katan silk saree red',
		productRatePct: 5,
		differReason: 'Supplier bills it as a garment',
		quantity: 6,
		unitPriceINR: 9200,
		freeOnBill: false,
		purchaseOrderLineId: null,
		notOrdered: false,
		...over,
	}) as PurchaseEntryLine;

describe('a line as billed, in words and as sent (B12)', () => {
	it('words a GST rate on the bill other than our product’s', () => {
		const t = (key: string, params?: Record<string, unknown>) => `${key}:${JSON.stringify(params)}`;
		expect(warningText({ code: 'rate_mismatch', values: { rateOnBill: 12, productRatePct: 5 } }, t, String)).toBe(
			'warn_rate_mismatch:{"bill":12,"product":5}',
		);
	});

	it('reads the description as billed and the reason from a saved line, none as empty', () => {
		expect(lineFromEntry(savedLine())).toMatchObject({
			descriptionOnBill: 'Katan silk saree red',
			differReason: 'Supplier bills it as a garment',
		});
		expect(lineFromEntry(savedLine({ descriptionOnBill: null, differReason: null }))).toMatchObject({
			descriptionOnBill: '',
			differReason: '',
		});
	});

	it('sends them trimmed, and nothing for what is blank or never typed', () => {
		const line = lineFromEntry(savedLine());
		expect(
			lineWrite({ ...line, descriptionOnBill: '  Katan silk saree red ', differReason: ' Billed as a garment ' }),
		).toMatchObject({ descriptionOnBill: 'Katan silk saree red', differReason: 'Billed as a garment' });
		expect(lineWrite({ ...line, descriptionOnBill: '   ', differReason: '' })).toMatchObject({
			descriptionOnBill: null,
			differReason: null,
		});
		const typedNothing = lineFromItem(item(), 6, 9200, 5);
		expect(['descriptionOnBill' in typedNothing, lineWrite(typedNothing)]).toEqual([
			false,
			expect.objectContaining({ descriptionOnBill: null, differReason: null }),
		]);
	});
});

function entryForm() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			EntryForm,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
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
			{ provide: PurchasingGateway, useValue: { orders: vi.fn(() => of({ items: [], total: 0 })) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: AuthStore, useValue: { permissions: signal(['stock.cost', 'setting.index']) } },
		],
	});
	TestBed.overrideComponent(EntryForm, {
		remove: { imports: [LineSearch] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(EntryForm);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	const show = (lines: EntryFormLine[]) => {
		page.lines.set(lines);
		fixture.detectChanges();
	};
	const row = (i: number) => fixture.nativeElement.querySelectorAll('tbody tr')[i] as HTMLElement;
	const box = (i: number, label: string) =>
		row(i).querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
	const type = (input: HTMLInputElement, value: string) => {
		input.value = value;
		input.dispatchEvent(new Event('input'));
		fixture.detectChanges();
	};
	return { fixture, page, show, row, box, type };
}

describe('the entry form’s lines as billed (B12)', () => {
	// The HSN on the bill differs; the price jumps from the last cost (a warning that asks no reason); a plain line.
	const lines = () => [
		{ ...lineFromItem(item(), 6, 9200, 5), key: 'k_hsn', hsnOnBill: '6211' },
		{ ...lineFromItem(item({ variantId: 'v2' }), 2, 12_000, 5), key: 'k_jump' },
		{ ...lineFromItem(item({ variantId: 'v3' }), 1, 8600, 5), key: 'k_plain' },
	];

	it('asks the reason only on a line whose HSN differs from our product', () => {
		const { page, show } = entryForm();
		show(lines());
		expect(
			page
				.warningsByLine()
				.get('k_jump')
				?.map((w) => w.code),
		).toEqual(['price_jump']);
		expect([page.differs('k_hsn'), page.differs('k_jump'), page.differs('k_plain')]).toEqual([true, false, false]);
	});

	it('offers As billed on every line under the rate, and the reason, in red until given, only where it differs', () => {
		const { page, show, row, box, type } = entryForm();
		show(lines());
		const billed = [0, 1, 2].map((i) => box(i, 'pe_as_billed'));
		expect(billed.map((input) => [input?.placeholder, input?.maxLength, input?.value])).toEqual([
			['pe_as_billed', 200, ''],
			['pe_as_billed', 200, ''],
			['pe_as_billed', 200, ''],
		]);
		// Just under the rate on the bill.
		expect(billed[0]?.previousElementSibling?.getAttribute('aria-label')).toBe('gst_rate_on_bill');
		expect([box(1, 'pe_differ_reason'), box(2, 'pe_differ_reason')]).toEqual([null, null]);
		const reason = box(0, 'pe_differ_reason') as HTMLInputElement;
		expect([reason.maxLength, reason.classList.contains('is-invalid')]).toEqual([300, true]);
		type(reason, '   ');
		expect(box(0, 'pe_differ_reason')?.classList.contains('is-invalid')).toBe(true);
		type(reason, 'Supplier bills it as a garment');
		type(billed[0] as HTMLInputElement, 'Katan silk saree red');
		expect(box(0, 'pe_differ_reason')?.classList.contains('is-invalid')).toBe(false);
		expect(page.lines()[0]).toMatchObject({
			descriptionOnBill: 'Katan silk saree red',
			differReason: 'Supplier bills it as a garment',
		});
		expect(row(0).querySelector(`input[aria-label="pe_as_billed"]`)).toBe(billed[0]);
	});

	it('shows a saved line’s description and reason', () => {
		const { show, box } = entryForm();
		show([lineFromEntry(savedLine())]);
		expect([box(0, 'pe_as_billed')?.value, box(0, 'pe_differ_reason')?.value]).toEqual([
			'Katan silk saree red',
			'Supplier bills it as a garment',
		]);
	});
});

describe('a GST rate on the bill other than our product’s (B12)', () => {
	const HEADER: EntryHeader = {
		taxType: 'inter_state',
		itcClaimable: true,
		pricesIncludeGst: false,
		freight: '',
		freightGstRatePct: 0,
		roundOff: '',
		printedTotal: '',
		billDate: '2026-11-10',
		hsnRates: HSN_RATES,
	};
	const SETTINGS = { priceChangeWarnPct: 10, marginFloorPct: 20 };
	// Same HSN on the bill as on our product, and the price as last time: only the rate can differ. The rate the bill
	// should carry is worked out from our product's HSN at the bill's price for a piece (5007, silk: 5% at any price).
	const line = (gstRatePct: number, hsnCode: string | null = '5007', price = 8600): EntryFormLine => ({
		...lineFromItem(item({ hsnCode }), 6, price),
		key: 'k',
		gstRatePct,
		hsnOnBill: hsnCode ?? '',
	});
	const codes = (one: EntryFormLine, header: EntryHeader = HEADER) =>
		previewEntry(header, [one], SETTINGS).warnings.map((w) => [w.code, w.values]);
	const withGst = { ...HEADER, pricesIncludeGst: true };

	it('warns while typing when the bill charges another rate, and not for the same rate, an unknown one or no GST', () => {
		expect(codes(line(12))).toEqual([['rate_mismatch', { rateOnBill: 12, productRatePct: 5 }]]);
		expect([codes(line(5)), codes(line(12, null)), codes(line(0))]).toEqual([[], [], []]);
	});

	it('judges a garment’s rate by the price on the bill, not by what we sell it for', () => {
		// A kurta (6211) bought at 2,000 a piece is 5%; at 3,000 a piece it is 18%, whatever its selling price.
		expect(codes(line(5, '6211', 2000))).toEqual([]);
		expect(codes(line(5, '6211', 3000))).toEqual([['rate_mismatch', { rateOnBill: 5, productRatePct: 18 }]]);
		// The band ends at 2,500 a piece: 2,500 is still 5%, a paisa over is 18%.
		expect([codes(line(5, '6211', 2500)), codes(line(5, '6211', 2500.01))]).toEqual([
			[],
			[['rate_mismatch', { rateOnBill: 5, productRatePct: 18 }]],
		]);
	});

	it('takes the GST out of a price that includes it before judging a garment’s band', () => {
		// 2,400 with 18% in is 2,034 a piece: the band says 5%.
		expect(codes(line(18, '6211', 2400), withGst)).toEqual([
			['rate_mismatch', { rateOnBill: 18, productRatePct: 5 }],
		]);
		// CA B8.11: 2,700 with GST in agrees with neither rate (2,571 at 5%, 2,288 at 18%), so either is accepted.
		expect([codes(line(18, '6211', 2700), withGst), codes(line(5, '6211', 2700), withGst)]).toEqual([[], []]);
		// 2,600 with 5% in is 2,476: 5% is right. 3,000 with 18% in is 2,542: 18% is right.
		expect([codes(line(5, '6211', 2600), withGst), codes(line(18, '6211', 3000), withGst)]).toEqual([[], []]);
	});

	it('asks nothing of a product whose HSN the GST rules don’t place', () => {
		// Cosmetics (3304) and an HSN that isn't four, six or eight digits carry no rate to compare.
		expect([codes(line(18, '3304')), codes(line(12, '62'))]).toEqual([[], []]);
	});

	it('asks the reason on a line whose rate alone differs, in red until given, and not where the rate is ours', () => {
		const { page, show, box, type } = entryForm();
		show([
			{ ...line(12), key: 'k_rate' },
			{ ...line(5), key: 'k_same' },
		]);
		expect([page.differs('k_rate'), page.differs('k_same')]).toEqual([true, false]);
		const reason = box(0, 'pe_differ_reason') as HTMLInputElement;
		expect([reason.classList.contains('is-invalid'), box(1, 'pe_differ_reason')]).toEqual([true, null]);
		type(reason, 'Supplier charges the garment rate');
		expect([box(0, 'pe_differ_reason')?.classList.contains('is-invalid'), page.lines()[0]?.differReason]).toEqual([
			false,
			'Supplier charges the garment rate',
		]);
	});
});

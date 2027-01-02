// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { ExpenseBillFormPage } from './bill-form';

import type { ExpenseBill } from '@saha-textile/contracts';

/** A saved expense bill opened before its supplier is in the picker's list (brief 25 EB1): its saved name is shown. */

const flush = async () => {
	for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const BOSE = {
	id: 'sup_wb',
	shortName: 'Bose',
	legalName: 'Bose Properties',
	gstin: '19AAPFU0939F1ZV',
	stateName: 'West Bengal',
	active: true,
};
const RUBY = {
	id: 'sup_ruby',
	shortName: '',
	legalName: 'Ruby Electricals',
	gstin: null,
	stateName: 'West Bengal',
	active: true,
};
const bill = (over: Partial<ExpenseBill> = {}): ExpenseBill =>
	({
		id: 'eb_1',
		number: null,
		supplierId: 'sup_wb',
		supplierName: 'Bose Properties',
		billNumber: 'BP-77',
		billDate: '2026-11-20',
		locationId: 'loc_b',
		lines: [],
		note: '',
		status: 'draft',
		interState: false,
		taxableINR: 0,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		blockedTaxINR: 0,
		totalINR: 0,
		paidINR: 0,
		voucherId: null,
		postedAt: null,
		postedBy: null,
		createdAt: '2026-11-20T06:00:00.000Z',
		updatedAt: '2026-11-20T06:00:00.000Z',
		version: 1,
		...over,
	}) as ExpenseBill;

const pay = vi.fn((_id: string, _write: unknown) => of({ bill: bill(), voucher: { number: 'PV/26-27/000009' } }));

function mount(options: { id?: string; bill?: ExpenseBill; suppliers?: unknown } = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ExpenseBillFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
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
				useValue: {
					paramMap: of(convertToParamMap(options.id ? { id: options.id } : {})),
					queryParamMap: of(convertToParamMap({})),
					snapshot: { queryParamMap: convertToParamMap({}) },
				},
			},
			{
				provide: ExpenseBillsGateway,
				useValue: {
					// Brief 26 revision 10: an advance held (H3) and the bill's files (H6).
					prepayments: vi.fn(() => of({ advanceHeldINR: 0 })),
					attachments: vi.fn(() => of([])),
					get: vi.fn(() => of(options.bill ?? bill())),
					form: vi.fn(() =>
						of({ locations: [], ledgers: [], currencies: [{ code: 'USD', inrPerUnit: 84.2 }] }),
					),
					paymentVouchers: vi.fn(() => of([])),
					pay: pay,
				},
			},
			{
				provide: PurchasingGateway,
				useValue: {
					suppliers: vi.fn(() =>
						options.suppliers === null ? NEVER : of({ items: options.suppliers ?? [RUBY], total: 1 }),
					),
				},
			},
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of({ groups: [], ledgers: [] })) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: GstReturnsGateway, useValue: { claimedOn: () => of({ claimedIn: null, taxINR: 0 }) } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['accounts.index', 'accounts.edit']) } },
		],
	});
	TestBed.overrideComponent(ExpenseBillFormPage, {
		remove: { imports: [Select2] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(ExpenseBillFormPage);
	return { fixture, page: fixture.componentInstance };
}

describe('the supplier picker on a saved expense bill (EB1)', () => {
	it('shows the bill’s saved supplier name first while that supplier is not in the list yet', async () => {
		const { fixture, page } = mount({ id: 'eb_1' });
		fixture.detectChanges();
		await flush();
		fixture.detectChanges();
		expect(page.supplierOptions()).toEqual([
			{ value: 'sup_wb', label: 'Bose Properties' },
			{ value: 'sup_ruby', label: 'Ruby Electricals' },
		]);
	});

	it('uses the list’s own option once the supplier is in it, and adds none for a supplier with no saved name', async () => {
		const listed = mount({ id: 'eb_1', suppliers: [BOSE, RUBY] });
		listed.fixture.detectChanges();
		await flush();
		// Read before the page has noted the list's suppliers: the row is there, the supplier not yet known.
		expect(listed.page.supplierOptions()).toEqual([
			{ value: 'sup_wb', label: 'Bose' },
			{ value: 'sup_ruby', label: 'Ruby Electricals' },
		]);
		listed.fixture.detectChanges();
		expect(listed.page.supplier()?.id).toBe('sup_wb');
		expect(listed.page.supplierOptions().map((o) => (o as { value: string }).value)).toEqual([
			'sup_wb',
			'sup_ruby',
		]);
		const fresh = mount({ suppliers: [RUBY] });
		fresh.fixture.detectChanges();
		await flush();
		fresh.page.chooseSupplier({ value: 'sup_elsewhere' } as never);
		expect(fresh.page.supplierOptions()).toEqual([{ value: 'sup_ruby', label: 'Ruby Electricals' }]);
	});
});

describe('the bill’s heading line (EB1)', () => {
	it('shows only the status of a bill with no number yet, with no gap before it', async () => {
		const { fixture } = mount({ id: 'eb_1' });
		fixture.detectChanges();
		await flush();
		fixture.detectChanges();
		const heading = fixture.nativeElement.querySelector('h5.mb-1') as HTMLElement;
		expect(heading.textContent?.trim()).toBe('eb_status_draft');
		expect(heading.querySelector('.status-pending')?.classList.contains('ms-2')).toBe(false);
	});
});

/** Brief 26 revision 10, H2: DigitalOcean bills US$ 48.00; at ₹ 84.20 that is ₹ 4,041.60, with IGST under reverse charge. */
const DO = {
	id: 'sup_do',
	shortName: '',
	legalName: 'DigitalOcean LLC',
	gstin: null,
	stateName: 'Outside India · United States',
	active: true,
	abroad: { countryCode: 'US', currency: 'USD' },
};

describe('a bill from a supplier outside India (H2)', () => {
	it('takes the amounts in its currency, fills the day’s rate, and works the rupees and the reverse charge', async () => {
		const { fixture, page } = mount({ suppliers: [DO, RUBY] });
		fixture.detectChanges();
		await flush();
		page.supplierId.set('sup_do');
		fixture.detectChanges();
		page.chooseSupplier({ value: 'sup_do' } as never);
		expect([page.foreign(), page.currency(), page.rate(), page.interState()]).toEqual([true, 'USD', '84.2', true]);
		// The rate is picked: no rate is kept in code (owner lock 12 Dec 2026).
		page.setLine(0, { expenseLedgerId: 'led_software', what: 'Droplets, November', taxable: '48', gstRatePct: 18 });
		expect(page.writeLines()[0]).toMatchObject({ taxableINR: 4_041.6, foreignAmount: 48 });
		expect([page.foreignTotal(), page.totals().totalINR, page.totals().igstINR]).toEqual([48, 4_041.6, 727.49]);
		expect(page.lineTax(0)).toContain('eb_under_reverse_charge');
		expect([page.unregistered(), page.reverseChargeOpen()]).toEqual([false, false]);
		expect(page.write()).toMatchObject({ currency: 'USD', rateINR: 84.2 });
		// A rate typed is kept; none at all keeps the bill from saving.
		page.rate.set('');
		page.fillDayRate();
		expect(page.rate()).toBe('84.2');
		page.rate.set('84.05');
		page.fillDayRate();
		expect(page.rate()).toBe('84.05');
		expect(page.rateReady()).toBe(true);
		// Found in the browser check: a rate with four decimals (the day's rate 83.3333) is read, not refused.
		page.rate.set('83.3333');
		expect(page.writeLines()[0]).toMatchObject({ taxableINR: 4_000, foreignAmount: 48 });
		page.rate.set('x');
		expect(page.writeLines()[0]?.taxableINR).toBe(0);
		expect(page.rateReady()).toBe(false);
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).querySelector('#eb_rate')).not.toBeNull();
	});

	it('opens a saved bill from abroad with its rate and amounts in its currency', async () => {
		const saved = bill({
			supplierId: 'sup_do',
			supplierName: 'DigitalOcean LLC',
			currency: 'USD',
			rateINR: 84.2,
			lines: [
				{
					expenseLedgerId: 'led_software',
					what: 'Droplets',
					sac: '',
					taxableINR: 4_041.6,
					gstRatePct: 18,
					credit: 'claim',
					blockedClause: '',
					foreignAmount: 48,
				},
				{
					expenseLedgerId: 'led_software',
					what: 'Old line',
					sac: '',
					taxableINR: 0,
					gstRatePct: 18,
					credit: 'claim',
					blockedClause: '',
				},
			],
		});
		const { fixture, page } = mount({ id: 'eb_1', bill: saved, suppliers: [DO] });
		fixture.detectChanges();
		await flush();
		expect([page.rate(), page.lines().map((l) => l.taxable)]).toEqual(['84.2', ['48', '0']]);
		// A supplier in India: rupees, no rate, and a supplier without a GSTIN can't charge GST here.
		page.supplierId.set('sup_none');
		expect([page.foreign(), page.rateINR(), page.dayRate(), page.rateReady(), page.foreignTotal()]).toEqual([
			false,
			null,
			null,
			true,
			0,
		]);
	});
});

describe('paying a bill from abroad (H2)', () => {
	const posted = bill({
		id: 'eb_do',
		number: 'EB/26-27/000041',
		status: 'posted',
		supplierId: 'sup_do',
		supplierName: 'DigitalOcean LLC',
		currency: 'USD',
		rateINR: 84.2,
		taxableINR: 4_041.6,
		totalINR: 4_041.6,
		paidINR: 0,
	});

	it('asks the US$ paid and the rupees charged, shows the rate and the gain, and keeps the 15CA record', async () => {
		pay.mockClear();
		const { fixture, page } = mount({ id: 'eb_do', bill: posted, suppliers: [DO] });
		fixture.detectChanges();
		await flush();
		await page.openPay({} as never);
		expect([page.payForeign(), page.foreignPaid(), page.amount()]).toEqual([true, '48', '4041.6']);
		page.amount.set('4034.40');
		page.paidOn.set('2026-12-20');
		expect([page.foreignSettles(), page.chargedRate(), page.exchange()]).toEqual([4_041.6, 84.05, 7.2]);
		// Confirm waits for the answer to the remittance rules; spaces are none.
		expect(page.canConfirm()).toBe(false);
		page.form15caAck.set('  ');
		expect(page.canConfirm()).toBe(false);
		page.form15caAck.set(' 123456789012345 ');
		expect(page.canConfirm()).toBe(true);
		await page.pay(posted);
		expect(pay).toHaveBeenCalledWith(
			'eb_do',
			expect.objectContaining({
				amountINR: 4_034.4,
				tds: null,
				foreignAmount: 48,
				remittance: { form15caAck: '123456789012345', form15cbMediaId: null, notNeeded: false },
			}),
		);
		// No 15CA needed: nothing typed is sent as none.
		page.form15caAck.set('');
		page.remittanceNotNeeded.set(true);
		await page.pay(posted);
		expect(pay.mock.calls.at(-1)?.[1]).toMatchObject({
			remittance: { form15caAck: null, form15cbMediaId: null, notNeeded: true },
		});
		// Rupees that can't be read count as none charged.
		page.foreignPaid.set('48');
		page.amount.set('x');
		expect([page.chargedRate(), page.exchange()]).toEqual([0, 4_041.6]);
		page.amount.set('4034.40');
		// More US$ than is owed, or none, can't be paid; no US$ typed shows no rate.
		page.foreignPaid.set('49');
		expect(page.canConfirm()).toBe(false);
		page.foreignPaid.set('');
		expect([page.canConfirm(), page.chargedRate()]).toEqual([false, null]);
	});

	it('asks for the same answer on a bill in rupees from abroad, by the supplier’s country, and offers no TDS (SA-07)', async () => {
		pay.mockClear();
		const rupees = { ...posted, currency: undefined, rateINR: undefined, supplierAbroad: true } as ExpenseBill;
		// The supplier was renamed since, so the list searched by the bill's name does not hold it: the bill's read says it.
		const { fixture, page } = mount({ id: 'eb_do', bill: rupees });
		fixture.detectChanges();
		await flush();
		await page.openPay({} as never);
		page.paidOn.set('2026-12-20');
		expect([page.payForeign(), page.payAbroad(), page.canConfirm()]).toEqual([false, true, false]);
		page.keep15cb([{ assetId: 'med_15cb', name: '15CB.pdf' }]);
		expect(page.canConfirm()).toBe(true);
		await page.pay(rupees);
		expect(pay.mock.calls[0]?.[1]).toMatchObject({
			amountINR: 4_041.6,
			tds: null,
			remittance: { form15caAck: null, form15cbMediaId: 'med_15cb', notNeeded: false },
		});
		expect(pay.mock.calls[0]?.[1]).not.toHaveProperty('foreignAmount');
	});

	it('pays a bill in rupees to a supplier in India as before, with no foreign amount and nothing asked', async () => {
		pay.mockClear();
		const rupees = { ...posted, currency: undefined, rateINR: undefined } as ExpenseBill;
		const { fixture, page } = mount({ id: 'eb_do', bill: rupees, suppliers: [DO] });
		fixture.detectChanges();
		await flush();
		await page.openPay({} as never);
		expect([page.payForeign(), page.payAbroad(), page.foreignPaid()]).toEqual([false, false, '']);
		await page.pay(rupees);
		expect(pay.mock.calls[0]?.[1]).not.toHaveProperty('foreignAmount');
		expect(pay.mock.calls[0]?.[1]).not.toHaveProperty('remittance');
	});
});

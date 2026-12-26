// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { TdsDeduct } from '@features/accounts/tds-deduct';
import { EntryView } from '@features/purchasing/purchase-entry/entry-view';

import { PayByLawNotice } from './pay-by-law';
import { PaymentPopup, type PayableBill } from './payment-popup';
import { recordSupplierPayment } from './supplier-actions';

/**
 * TDS when paying a supplier (brief 26 B2): offered only with the payee known, on the share of the bill before GST
 * that this payment settles; what reaches the payee is what is left less the TDS, and the bill is settled by both.
 */

const ENTRY: PayableBill = {
	id: 'pe_1',
	number: 'PE/26-27/00031',
	billNumber: 'NWC/2241',
	totalINR: 59_000,
	paidINR: 9_000,
	leftINR: 50_000,
	supplierId: 'sup_1',
	taxableINR: 50_000,
};
const EXPENSE: PayableBill = {
	id: 'eb_1',
	number: 'EB/26-27/000007',
	billNumber: 'BP-77',
	totalINR: 11_800,
	paidINR: 0,
	leftINR: 11_800,
	expenseBillVersion: 4,
	supplierId: 'sup_1',
};
const NO_PAYEE: PayableBill = {
	id: 'pe_2',
	number: 'PE/26-27/00032',
	billNumber: 'X1',
	totalINR: 900,
	paidINR: 0,
	leftINR: 900,
};
const FEES = { key: 'contract', baseINR: 42_372.88, amountINR: 424 };

function popup(bills: readonly PayableBill[], billId: string | null = null) {
	const close = vi.fn();
	const payPurchaseEntry = vi.fn((_id: string, _write: unknown) =>
		of({ entry: { id: 'pe_1' }, voucher: { number: 'PV/26-27/000013' } }),
	);
	const pay = vi.fn((_id: string, _write: unknown) =>
		of({ bill: { id: 'eb_1' }, voucher: { number: 'PV/26-27/000012' } }),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PaymentPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: SelfInvoicesGateway, useValue: { payPurchaseEntry } },
			{ provide: ExpenseBillsGateway, useValue: { pay } },
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of({ groups: [], ledgers: [] })) } },
		],
	});
	TestBed.overrideComponent(PaymentPopup, {
		remove: { imports: [PayByLawNotice, TdsDeduct] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(PaymentPopup);
	fixture.componentInstance.start(bills, billId);
	fixture.detectChanges();
	const block = () => fixture.debugElement.query(By.css('app-tds-deduct'));
	return { fixture, pay: fixture.componentInstance, block, close, payPurchaseEntry, expensePay: pay };
}

describe('TDS in the payment pop-up (B2)', () => {
	it('offers TDS only when the payee is known, on the bill before GST that what is left settles', () => {
		const { fixture, pay, block } = popup([ENTRY, EXPENSE, NO_PAYEE]);
		expect(block().properties).toMatchObject({ supplierId: 'sup_1', day: pay.paidOn(), base: 42_372.88 });
		pay.choose('eb_1');
		fixture.detectChanges();
		// Without the bill before GST, TDS is offered on all that is left.
		expect([pay.tdsBase(), block().properties['base']]).toEqual([11_800, 11_800]);
		pay.choose('pe_2');
		fixture.detectChanges();
		expect(block()).toBeNull();
		expect(popup([]).pay.tdsBase()).toBe(0);
	});

	it('pays what is left less the TDS picked, counting the TDS against what is left, and the whole again without it', () => {
		const { fixture, pay, block } = popup([ENTRY]);
		block().triggerEventHandler('picked', FEES);
		expect([pay.tds(), pay.amount(), pay.amountProblem(), pay.canSave()]).toEqual([FEES, '49576', null, true]);
		pay.amount.set('49577');
		expect([pay.amountProblem(), pay.canSave()]).toEqual(['payment_amount_over', false]);
		block().triggerEventHandler('picked', null);
		fixture.detectChanges();
		expect([pay.tds(), pay.amount(), pay.amountProblem()]).toEqual([null, '50000', null]);
	});

	it('keeps the part of a bill a person typed when the TDS is picked, and forgets it for another bill', () => {
		const { fixture, pay, block } = popup([ENTRY, EXPENSE]);
		const box = fixture.nativeElement.querySelector('#payment_amount') as HTMLInputElement;
		box.value = '20000';
		box.dispatchEvent(new Event('input'));
		block().triggerEventHandler('picked', FEES);
		expect([pay.amount(), pay.amountProblem(), pay.canSave()]).toEqual(['20000', null, true]);
		block().triggerEventHandler('picked', null);
		expect(pay.amount()).toBe('20000');
		// All of it typed by hand leaves no room for the TDS: what reaches the payee is what is left less the TDS.
		pay.setAmount('50000');
		block().triggerEventHandler('picked', FEES);
		expect(pay.amount()).toBe('49576');
		pay.choose('eb_1');
		expect(pay.amount()).toBe('11376');
	});

	it('tells the TDS box which bill it is and how much of it is before GST, credit notes left out', () => {
		// ₹59,000 with ₹5,900 of it credited: ₹9,000 paid and ₹44,100 left.
		const { pay, block } = popup([{ ...ENTRY, leftINR: 44_100 }]);
		expect(block().properties).toMatchObject({ paperId: 'pe_1', paperINR: 45_000, base: 37_372.88 });
		expect([pay.tdsPaper(), popup([]).pay.tdsPaper()]).toEqual([45_000, 0]);
	});

	it('pays nothing while a ticked “Deduct TDS” waits for its section or the server’s answer', async () => {
		const { fixture, pay, block, payPurchaseEntry } = popup([ENTRY]);
		const button = () => fixture.nativeElement.querySelector('.modal-footer .btn-theme') as HTMLButtonElement;
		expect([pay.canSave(), button().disabled]).toEqual([true, false]);
		for (const wait of ['pick', 'answer']) {
			block().triggerEventHandler('asking', wait);
			fixture.detectChanges();
			await pay.save();
			expect([pay.canSave(), button().disabled, payPurchaseEntry.mock.calls]).toEqual([false, true, []]);
		}
		block().triggerEventHandler('asking', null);
		fixture.detectChanges();
		expect([pay.canSave(), button().disabled]).toEqual([true, false]);
	});

	it('takes the TDS off the next bill chosen too, and carries none to a bill whose payee is not known', () => {
		const { pay, block } = popup([ENTRY, EXPENSE, NO_PAYEE]);
		block().triggerEventHandler('picked', FEES);
		pay.choose('eb_1');
		expect([pay.tds(), pay.amount()]).toEqual([FEES, '11376']);
		pay.tdsWait.set('answer');
		pay.choose('pe_2');
		expect([pay.tds(), pay.tdsWait(), pay.amount(), pay.canSave()]).toEqual([null, null, '900', true]);
	});

	it('changes no amount when TDS is picked with no bill chosen', () => {
		const { pay } = popup([]);
		pay.amount.set('120');
		pay.pickTds(FEES);
		expect([pay.tds(), pay.amount()]).toEqual([FEES, '120']);
	});

	it('sends the TDS section and its base with a purchase entry’s payment, or an expense bill’s', async () => {
		const entry = popup([ENTRY]);
		entry.pay.pickTds(FEES);
		await entry.pay.save();
		expect(entry.payPurchaseEntry.mock.calls[0]?.[1]).toMatchObject({
			amountINR: 49_576,
			tds: { key: 'contract', baseINR: 42_372.88 },
			proofAssetId: null,
		});
		expect(entry.close).toHaveBeenCalledWith({ id: 'pe_1' });
		const expense = popup([EXPENSE]);
		expense.pay.pickTds({ key: 'fees', baseINR: 10_000, amountINR: 1_000 });
		await expense.pay.save();
		expect(expense.expensePay.mock.calls[0]?.[1]).toMatchObject({
			amountINR: 10_800,
			tds: { key: 'fees', baseINR: 10_000 },
			version: 4,
		});
	});
});

describe('the payee and the bill before GST, handed to the pop-up (B2)', () => {
	it('from a purchase entry’s page', async () => {
		const start = vi.fn();
		const entry = {
			id: 'pe_31',
			number: 'PE/26-27/00031',
			billNumber: 'NWC/2241',
			supplierId: 'sup_9',
			status: 'posted',
			totals: { totalINR: 59_000, taxableINR: 50_000 },
			paidINR: 0,
			warnings: [],
			acceptedWarnings: [],
		};
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [EntryView, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [
				dayRules(istDay(new Date())).provider,
				provideTanStackQuery(new QueryClient()),
				{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'pe_31' }) } } },
				{ provide: Router, useValue: { navigate: vi.fn() } },
				{
					provide: NgbModal,
					useValue: { open: vi.fn(() => ({ componentInstance: { start }, result: Promise.resolve(null) })) },
				},
				{ provide: GstReturnsGateway, useValue: { claimedOn: () => of({ claimedIn: null, taxINR: 0 }) } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
				{
					provide: PurchasingGateway,
					useValue: {
						entry: vi.fn(() => of(entry)),
						payments: vi.fn(() => of([])),
						returnsForEntry: vi.fn(() => of([])),
						entryActivity: vi.fn(() => of([])),
					},
				},
				{ provide: SelfInvoicesGateway, useValue: { purchaseEntryVouchers: vi.fn(() => of([])) } },
				{ provide: AuthStore, useValue: { permissions: signal([]) } },
			],
		});
		TestBed.overrideComponent(EntryView, { set: { template: '' } });
		const fixture = TestBed.createComponent(EntryView);
		fixture.detectChanges();
		await vi.waitFor(() => expect(fixture.componentInstance.entry()).toBeTruthy());
		await fixture.componentInstance.recordPayment();
		expect(start.mock.calls[0]?.[0]).toEqual([
			expect.objectContaining({ id: 'pe_31', leftINR: 59_000, supplierId: 'sup_9', taxableINR: 50_000 }),
		]);
	});

	it('from a supplier’s page: the payee, what is before GST and what is left after credit notes, on every bill', async () => {
		const started: PayableBill[][] = [];
		await recordSupplierPayment('sup_1', {
			gateway: {
				entries: () =>
					of({
						items: [
							{
								id: 'pe_1',
								number: 'PE/1',
								billNumber: 'B1',
								status: 'posted',
								taxableINR: 400,
								totalINR: 500,
								paidINR: 0,
								leftINR: 500,
								dueOn: '2026-11-01',
							},
						],
						total: 1,
					}),
			} as never,
			expenseBills: {
				list: () =>
					of([
						{
							id: 'eb_1',
							number: 'EB/1',
							billNumber: 'BP-77',
							supplierId: 'sup_1',
							totalINR: 11_800,
							taxableINR: 10_000,
							paidINR: 0,
							creditedINR: 1_180,
							dueOn: '2026-11-10',
							billDate: '2026-11-01',
							version: 2,
						},
					]),
			} as never,
			openings: { list: () => of({ items: [] }) } as never,
			modals: {
				open: () => ({
					componentInstance: { start: (bills: PayableBill[]) => started.push(bills) },
					result: Promise.resolve(null),
				}),
			} as never,
			notifier: { showSuccess: vi.fn(), showError: vi.fn() } as never,
			queryClient: { invalidateQueries: vi.fn() } as never,
			t: (key: string) => key,
		});
		expect(started[0]?.map((bill) => [bill.id, bill.supplierId, bill.taxableINR, bill.leftINR])).toEqual([
			['pe_1', 'sup_1', 400, 500],
			['eb_1', 'sup_1', 10_000, 10_620],
		]);
	});
});

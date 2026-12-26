// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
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
import { TdsGateway } from '@core/accounts/tds.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { ExpenseBillFormPage } from './bill-form';

import type { ExpenseBill, TdsQuoteQuery } from '@saha-textile/contracts';

/**
 * TDS when paying an expense bill (brief 26 B2): worked on the share of the bill before GST that what is owed
 * settles; what reaches the payee is what is owed less the TDS, and the bill is settled by both.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const bill = (over: Partial<ExpenseBill> = {}): ExpenseBill =>
	({
		id: 'eb_1',
		number: 'EB/26-27/000007',
		supplierId: 'sup_wb',
		supplierName: 'Bose Properties',
		billNumber: 'BP-77',
		billDate: '2026-11-20',
		locationId: 'loc_b',
		lines: [],
		note: '',
		status: 'posted',
		interState: false,
		taxableINR: 50_000,
		cgstINR: 4_500,
		sgstINR: 4_500,
		igstINR: 0,
		blockedTaxINR: 0,
		totalINR: 59_000,
		paidINR: 0,
		voucherId: 'jv_1',
		postedAt: null,
		postedBy: null,
		createdAt: '2026-11-20T06:00:00.000Z',
		updatedAt: '2026-11-20T06:00:00.000Z',
		version: 3,
		...over,
	}) as ExpenseBill;
const CHART = {
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
	ledgers: [
		{ id: 'hdfc', name: 'HDFC current', groupId: 'g_bank', active: true },
		{ id: 'sbi', name: 'SBI savings', groupId: 'g_bank', active: true },
	],
};
const RENT = { key: 'rent', name: 'Rent of buildings', code: '194I', ratePercent: 10, limits: [], onExcess: false };

/** The bill's page with its pop-up; null: the bill has not come from the server yet. */
async function payBill(answer: ExpenseBill | null = bill()) {
	const current = answer ?? bill();
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.ebt-test-modal').forEach((node) => node.remove());
	const views: EmbeddedViewRef<unknown>[] = [];
	const tds = {
		choices: vi.fn((_day: string) => of([RENT])),
		quote: vi.fn((query: TdsQuoteQuery) =>
			of({
				applies: true,
				crossed: 'year',
				ratePercent: 10,
				taxedINR: query.baseINR,
				amountINR: Math.round(query.baseINR / 10),
				noPan: false,
				paidThisYearINR: 2_40_000,
				paidThisMonthINR: 0,
			}),
		),
	};
	const pay = vi.fn((_id: string, _write: unknown) =>
		of({ bill: { ...current, paidINR: current.totalINR }, voucher: { number: 'PV/26-27/000012' } }),
	);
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
					paramMap: of(convertToParamMap({ id: 'eb_1' })),
					snapshot: { queryParamMap: convertToParamMap({}) },
				},
			},
			{
				provide: ExpenseBillsGateway,
				useValue: {
					// Brief 26 revision 10: an advance held (H3) and the bill's files (H6).
					prepayments: vi.fn(() => of({ advanceHeldINR: 0 })),
					attachments: vi.fn(() => of([])),
					get: vi.fn(() => (answer ? of(answer) : NEVER)),
					form: vi.fn(() => of({ locations: [], ledgers: [] })),
					paymentVouchers: vi.fn(() => of([])),
					pay,
				},
			},
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of(CHART)) } },
			{ provide: PurchasingGateway, useValue: { suppliers: vi.fn(() => of({ items: [], total: 0 })) } },
			{ provide: TdsGateway, useValue: tds },
			{ provide: GstReturnsGateway, useValue: { claimedOn: () => of({ claimedIn: null, taxINR: 0 }) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(['accounts.index', 'accounts.edit', 'accounts.post', 'purchase.payment']),
				},
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'ebt-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return ref;
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(ExpenseBillFormPage, {
		remove: { imports: [Select2] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(ExpenseBillFormPage);
	fixture.detectChanges();
	await settle(fixture);
	const redraw = async () => {
		for (let i = 0; i < 3; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			views.at(-1)?.detectChanges();
		}
	};
	const modal = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		[...document.querySelectorAll('.ebt-test-modal')].at(-1)?.querySelector(selector) as T | null;
	const openPay = async () => {
		(fixture.nativeElement.querySelector('#eb_pay_open') as HTMLButtonElement).click();
		await settle(fixture);
		await redraw();
	};
	const deduct = async () => {
		modal('#tds_on')?.click();
		await redraw();
		const section = modal<HTMLSelectElement>('#tds_section') as HTMLSelectElement;
		section.value = 'rent';
		section.dispatchEvent(new Event('change'));
		await redraw();
	};
	return { fixture, page: fixture.componentInstance, tds, pay, modal, openPay, deduct, redraw };
}

describe('TDS when paying an expense bill (B2)', () => {
	it('offers TDS on the share of the bill before GST that what is owed settles, for the bill’s supplier', async () => {
		const { page, tds, modal, openPay, deduct } = await payBill(bill({ paidINR: 9_000 }));
		await openPay();
		expect([page.owed(), page.tdsBase()]).toEqual([50_000, 42_372.88]);
		await deduct();
		expect(modal('#tds_base')?.value).toBe('42372.88');
		expect(tds.quote.mock.calls).toEqual([
			[{ key: 'rent', baseINR: 42_372.88, supplierId: 'sup_wb', day: page.paidOn(), paperId: page.id() }],
		]);
		expect(tds.choices.mock.calls).toEqual([[page.paidOn()]]);
	});

	it('pays what is owed less the TDS, counts the TDS towards settling the bill, and sends it with the payment', async () => {
		const { page, pay, openPay, deduct } = await payBill();
		await openPay();
		expect([page.tds(), page.amount()]).toEqual([null, '59000']);
		await deduct();
		expect([page.tds(), page.amount()]).toEqual([{ key: 'rent', baseINR: 50_000, amountINR: 5_000 }, '54000']);
		page.paidFrom.set('hdfc');
		expect([page.canConfirm(), page.settles()]).toEqual([true, true]);
		page.amount.set('54001');
		expect([page.canConfirm(), page.settles()]).toEqual([false, true]);
		page.amount.set('40000');
		expect([page.canConfirm(), page.settles()]).toEqual([true, false]);
		page.amount.set('54000');
		await page.pay(bill());
		expect(pay.mock.calls[0]?.[1]).toMatchObject({
			amountINR: 54_000,
			paidFromLedgerId: 'hdfc',
			version: 3,
			tds: { key: 'rent', baseINR: 50_000 },
		});
	});

	it('keeps the part of the bill a person typed when the TDS is picked, and asks for the whole on the next payment', async () => {
		const { page, modal, openPay, deduct, redraw } = await payBill(bill({ creditedINR: 5_900 }));
		await openPay();
		// Their credit note leaves ₹45,000 of the bill before GST.
		expect([page.amount(), page.tdsPaper(), page.tdsBase()]).toEqual(['53100', 45_000, 45_000]);
		const amount = modal<HTMLInputElement>('#eb_pay_amount') as HTMLInputElement;
		amount.value = '20000';
		amount.dispatchEvent(new Event('input'));
		await deduct();
		await redraw();
		expect([page.amount(), page.canConfirm(), page.settles()]).toEqual(['20000', false, false]);
		page.pickTds(null);
		expect(page.amount()).toBe('20000');
		await openPay();
		expect(page.amount()).toBe('53100');
	});

	it('pays the whole again when the TDS is taken off, and starts each payment without TDS', async () => {
		const { page, modal, openPay, deduct, redraw } = await payBill();
		await openPay();
		await deduct();
		// No section picked: no TDS, and the whole is paid again.
		const section = modal<HTMLSelectElement>('#tds_section') as HTMLSelectElement;
		section.value = '';
		section.dispatchEvent(new Event('change'));
		await redraw();
		expect([page.tds(), page.amount()]).toEqual([null, '59000']);
		// Still ticked: nothing is paid until a section is picked, or the tick is taken off.
		page.paidFrom.set('hdfc');
		expect([page.tdsWait(), page.canConfirm()]).toEqual(['pick', false]);
		modal('#tds_on')?.click();
		expect([page.tdsWait(), page.canConfirm()]).toEqual([null, true]);
		modal('#tds_on')?.click();
		await redraw();
		expect([page.tdsWait(), page.canConfirm()]).toEqual(['pick', false]);
		section.value = 'rent';
		section.dispatchEvent(new Event('change'));
		await redraw();
		expect(page.tds()).not.toBeNull();
		page.tdsWait.set('pick');
		await openPay();
		expect([page.tds(), page.tdsWait(), page.amount()]).toEqual([null, null, '59000']);
	});

	it('takes the whole of what is owed as the base for a bill of nothing', async () => {
		const { page } = await payBill(bill({ totalINR: 0, taxableINR: 0 }));
		expect([page.owed(), page.tdsBase(), page.tdsPaper()]).toEqual([0, 0, 0]);
	});

	it('works on nothing until the bill is read', async () => {
		const { page } = await payBill(null);
		expect([page.owed(), page.tdsBase(), page.tdsPaper()]).toEqual([0, 0, 0]);
	});
});

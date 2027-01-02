// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { ApplicationRef, TemplateRef, signal, type EmbeddedViewRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { TdsGateway } from '@core/accounts/tds.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose } from '@shared/ui/select/select.testing';

import { SelfInvoicePage } from './self-invoice-page';

import type { TdsQuoteQuery } from '@saha-textile/contracts';

/**
 * TDS when paying a self-invoice (brief 26 B2): rent or professional fees, worked on what is owed before GST; what
 * reaches the payee is what is owed less the TDS, and the invoice is settled by both.
 */

const invoice = {
	id: 'si_1',
	number: 'SI/26-27/000002',
	status: 'issued',
	version: 1,
	supplierId: 'sup_bose',
	supplierName: 'Bose Properties',
	rule: { name: 'Rent of the shop', code: '997212', templateCode: 'RS-RCM', templateVersion: 1 },
	forMonth: '2026-11',
	receivedOn: '2026-11-01',
	date: '2026-11-21',
	taxableINR: 60_000,
	taxINR: 10_800,
	paidINR: 0,
	late: false,
	cancelReason: null,
};
const RENT = { key: 'rent', name: 'Rent of buildings', code: '194I', ratePercent: 10, limits: [], onExcess: false };

async function selfInvoice() {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.sit-test-modal').forEach((node) => node.remove());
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
	const pay = vi.fn((_id: string, _write: unknown) => of({ invoice, voucher: { number: 'PV/26-27/000007' } }));
	TestBed.configureTestingModule({
		imports: [
			SelfInvoicePage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'si_1' })) } },
			{
				provide: SelfInvoicesGateway,
				useValue: { get: () => of(invoice), log: () => of([]), paymentVouchers: () => of([]), pay },
			},
			{
				provide: LedgerGateway,
				useValue: {
					chart: vi.fn(() =>
						of({
							groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
							ledgers: [{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true }],
						}),
					),
				},
			},
			{ provide: TdsGateway, useValue: tds },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['purchase.payment', 'accounts.post']) } },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: TemplateRef<unknown>) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'sit-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(SelfInvoicePage);
	fixture.detectChanges();
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(fixture.componentInstance.owed()).toBe(60_000);
	});
	const redraw = async () => {
		for (let i = 0; i < 3; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			views.at(-1)?.detectChanges();
		}
	};
	const modal = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		[...document.querySelectorAll('.sit-test-modal')].at(-1)?.querySelector(selector) as T | null;
	const openPay = async () => {
		(fixture.nativeElement.querySelector('#si_pay_open') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(views.length).toBeGreaterThan(0));
		await redraw();
	};
	const pick = async (key: string) => {
		const section = modal<HTMLElement>('#tds_section') as HTMLElement;
		choose(section, key);
		await redraw();
	};
	return { fixture, page: fixture.componentInstance, tds, pay, modal, openPay, pick, redraw, views };
}

describe('TDS when paying a self-invoice (B2)', () => {
	it('offers TDS on what is owed, for the invoice’s payee on the payment’s day', async () => {
		const { page, tds, modal, openPay, pick, redraw } = await selfInvoice();
		await openPay();
		modal('#tds_on')?.click();
		await redraw();
		expect(modal('#tds_base')?.value).toBe('60000');
		await pick('rent');
		expect(tds.quote.mock.calls).toEqual([
			[{ key: 'rent', baseINR: 60_000, supplierId: 'sup_bose', day: page.paidOn(), paperId: 'si_1' }],
		]);
	});

	it('keeps the part of the rent a person typed when the TDS is picked, and asks for the whole on the next payment', async () => {
		const { page, modal, openPay, pick, redraw } = await selfInvoice();
		await openPay();
		const amount = modal<HTMLInputElement>('#si_pay_amount') as HTMLInputElement;
		amount.value = '20000';
		amount.dispatchEvent(new Event('input'));
		modal('#tds_on')?.click();
		await redraw();
		await pick('rent');
		expect([page.amount(), page.tds()?.amountINR, page.settles()]).toEqual(['20000', 6_000, false]);
		await openPay();
		expect(page.amount()).toBe('60000');
	});

	it('pays nothing while “Deduct TDS” is ticked without a section, and starts the next payment without waiting', async () => {
		const { page, modal, openPay, pick, redraw } = await selfInvoice();
		await openPay();
		expect(modal<HTMLButtonElement>('#si_pay_confirm')?.disabled).toBe(false);
		modal('#tds_on')?.click();
		await redraw();
		expect([page.tdsWait(), modal<HTMLButtonElement>('#si_pay_confirm')?.disabled]).toEqual(['pick', true]);
		expect(modal('#tds_wait')).not.toBeNull();
		await pick('rent');
		expect([page.tdsWait(), modal<HTMLButtonElement>('#si_pay_confirm')?.disabled]).toEqual([null, false]);
		await pick('');
		expect(page.canConfirm()).toBe(false);
		await openPay();
		expect([page.tdsWait(), page.canConfirm()]).toEqual([null, true]);
	});

	it('pays what is owed less the TDS, counts it towards settling, sends it, and starts the next payment without it', async () => {
		const { page, pay, modal, openPay, pick, redraw, views } = await selfInvoice();
		await openPay();
		modal('#tds_on')?.click();
		await redraw();
		await pick('rent');
		expect([page.tds(), page.amount()]).toEqual([{ key: 'rent', baseINR: 60_000, amountINR: 6_000 }, '54000']);
		expect([page.canConfirm(), page.settles()]).toEqual([true, true]);
		page.amount.set('54001');
		expect([page.canConfirm(), page.settles()]).toEqual([false, true]);
		page.amount.set('50000');
		expect([page.canConfirm(), page.settles()]).toEqual([true, false]);
		page.amount.set('54000');
		views.at(-1)?.detectChanges();
		modal<HTMLButtonElement>('#si_pay_confirm')?.click();
		await vi.waitFor(() => expect(pay).toHaveBeenCalled());
		expect(pay.mock.calls[0]).toEqual([
			'si_1',
			expect.objectContaining({ amountINR: 54_000, tds: { key: 'rent', baseINR: 60_000 } }),
		]);
		await pick('');
		expect([page.tds(), page.amount()]).toEqual([null, '60000']);
		await pick('rent');
		await openPay();
		expect([page.tds(), page.amount()]).toEqual([null, '60000']);
	});
});

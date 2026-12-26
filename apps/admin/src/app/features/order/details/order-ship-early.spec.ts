import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderShipEarly } from './order-ship-early';
import { OrderStatusPopup } from './order-status-popup';
import { OrderStockOutNotes } from './order-stock-out-notes';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/** The customer asked for Tuesday 12 May 2026 or later (date rules, QD; the approved picture's own day). */
const order = (over: Record<string, unknown> = {}, history: object[] = []) =>
	({
		order: { id: 'ord_1', orderNumber: 'ST-2605-000188', status: 'processing', revision: 4, lines: [], history },
		payments: [],
		requests: [],
		shipments: [],
		allowedNext: ['packed', 'shipped'].map((to) => ({ to, allowed: true, reason: null, needs: [], tells: [] })),
		shipAfter: { day: '2026-05-12', ahead: true },
		...over,
	}) as unknown as AdminOrderDetail;
const COMMENTED = [{ kind: 'comment', comment: 'Wants it for the wedding' }];

const note = {
	id: 'sn_1',
	number: 'SN/26-27/000001',
	orderId: 'ord_1',
	locationName: 'Barasat warehouse',
	status: 'open',
	rows: [],
	revision: 1,
	ready: false,
	counts: { checked: 0, good: 0, cantGo: 0, of: 0 },
	lastCheck: null,
	mine: true,
};

function setup(lang = 'en') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang, reRenderOnLangChange: true },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{ provide: HttpClient, useValue: { get: () => of([note]) } },
			{ provide: NgbModal, useValue: {} },
			{ provide: NgbActiveModal, useValue: {} },
			{ provide: NotificationService, useValue: {} },
			{ provide: OrdersGateway, useValue: {} },
			{ provide: RefundVouchersGateway, useValue: {} },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: () => ['order.update', 'order.ship', 'order.check'] } },
			{ provide: DateRulesGateway, useValue: { bounds: () => of() } },
		],
	});
}
const words = (element: Element | null) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

function warning(detail: AdminOrderDetail | null, step: 'check' | 'pack' | 'ship', lang = 'en') {
	setup(lang);
	const fixture = TestBed.createComponent(OrderShipEarly);
	fixture.componentRef.setInput('detail', detail);
	fixture.componentRef.setInput('step', step);
	fixture.detectChanges();
	return { fixture, alert: () => (fixture.nativeElement as HTMLElement).querySelector('.alert-warning') };
}

describe('the customer asked to have it shipped later', () => {
	it('is said with the day in bold, and points to a comment only where there is one', () => {
		const { alert } = warning(order({}, COMMENTED), 'ship');
		expect(words(alert())).toBe(
			'The customer asked to ship on or after Tue, 12 May 2026. Ship today only if they agreed; the order’s comment says why.',
		);
		expect(words(alert()?.querySelector('b') ?? null)).toBe('Tue, 12 May 2026.');
		expect(words(warning(order(), 'ship').alert())).toBe(
			'The customer asked to ship on or after Tue, 12 May 2026. Ship today only if they agreed.',
		);
		expect(words(warning(order(), 'pack').alert())).toContain('Pack today only if they agreed.');
		expect(words(warning(order(), 'check').alert())).toContain(
			'The tax invoice is made from this check, so check today only if they agreed.',
		);
	});

	it('is said in Bengali on a Bengali admin, and follows a change of language', () => {
		const { fixture, alert } = warning(order({}, COMMENTED), 'ship');
		TestBed.inject(TranslocoService).setActiveLang('bn');
		fixture.detectChanges();
		expect(words(alert())).toContain('বা তার পরে পাঠাতে বলেছেন।');
		expect(words(alert())).toContain('রাজি হয়ে থাকলে তবেই আজ পাঠান; কারণ অর্ডারের মন্তব্যে আছে।');
	});

	it('says nothing once the day has come, without a day, or before the order is read', () => {
		for (const detail of [
			order({ shipAfter: { day: '2026-05-12', ahead: false } }),
			order({ shipAfter: { day: null, ahead: false } }),
			order({ shipAfter: undefined }),
			null,
		])
			expect(warning(detail, 'ship').alert()).toBeNull();
	});

	it('stands in Update status for Packed and for Shipped, and beside a parcel added later', async () => {
		setup();
		const fixture = TestBed.createComponent(OrderStatusPopup);
		const popup = fixture.componentInstance;
		const said = () => words((fixture.nativeElement as HTMLElement).querySelector('app-order-ship-early'));
		popup.detail.set(order());
		fixture.detectChanges();
		expect(said()).toBe('');
		for (const [to, last] of [
			['packed', 'Pack today only if they agreed.'],
			['shipped', 'Ship today only if they agreed.'],
		] as const) {
			popup.to.set(to);
			fixture.detectChanges();
			expect(said()).toBe(`The customer asked to ship on or after Tue, 12 May 2026. ${last}`);
		}
		popup.to.set(null);
		popup.mode.set('parcel');
		fixture.detectChanges();
		expect(said()).toContain('Ship today only if they agreed.');
	});

	it('stands on an open stock-out note, whose check makes the tax invoice; with invoices off it is packing', async () => {
		for (const [invoicesOff, last] of [
			[false, 'so check today only if they agreed.'],
			[true, 'Pack today only if they agreed.'],
		] as const) {
			setup();
			const fixture = TestBed.createComponent(OrderStockOutNotes);
			fixture.componentRef.setInput('orderId', 'ord_1');
			fixture.componentRef.setInput('order', order());
			fixture.componentRef.setInput('invoicesOff', invoicesOff);
			await expect
				.poll(() => {
					fixture.detectChanges();
					return words((fixture.nativeElement as HTMLElement).querySelector('app-order-ship-early'));
				})
				.toContain(last);
		}
	});
});

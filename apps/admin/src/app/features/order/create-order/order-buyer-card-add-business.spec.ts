import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { CounterGateway } from '@core/counter/counter.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { paperBooks } from '@core/orders/paper-books.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { BusinessFormPopup } from '@features/business/business-form-popup';

import { CounterDesk } from './counter-desk';
import { OrderBuyerCard } from './order-buyer-card';

import type { Business, BusinessBuyerOption } from '@saha-textile/contracts';

/**
 * "+ Add business" on Create order and at the counter (owner, 23 Dec 2026: "save it first. add a business is allowed as
 * a popup by clicking on that button in the same screen without leaving the order screen"): the business form opens in
 * a pop-up; the business saved becomes the buyer with its name, GSTIN and address, and the cart stays.
 */

const NANDINI = {
	id: 'biz_new',
	legalName: 'Nandini Boutique LLP',
	tradeName: 'Nandini Boutique',
	gstin: '19AAAAA0000A1Z5',
	phone: null,
	zone: { id: 'zone_retail', code: 'RETAIL', name: 'Retail' },
	standing: 'active',
	creditLimitINR: 0,
	creditAvailableINR: 0,
	creditDays: 0,
} as unknown as BusinessBuyerOption;
const SAVED = {
	id: 'biz_new',
	legalName: 'Nandini Boutique LLP',
	tradeName: 'Nandini Boutique',
	gstin: '19AAAAA0000A1Z5',
	roles: { customer: { zoneId: 'zone_retail' }, supplier: false },
	active: true,
} as unknown as Business;

function setup(options: { counter?: boolean; render?: boolean; saved?: unknown; found?: unknown } = {}) {
	const modals = {
		open: vi.fn(() => ({
			componentInstance: {},
			result:
				options.saved === undefined ? Promise.reject(new Error('dismissed')) : Promise.resolve(options.saved),
		})),
	};
	const orders = {
		searchCustomers: vi.fn(() => of([])),
		searchBusinesses: vi.fn(() =>
			options.found instanceof Error ? throwError(() => options.found) : of(options.found ?? [NANDINI]),
		),
		currencies: vi.fn(() => of([{ code: 'INR', symbol: '₹', enabled: true, rateFromINR: 1 }])),
		buyerAddresses: vi.fn(() =>
			of([
				{
					id: 'a',
					fullName: 'N',
					line1: '9 Park St',
					city: 'Kolkata',
					postalCode: '700016',
					country: 'IN',
					isDefault: true,
				},
			]),
		),
	};
	const notifier = { showError: vi.fn(), showSuccess: vi.fn(), showWarning: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderBuyerCard,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			CounterDesk,
			{
				provide: CounterGateway,
				useValue: {
					here: () => of({ current: null, stores: [] }),
					quote: () => of({ lines: [], taxableINR: 0, cgstINR: 0, sgstINR: 0, totalINR: 0, problems: [] }),
				},
			},
			{ provide: PaymentMethodsGateway, useValue: {} },
			{ provide: AdminCustomersGateway, useValue: {} },
			{ provide: OrdersGateway, useValue: orders },
			paperBooks().provider,
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(['order.create', 'business.create']) } },
		],
	});
	if (!options.render) TestBed.overrideComponent(OrderBuyerCard, { set: { template: '' } });
	const fixture = TestBed.createComponent(OrderBuyerCard);
	fixture.componentRef.setInput('counter', options.counter ?? true);
	fixture.detectChanges();
	const desk = TestBed.inject(CounterDesk);
	const draft = TestBed.inject(OrderDraftStore);
	return { fixture, card: fixture.componentInstance, desk, draft, orders, modals, notifier };
}

const settle = async () => {
	for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => sessionStorage.clear());

describe('+ Add business in a pop-up', () => {
	it('opens the business form on the same screen and makes the business saved the counter bill’s buyer', async () => {
		const { card, desk, orders, modals } = setup({ saved: SAVED });
		card.setKind('business');
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		await card.newBusiness();
		await settle();
		expect(modals.open).toHaveBeenCalledWith(
			BusinessFormPopup,
			expect.objectContaining({ windowClass: 'theme-modal', ariaLabelledBy: 'business_form_popup_title' }),
		);
		expect(orders.searchBusinesses).toHaveBeenCalledWith('19AAAAA0000A1Z5');
		expect(desk.business()).toEqual(NANDINI);
		expect(desk.address()).toBe('9 Park St, Kolkata, 700016');
		expect(card.selected()).toBe('biz_new');
		// The cart stays.
		expect(desk.lines().length).toBe(1);
	});

	it('makes it the buyer of an online order too, finding one without a GSTIN by its legal name', async () => {
		sessionStorage.clear();
		const { card, draft, orders } = setup({ counter: false, saved: { ...SAVED, gstin: null } });
		card.setKind('business');
		await card.newBusiness();
		expect(orders.searchBusinesses).toHaveBeenCalledWith('Nandini Boutique LLP');
		expect(draft.buyer()).toEqual({ kind: 'business', business: NANDINI });
	});

	it('leaves the bill as it was on Cancel, and says why a business saved can’t go on it', async () => {
		const closed = setup();
		closed.card.setKind('business');
		await closed.card.newBusiness();
		expect(closed.orders.searchBusinesses).not.toHaveBeenCalled();
		expect(closed.desk.business()).toBeNull();
		// "Buys from us" switched off: saved, but not a buyer.
		const supplier = setup({ saved: { ...SAVED, tradeName: '', roles: { customer: null, supplier: true } } });
		await supplier.card.newBusiness();
		expect(supplier.notifier.showWarning).toHaveBeenCalledWith('ord_added_business_not_buyer');
		expect(supplier.orders.searchBusinesses).not.toHaveBeenCalled();
		// Not found as a buyer (or the search failed): staff find it in the Business box.
		const missing = setup({ saved: SAVED, found: [] });
		await missing.card.newBusiness();
		expect(missing.notifier.showWarning).toHaveBeenCalledWith('ord_added_business_find_it');
		expect(missing.desk.business()).toBeNull();
		const failed = setup({ saved: SAVED, found: new Error('down') });
		await failed.card.newBusiness();
		expect(failed.notifier.showWarning).toHaveBeenCalledWith('ord_added_business_find_it');
	});

	it('shows + Add business beside Business, which opens the pop-up', async () => {
		const { fixture, card, modals } = setup({ render: true });
		card.setKind('business');
		fixture.detectChanges();
		const link = (fixture.nativeElement as HTMLElement).querySelector('#order_add_business') as HTMLElement;
		expect(link.getAttribute('target')).toBeNull();
		link.click();
		await settle();
		expect(modals.open).toHaveBeenCalledWith(BusinessFormPopup, expect.anything());
	});
});

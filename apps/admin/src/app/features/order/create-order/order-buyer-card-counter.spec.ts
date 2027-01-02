import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { CounterGateway } from '@core/counter/counter.gateway';
import { GeoGateway } from '@core/geo/geo.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { paperBooks } from '@core/orders/paper-books.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { isOff } from '@shared/ui/select/select.testing';

import { CounterCustomerPopup } from './counter-customer-popup';
import { CounterDesk } from './counter-desk';
import { BILL_BUYER, OrderBuyerCard, WALK_IN } from './order-buyer-card';

import type { BusinessBuyerOption, CustomerBuyerOption } from '@saha-textile/contracts';

/**
 * Order to Invoice brief, picture 12: at the counter, Create order's buyer card holds the counter's buyer: Walk-in
 * customer by default, a past buyer found by phone, "+ Add customer" with phone and name only, a business found by its
 * GSTIN, the currency fixed to rupees, and the address only when the bill needs one.
 */

const SHREYA: CustomerBuyerOption = {
	id: 'cus_1',
	name: 'Shreya Ghosh',
	email: null,
	phone: '+919831122334',
	addressCount: 0,
};
const NANDINI = {
	id: 'biz_1',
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
const GAR = { locationId: 'loc_gar', name: 'Gariahat store', place: 'Kolkata, West Bengal', sheetOpen: true };

function setup(options: { counter?: boolean; render?: boolean; total?: number; added?: unknown } = {}) {
	const modals = {
		open: vi.fn(() => ({
			componentInstance: {},
			result:
				options.added === undefined ? Promise.reject(new Error('dismissed')) : Promise.resolve(options.added),
		})),
	};
	const orders = {
		searchCustomers: vi.fn(() => of([SHREYA])),
		searchBusinesses: vi.fn(() => of([NANDINI])),
		currencies: vi.fn(() =>
			of([
				{ code: 'INR', symbol: '₹', enabled: true, rateFromINR: 1 },
				{ code: 'USD', symbol: '$', enabled: true, rateFromINR: 0.012 },
			]),
		),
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
	const total = options.total ?? 1000;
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
			// Create order provides the desk; here the card and the test share one.
			CounterDesk,
			{
				provide: CounterGateway,
				useValue: {
					here: () => of({ current: 'loc_gar', stores: [GAR] }),
					quote: (write: { lines: unknown[] }) =>
						of({
							lines: write.lines.map(() => ({ lineId: 'x', sku: 'X', problem: null, children: [] })),
							taxableINR: 0,
							cgstINR: 0,
							sgstINR: 0,
							totalINR: total,
							problems: [],
							addressLimitINR: 50_000,
						}),
				},
			},
			{ provide: PaymentMethodsGateway, useValue: {} },
			// The Add customer pop-up (not opened here) is part of the card.
			{ provide: AdminCustomersGateway, useValue: {} },
			// The Add customer pop-up reads the countries we offer as soon as the card is drawn.
			{
				provide: GeoGateway,
				useValue: { countries: () => of({ version: 'v1', countries: [], notOffered: [] }) },
			},
			{ provide: OrdersGateway, useValue: orders },
			paperBooks().provider,
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['cash.count', 'order.create', 'business.create']) },
			},
		],
	});
	if (!options.render) TestBed.overrideComponent(OrderBuyerCard, { set: { template: '' } });
	const fixture = TestBed.createComponent(OrderBuyerCard);
	fixture.componentRef.setInput('counter', options.counter ?? true);
	fixture.detectChanges();
	const desk = TestBed.inject(CounterDesk);
	const draft = TestBed.inject(OrderDraftStore);
	return { fixture, card: fixture.componentInstance, desk, draft, orders, modals };
}

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		TestBed.tick();
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const searched = async (card: OrderBuyerCard, text: string) => {
	vi.useFakeTimers();
	card.search({ search: text } as never);
	await vi.advanceTimersByTimeAsync(400);
	vi.useRealTimers();
};

/** The picker's rows by value (the card makes only options, never groups). */
const values = (card: OrderBuyerCard) => card.options().map((row) => (row as { value: unknown }).value);

afterEach(() => {
	vi.useRealTimers();
	sessionStorage.clear();
});

describe('the buyer card at the counter (picture 12)', () => {
	it('starts on Walk-in customer, in rupees, whatever the online draft holds', () => {
		const { card, draft } = setup();
		draft.setCurrency('USD');
		draft.setBuyerKind('business');
		expect(card.kind()).toBe('person');
		expect(card.currency()).toBe('INR');
		expect(card.selected()).toBe(WALK_IN);
		expect(card.options()).toEqual([{ value: WALK_IN, label: 'counter_walk_in' }]);
		sessionStorage.clear();
		const online = setup({ counter: false });
		online.draft.setCurrency('USD');
		expect(online.card.currency()).toBe('USD');
		expect(online.card.kind()).toBe('person');
	});

	it('finds a past buyer by phone, keeps them shown, and goes back to the walk-in when cleared', async () => {
		const { card, desk, orders } = setup();
		await searched(card, '98311');
		expect(orders.searchCustomers).toHaveBeenCalledWith('98311');
		expect(values(card)).toEqual([WALK_IN, 'cus_1']);
		card.pick({ value: 'cus_1' } as never);
		expect(desk.customer()).toEqual(SHREYA);
		expect(card.selected()).toBe('cus_1');
		expect(values(card)).toEqual(['cus_1', WALK_IN]);
		// Picking the shown buyer again changes nothing; a row no longer found does nothing either.
		card.pick({ value: 'cus_1' } as never);
		card.pick({ value: 'cus_gone' } as never);
		expect(desk.customer()).toEqual(SHREYA);
		card.pick({ value: WALK_IN } as never);
		expect(desk.customer()).toBeNull();
		card.pick({ value: 'cus_1' } as never);
		card.pick({ value: null } as never);
		expect(desk.customer()).toBeNull();
	});

	it('adds a buyer with phone and name only onto the bill, and nothing when the pop-up is closed', async () => {
		const { card, desk, modals } = setup({ added: { name: 'Ritu Agarwal', phone: '9830012345' } });
		await card.newCustomer();
		expect(modals.open).toHaveBeenCalledWith(CounterCustomerPopup, expect.objectContaining({ centered: true }));
		expect(desk.billBuyer()).toEqual({ name: 'Ritu Agarwal', phone: '9830012345' });
		expect(card.selected()).toBe(BILL_BUYER);
		expect(card.options()[0]).toEqual({ value: BILL_BUYER, label: 'Ritu Agarwal · 9830012345' });
		const closed = setup();
		await closed.card.newCustomer();
		expect(closed.desk.billBuyer()).toBeNull();
	});

	it('finds a business by its GSTIN and fills in its name and address; cleared, there is none', async () => {
		const { fixture, card, desk, orders } = setup();
		card.setKind('business');
		expect(desk.kind()).toBe('business');
		expect(card.kind()).toBe('business');
		expect(card.selected()).toBeNull();
		expect(card.options()).toEqual([]);
		await searched(card, '19AAAAA0000A1Z5');
		expect(orders.searchBusinesses).toHaveBeenCalledWith('19AAAAA0000A1Z5');
		card.pick({ value: 'biz_1' } as never);
		await settle(fixture);
		expect(desk.business()).toEqual(NANDINI);
		expect(desk.address()).toBe('9 Park St, Kolkata, 700016');
		expect(card.selected()).toBe('biz_1');
		expect(values(card)[0]).toBe('biz_1');
		card.pick({ value: '' } as never);
		expect(desk.business()).toBeNull();
		card.setKind('person');
		expect(desk.kind()).toBe('person');
	});
});

describe('the buyer card at the counter, as drawn (picture 12)', () => {
	it('shows what the counter does with each control, the currency fixed, and no address under the limit', async () => {
		const { fixture, desk } = setup({ render: true });
		await settle(fixture);
		const el = fixture.nativeElement as HTMLElement;
		const text = el.textContent ?? '';
		expect(text).toContain('counter_business_help');
		expect(text).toContain('counter_customer_help');
		expect(text).toContain('counter_rupees_help');
		expect(isOff(el.querySelector('#order_currency'))).toBe(true);
		expect(el.querySelector('#counter_address')).toBeNull();
		desk.setKind('business');
		await settle(fixture);
		expect(el.textContent).not.toContain('counter_customer_help');
	});

	it('asks for the name and the address when the bill needs them, and says why', async () => {
		const { fixture, desk } = setup({ render: true, total: 60_000 });
		await settle(fixture);
		desk.toggle(true);
		desk.addLine({ productId: 'p_a', variationId: null, soldBy: 'piece', scanned: false });
		await settle(fixture);
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('#counter_name_missing')).not.toBeNull();
		const input = el.querySelector('#counter_address') as HTMLInputElement;
		expect(input.classList).toContain('is-invalid');
		expect(el.textContent).toContain('counter_needs_address_value');
		input.value = '5 Lake Road';
		input.dispatchEvent(new Event('input'));
		await settle(fixture);
		expect(desk.address()).toBe('5 Lake Road');
		desk.setKind('business');
		desk.pickBusiness(NANDINI);
		await settle(fixture);
		expect(el.textContent).toContain('ord_invoices_go_to');
		expect(el.querySelector('#counter_name_missing')).toBeNull();
	});
});

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderCheckout } from './order-checkout';

import type { AdminCheckoutQuote, SavedAddressRow } from '@saha-textile/contracts';

/** Stand-in queries: the quote and the buyer's addresses are set by each test. */
const quote = signal<AdminCheckoutQuote | undefined>(undefined);
const addresses = signal<SavedAddressRow[] | undefined>(undefined);
const refetch = vi.fn();
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) => {
		const key = () => String(options().queryKey[1]);
		return {
			data: () => (key() === 'buyer-addresses' ? addresses() : quote()),
			isPending: () => false,
			isFetching: () => false,
			isError: () => false,
			refetch,
		};
	},
}));
vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectGeoCountryQuery: () => ({ data: () => undefined }),
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const home = {
	id: 'addr_home',
	label: 'Home',
	isDefault: true,
	fullName: 'Kavita Iyer',
	line1: '12 Rash Behari Avenue',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700026',
	country: 'IN',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9831122334' },
} as SavedAddressRow;

/** An order of so much, paid by hand. */
function priced(totalINR: number): AdminCheckoutQuote {
	return {
		currency: 'INR',
		lines: [{ lineId: 'l1', title: 'Silk saree', lineTotal: totalINR, problem: null }],
		coupons: [],
		couponRefusals: [],
		shipping: { chargeINR: 0, charge: 0, zone: 'domestic', trace: [], pieces: [], ruleSets: [], cannotShip: [] },
		totals: { goodsINR: totalINR, couponINR: 0, shippingINR: 0, totalINR, total: totalINR },
		gateway: 'ccavenue',
		warnings: [],
		invoiceAddress: { source: 'billing', needed: false },
		credit: null,
		methodsOff: [],
		linkValidDays: 7,
	} as unknown as AdminCheckoutQuote;
}

const placed = {
	order: { id: 'ord_1', orderNumber: 'ST-2611-000001', currency: 'INR', revision: 0, balance: { dueINR: 0 } },
};

function render(create: () => unknown = () => of(placed)) {
	const gateway = { buyerAddresses: vi.fn(() => of([])), create: vi.fn(create), requestPayment: vi.fn(() => of({})) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			// The API's day in India, for a payment whose card asks none.
			{ provide: DateRulesGateway, useValue: { bounds: () => of({ today: '2026-12-18' }) } },
			{ provide: OrdersGateway, useValue: gateway },
			{ provide: PaymentMethodsGateway, useValue: { choices: () => of({ methods: [] }) } },
			{
				provide: Router,
				useValue: { navigate: vi.fn(async () => true), navigateByUrl: vi.fn(async () => true) },
			},
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: TranslocoService, useValue: { translate: t, getActiveLang: () => 'en' } },
		],
	});
	TestBed.overrideComponent(OrderCheckout, { set: { imports: [], template: '' } });
	const draft = TestBed.inject(OrderDraftStore);
	draft.clear();
	draft.setBuyer({
		kind: 'person',
		customer: { id: 'cus_1', name: 'Kavita Iyer', email: 'k@x.test', phone: null },
	} as never);
	draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
	const fixture = TestBed.createComponent(OrderCheckout);
	// What the date box of a UPI's or a card's payment holds.
	fixture.componentInstance.receivedOn.set('2026-12-18');
	fixture.detectChanges();
	return { page: fixture.componentInstance, draft, gateway, fixture };
}

afterEach(() => {
	quote.set(undefined);
	addresses.set(undefined);
	refetch.mockReset();
	sessionStorage.clear();
});

const issue = (code: string, params: Record<string, unknown> = {}) => ({
	error: { error: { issues: [{ code, params }] } },
});
const totalMoved = (before: number, after: number) =>
	issue('checkout_amount_changed', {
		totalBefore: before,
		totalAfter: after,
		walletTakesBefore: 0,
		walletTakesAfter: 0,
	});

/** A part received by UPI for a ₹5,000 order, then Place order refused with this. */
async function refused(typed: string | null, why: object) {
	addresses.set([home]);
	quote.set(priced(5_000));
	const view = render(() => throwError(() => why));
	const { page, fixture } = view;
	page.method.set('upi');
	page.reference.set('432198765012');
	if (typed !== null) page.typeAmount(typed);
	fixture.detectChanges();
	await page.place();
	// The page still shows the figures of before until the new ones are read.
	fixture.detectChanges();
	return view;
}
const received = (page: OrderCheckout) => (page.payment() as { payment: { amountINR: number } }).payment.amountINR;

describe('admin checkout: the amount received when the order’s figures move', () => {
	it('keeps the part typed as received: a second press never records the whole order as paid', async () => {
		const { page, fixture, gateway } = await refused('2000', totalMoved(5_000, 5_100));
		expect([page.amount(), page.error()]).toEqual(['2000', 'ord_amount_changed(₹5,000|₹5,100)']);
		quote.set(priced(5_100));
		fixture.detectChanges();
		expect([page.amount(), page.cameDown()]).toEqual(['2000', null]);
		await page.place();
		expect(gateway.create).toHaveBeenLastCalledWith(
			expect.objectContaining({
				payment: expect.objectContaining({ payment: expect.objectContaining({ amountINR: 2_000 }) }),
			}),
		);
	});

	it('comes down to what is left when less is left than was typed, and says so', async () => {
		const { page, fixture } = await refused('4900', totalMoved(5_000, 4_500));
		quote.set(priced(4_500));
		fixture.detectChanges();
		expect([page.amount(), page.cameDown()]).toEqual(['4500', { typed: '₹4,900', left: '₹4,500' }]);
		// Typed again, it is the person's own figure.
		page.typeAmount('4000');
		fixture.detectChanges();
		expect([received(page), page.cameDown()]).toEqual([4_000, null]);
	});

	it('nobody typed: the box says the new total, not the one before', async () => {
		const { page, fixture } = await refused(null, totalMoved(5_000, 5_100));
		quote.set(priced(5_100));
		fixture.detectChanges();
		expect([page.amount(), page.cameDown()]).toEqual(['5100', null]);
	});

	it('keeps it too when a coupon was used up or the held money is gone meanwhile', async () => {
		for (const why of [issue('coupon_used_up', { coupon: 'PUJA10', limit: 'buyer' }), issue('held_money_none')]) {
			const { page, fixture } = await refused('2000', why);
			quote.set(priced(5_500));
			fixture.detectChanges();
			expect(page.amount()).toBe('2000');
		}
	});

	it('emptied by hand, it opens at what is left to pay again', async () => {
		addresses.set([home]);
		quote.set(priced(5_000));
		const { page, fixture } = render();
		page.typeAmount('2000');
		fixture.detectChanges();
		expect(page.amount()).toBe('2000');
		page.typeAmount('');
		fixture.detectChanges();
		expect(page.amount()).toBe('5000');
	});
});

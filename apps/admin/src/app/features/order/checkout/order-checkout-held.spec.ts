import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { OrderDraftStore } from '@core/orders/order-draft.store';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderCheckout } from './order-checkout';

import type { AdminCheckoutQuote, AdminOrderCreate, SavedAddressRow } from '@saha-textile/contracts';

/**
 * Checkout with money held on another order (Order to Invoice brief, picture 4; OA-09), the round off row (picture 28),
 * a coupon used up meanwhile, and Add new's address form.
 */

const quote = signal<AdminCheckoutQuote | undefined>(undefined);
const refetch = vi.fn();
let askQuote: () => Promise<unknown> = async () => undefined;
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[]; queryFn: () => Promise<unknown> }) => {
		const isQuote = () => options().queryKey[1] === 'checkout-quote';
		if (isQuote()) askQuote = () => options().queryFn();
		return {
			data: () => (isQuote() ? quote() : [HOME]),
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

const HOME = {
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

function priced(over: Record<string, unknown> = {}, totals: Record<string, unknown> = {}): AdminCheckoutQuote {
	return {
		currency: 'INR',
		lines: [{ lineId: 'l1', title: 'Silk saree', lineTotal: 6_800, problem: null }],
		coupons: [],
		couponRefusals: [],
		shipping: { chargeINR: 0, charge: 0, zone: 'domestic', trace: [], pieces: [], ruleSets: [], cannotShip: [] },
		totals: { goodsINR: 6_800, couponINR: 0, shippingINR: 0, totalINR: 6_800, total: 6_800, ...totals },
		gateway: 'ccavenue',
		warnings: [],
		invoiceAddress: { source: 'billing', needed: false },
		credit: null,
		methodsOff: [],
		linkValidDays: 7,
		wallet: null,
		...over,
	} as unknown as AdminCheckoutQuote;
}
const refusal = (code: string, params: Record<string, unknown> = {}) => ({
	error: { error: { issues: [{ code, params }] } },
});
const KAVITA = {
	kind: 'person',
	customer: { id: 'cus_1', name: 'Kavita Iyer', email: 'k@x.test', phone: null },
} as never;

function render() {
	const gateway = {
		buyerAddresses: vi.fn(() => of([HOME])),
		create: vi.fn((_body: AdminOrderCreate) => of<unknown>({})),
		requestPayment: vi.fn(() => of({})),
		checkoutQuote: vi.fn((_body: AdminOrderCreate) => of<unknown>(priced())),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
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
	draft.startUsingHeld({ orderId: 'ord_a', orderNumber: 'ST-2612-257560' }, KAVITA);
	draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
	const fixture = TestBed.createComponent(OrderCheckout);
	fixture.detectChanges();
	return { page: fixture.componentInstance, draft, gateway, fixture };
}

afterEach(() => {
	quote.set(undefined);
	refetch.mockReset();
	sessionStorage.clear();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe('held money the server refuses (OA-09)', () => {
	it('is let go of when the quote is refused for it, and the page says why, with the order’s number', async () => {
		const { page, draft, gateway } = render();
		expect(page.body()?.heldFrom).toEqual({ orderId: 'ord_a', sameParcel: true });
		page.amount.set('4700');
		const refused = refusal('held_money_none');
		gateway.checkoutQuote.mockReturnValueOnce(throwError(() => refused));
		await expect(askQuote()).rejects.toBe(refused);
		expect(page.heldGone()).toEqual({ key: 'ord_held_gone', number: 'ST-2612-257560' });
		expect([draft.heldFrom(), page.body()?.heldFrom, page.amount()]).toEqual([null, null, '']);
		// The buyer and the cart stay.
		expect([draft.buyer()?.kind, draft.count()]).toEqual(['person', 1]);
	});

	it('stays on the order when a quote fails for another reason', async () => {
		const { page, draft, gateway } = render();
		gateway.checkoutQuote.mockReturnValueOnce(throwError(() => new Error('down')));
		await expect(askQuote()).rejects.toThrow('down');
		expect(page.heldGone()).toBeNull();
		expect(draft.heldFrom()?.orderId).toBe('ord_a');
	});

	it('stops Place order with the reason, and places nothing', async () => {
		quote.set(priced({ held: { orderId: 'ord_a', takesINR: 2_100, toPayINR: 4_700 } }));
		const { page, draft, gateway } = render();
		gateway.create.mockReturnValueOnce(throwError(() => refusal('held_money_other_buyer')));
		await page.place();
		expect(page.error()).toBe('ord_held_other_buyer(ST-2612-257560)');
		expect([draft.heldFrom(), draft.count(), page.busy()]).toEqual([null, 1, false]);
		// Refused once more from a request already on its way: the order's number is still named.
		gateway.create.mockReturnValueOnce(throwError(() => refusal('held_money_none')));
		await page.place();
		expect(page.error()).toBe('ord_held_gone(ST-2612-257560)');
	});

	it('is dropped by staff with the alert’s ×, without a reason to show; a late refusal then has no number', async () => {
		const { page, draft, gateway } = render();
		page.amount.set('4700');
		page.dropHeld();
		expect([draft.heldFrom(), page.heldGone(), page.amount()]).toEqual([null, null, '']);
		gateway.checkoutQuote.mockReturnValueOnce(throwError(() => refusal('held_money_rupees_only')));
		await expect(askQuote()).rejects.toBeDefined();
		expect(page.heldGone()).toEqual({ key: 'ord_held_rupees_only', number: '' });
	});
});

describe('the round off row (picture 28)', () => {
	it('shows the server’s round off of a rupee order, and none on a whole total or another currency', () => {
		const { page } = render();
		expect(page.roundOff()).toBeNull();
		quote.set(priced({}, { roundOffINR: -0.25 }));
		expect(page.roundOff()).toBe('− ₹0.25');
		quote.set(priced({}, { roundOffINR: 0.1 }));
		expect(page.roundOff()).toBe('+₹0.10');
		quote.set(priced());
		expect(page.roundOff()).toBeNull();
		quote.set(priced({ currency: 'USD' }, { roundOffINR: 0.1 }));
		expect(page.roundOff()).toBeNull();
	});
});

describe('a coupon whose last use went to another order', () => {
	it('names the coupon and whose limit it was, and prices the order again', async () => {
		quote.set(priced());
		const { page, draft, gateway } = render();
		gateway.create.mockReturnValueOnce(
			throwError(() => refusal('coupon_used_up', { coupon: 'PUJA10', limit: 'buyer' })),
		);
		await page.place();
		expect(page.error()).toBe('ord_coupon_refused(PUJA10) · ord_coupon_refusal_usedUpForCustomer');
		expect([page.amount(), refetch.mock.calls.length, draft.count()]).toEqual(['', 1, 1]);
		gateway.create.mockReturnValueOnce(
			throwError(() => refusal('coupon_used_up', { coupon: 'PUJA10', limit: 'total' })),
		);
		await page.place();
		expect(page.error()).toBe('ord_coupon_refused(PUJA10) · ord_coupon_refusal_usedUp');
		expect(refetch).toHaveBeenCalledTimes(2);
	});
});

describe('Add new address (ib-off)', () => {
	it('opens the form and brings its name box into view with the cursor in it', () => {
		const name = document.createElement('input');
		name.id = 'delivery_new_name';
		name.scrollIntoView = vi.fn();
		document.body.append(name);
		const frames: FrameRequestCallback[] = [];
		vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => frames.push(frame));
		const { page } = render();
		frames.length = 0;
		page.addNew(page.deliveryPick, 'delivery_new');
		expect(page.deliveryPick()).toEqual({ kind: 'new' });
		while (frames.length) frames.shift()?.(0);
		expect(name.scrollIntoView).toHaveBeenCalled();
		expect(document.activeElement).toBe(name);
	});
});

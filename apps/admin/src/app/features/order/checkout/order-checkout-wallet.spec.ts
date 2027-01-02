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

import { OrderCheckout, amountChanged } from './order-checkout';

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

/** A ₹6,800 order; the wallet is what each test gives. */
function priced(wallet: AdminCheckoutQuote['wallet']): AdminCheckoutQuote {
	return {
		currency: 'INR',
		lines: [{ lineId: 'l1', title: 'Silk saree', lineTotal: 6_800, problem: null }],
		coupons: [],
		couponRefusals: [],
		shipping: { chargeINR: 0, charge: 0, zone: 'domestic', trace: [], pieces: [], ruleSets: [], cannotShip: [] },
		totals: { goodsINR: 6_800, couponINR: 0, shippingINR: 0, totalINR: 6_800, total: 6_800 },
		gateway: 'ccavenue',
		warnings: [],
		invoiceAddress: { source: 'billing', needed: false },
		credit: null,
		methodsOff: [],
		linkValidDays: 7,
		wallet,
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

describe('admin checkout: the customer’s wallet (wallet brief W6, W22)', () => {
	it('has nothing left to pay before the quote comes', () => {
		const { page } = render();
		expect(page.leftToPayINR()).toBe(0);
	});

	it('asks for the usable coupons with the figures to check, so a wallet order is not refused (B11)', async () => {
		addresses.set([home]);
		const { page } = render();
		const start = vi.fn(async () => undefined);
		vi.mocked(TestBed.inject(NgbModal).open).mockReturnValue({
			componentInstance: { start },
			result: Promise.resolve(null),
		} as never);
		await page.openCoupons();
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({ useWallet: true, expected: { total: 0, walletTakes: 0, heldTakes: 0 } }),
		);
	});

	it('names whose wallet it is, takes its share off, and opens a typed amount at what is left', () => {
		addresses.set([home]);
		quote.set(
			priced({
				balanceINR: 3_000,
				takesINR: 3_000,
				takes: 3_000,
				inrPerUnit: null,
				toPay: 3_800,
				heldINR: 0,
				holds: [],
			}),
		);
		const { page, draft, fixture } = render();
		fixture.detectChanges();
		expect(page.wallet()?.balanceINR).toBe(3_000);
		expect(page.walletUsed()?.toPay).toBe(3_800);
		expect(page.walletCovers()).toBe(false);
		expect(page.amount()).toBe('3800');
		// Cash on delivery collects what is left after the wallet, as the summary's "To pay" says, not the total.
		expect(page.leftToPayINR()).toBe(3_800);
		// The payment request asks for the same, and the button names it (picture 28).
		expect(page.placeWords()).toBe('ord_place_request_amount(₹3,800)');
		expect(page.walletOwnerName()).toBe('Kavita Iyer');
		draft.setBuyer({
			kind: 'business',
			business: { id: 'biz_1', tradeName: 'Bose Boutique', legalName: 'Bose Boutique LLP' },
		} as never);
		expect(page.walletOwnerName()).toBe('Bose Boutique');
		draft.setBuyer({
			kind: 'business',
			business: { id: 'biz_1', tradeName: '', legalName: 'Bose Boutique LLP' },
		} as never);
		expect(page.walletOwnerName()).toBe('Bose Boutique LLP');
		draft.setBuyer(null);
		expect(page.walletOwnerName()).toBe('');
	});

	it('sends the tick to the server; the quote carries figures it never checks, and none once unticked', () => {
		addresses.set([home]);
		quote.set(
			priced({ balanceINR: 3_000, takesINR: 0, takes: 0, inrPerUnit: null, toPay: 6_800, heldINR: 0, holds: [] }),
		);
		const { page } = render();
		const quoteBody = () =>
			(page as unknown as { quoteBody: () => { useWallet: boolean; expected: unknown } }).quoteBody();
		expect(page.body()?.useWallet).toBe(true);
		expect(quoteBody().expected).toEqual({ total: 0, walletTakes: 0, heldTakes: 0 });
		page.useWallet.set(false);
		expect(page.body()?.useWallet).toBe(false);
		expect(quoteBody().expected).toBeNull();
		// A balance that takes nothing off adds no Wallet line.
		expect(page.walletUsed()).toBeNull();
		expect(page.walletCovers()).toBe(false);
	});

	it('when the wallet pays it all: nothing to type, “Place order”, and no payment request', async () => {
		addresses.set([home]);
		quote.set(
			priced({
				balanceINR: 9_000,
				takesINR: 6_800,
				takes: 6_800,
				inrPerUnit: null,
				toPay: 0,
				heldINR: 0,
				holds: [],
			}),
		);
		const { page, gateway } = render();
		page.method.set('upi');
		page.reference.set('');
		expect(page.walletCovers()).toBe(true);
		expect(page.canPlace()).toBe(true);
		expect(page.placeWords()).toBe('ord_place_wallet');
		await page.place();
		expect(gateway.create).toHaveBeenCalledWith(
			expect.objectContaining({
				useWallet: true,
				payment: { method: 'paymentLink' },
				expected: { total: 6_800, walletTakes: 6_800, heldTakes: 0 },
			}),
		);
		expect(gateway.requestPayment).not.toHaveBeenCalled();
	});

	it('sends the figures the screen showed, even with no wallet, and keeps the chosen payment', async () => {
		addresses.set([home]);
		quote.set(priced(null));
		const { page, gateway } = render();
		await page.place();
		expect(gateway.create).toHaveBeenCalledWith(
			expect.objectContaining({
				payment: { method: 'paymentLink' },
				expected: { total: 6_800, walletTakes: 0, heldTakes: 0 },
			}),
		);
		// Order to Invoice brief, picture 4: with held money used, its share goes too.
		const held = { orderId: 'ord_a', orderNumber: 'ST-2612-257560', availableINR: 2_100, takesINR: 2_100 };
		quote.set({ ...priced(null), held: { ...held, toPayINR: 4_700, sameParcel: true } });
		const second = render();
		await second.page.place();
		expect(second.gateway.create).toHaveBeenLastCalledWith(
			expect.objectContaining({ expected: { total: 6_800, walletTakes: 0, heldTakes: 2_100 } }),
		);
	});

	it('stops with the new figures when the total or the wallet’s share moved (Q7), and says which', async () => {
		addresses.set([home]);
		quote.set(
			priced({
				balanceINR: 3_000,
				takesINR: 3_000,
				takes: 3_000,
				inrPerUnit: null,
				toPay: 3_800,
				heldINR: 0,
				holds: [],
			}),
		);
		const refusal = (params: Record<string, number>) => () =>
			throwError(() => ({ error: { error: { issues: [{ code: 'checkout_amount_changed', params }] } } }));
		const total = render(
			refusal({ totalBefore: 6_800, totalAfter: 7_000, walletTakesBefore: 3_000, walletTakesAfter: 3_000 }),
		);
		await total.page.place();
		expect(total.page.error()).toBe('ord_amount_changed(₹6,800|₹7,000)');
		expect(total.page.amount()).toBe('');
		expect(refetch).toHaveBeenCalledOnce();

		const share = render(
			refusal({ totalBefore: 6_800, totalAfter: 6_800, walletTakesBefore: 3_000, walletTakesAfter: 2_000 }),
		);
		await share.page.place();
		expect(share.page.error()).toBe('ord_wallet_takes_changed(₹3,000|₹2,000)');

		const other = render(() => throwError(() => ({ status: 0 })));
		await other.page.place();
		expect(other.page.error()).toBe('ord_action_failed');
	});

	it('reads the refusal’s figures only from a checkout_amount_changed refusal', () => {
		expect(amountChanged(null)).toBeNull();
		expect(amountChanged({ status: 0 })).toBeNull();
		expect(amountChanged({ error: { error: { issues: [{ code: 'payment_over_balance' }] } } })).toBeNull();
		expect(amountChanged({ error: { error: { issues: [{ code: 'checkout_amount_changed' }] } } })).toBeNull();
	});
});

describe('admin checkout: using money held on another order (Order to Invoice brief, picture 4)', () => {
	const kavita = {
		kind: 'person',
		customer: { id: 'cus_1', name: 'Kavita Iyer', email: 'k@x.test', phone: null },
	} as never;
	const held = (toPayINR: number) => ({
		orderId: 'ord_a',
		orderNumber: 'ST-2612-257560',
		availableINR: 2_100,
		takesINR: 6_800 - toPayINR,
		toPayINR,
		sameParcel: true,
	});
	const usingHeld = () => {
		const view = render();
		view.draft.startUsingHeld({ orderId: 'ord_a', orderNumber: 'ST-2612-257560' }, kavita);
		view.draft.add({ productId: 'p1', variationId: null, quantity: 1, soldBy: 'piece' });
		return view;
	};

	it('sends the held money’s order and the same-parcel tick, and asks for the figures again', () => {
		addresses.set([home]);
		quote.set({ ...priced(null), held: held(4_700) });
		const { page } = usingHeld();
		const quoteBody = () => (page as unknown as { quoteBody: () => { expected: unknown } }).quoteBody();
		expect(page.body()?.heldFrom).toEqual({ orderId: 'ord_a', sameParcel: true });
		expect(quoteBody().expected).toEqual({ total: 0, walletTakes: 0, heldTakes: 0 });
		page.sameParcel.set(false);
		expect(page.body()?.heldFrom).toEqual({ orderId: 'ord_a', sameParcel: false });
		expect(page.held()?.toPayINR).toBe(4_700);
		// Cash on delivery collects, and a typed amount opens at, what is left after the held money.
		expect([page.leftToPayINR(), page.amount()]).toEqual([4_700, '4700']);
		// "Place order and request ₹4,700" with the link; another way keeps its own words.
		expect([page.paidAhead(), page.placeWords()]).toEqual([false, 'ord_place_request_amount(₹4,700)']);
		page.method.set('cashOnDelivery');
		expect(page.placeWords()).toBe('ord_place_cashOnDelivery');
	});

	it('places an order the held money pays in full with no payment typed and no request', async () => {
		addresses.set([home]);
		quote.set({ ...priced(null), held: held(0) });
		const { page, gateway } = usingHeld();
		page.method.set('upi');
		expect([page.paidAhead(), page.canPlace(), page.placeWords()]).toEqual([true, true, 'ord_place_wallet']);
		await page.place();
		expect(gateway.create).toHaveBeenCalledWith(
			expect.objectContaining({
				heldFrom: { orderId: 'ord_a', sameParcel: true },
				payment: { method: 'paymentLink' },
				expected: { total: 6_800, walletTakes: 0, heldTakes: 6_800 },
			}),
		);
		expect(gateway.requestPayment).not.toHaveBeenCalled();
	});
});

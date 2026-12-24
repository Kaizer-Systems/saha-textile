import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';

import { Checkout, refusalParams } from './checkout';

interface Options {
	queryKey: unknown[];
}
const quoteData = signal<unknown>(undefined);
/** The quote read again: as it is on screen, unless a case answers otherwise. */
const refetchQuote = vi.fn(async () => ({ isError: false, data: quoteData() }));

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => Options) => {
		const name = String(options().queryKey[1]);
		if (name === 'quote')
			return {
				data: quoteData,
				isError: () => false,
				error: () => null,
				isPlaceholderData: () => false,
				refetch: refetchQuote,
			};
		return { data: signal(undefined), refetch: vi.fn() };
	},
}));
vi.mock('@core/geo/geo.gateway', () => ({ injectGeoCountryQuery: () => ({ data: () => null }) }));
vi.mock('@core/checkout/checkout.gateway', async (original) => ({
	...(await original<typeof import('@core/checkout/checkout.gateway')>()),
	followHandoff: vi.fn(),
}));

const cartFacade = { cartItems$: NEVER, deleteCart: vi.fn(), getCartItems: vi.fn() };

const t = (key: string, params?: Record<string, unknown>) =>
	params ? `${key}(${Object.values(params).join(',')})` : key;

const render = ({ template = '', place = vi.fn(() => of({ handoff: { kind: 'redirect', url: 'x' } })) } = {}) => {
	const open = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			{ provide: NgbModal, useValue: { open } },
			{ provide: TranslocoService, useValue: { selectTranslate: () => of(''), translate: t } },
			{ provide: CheckoutGateway, useValue: { place, quote: vi.fn(), cart: vi.fn(), currencies: vi.fn() } },
			{
				provide: AccountStore,
				useValue: { user: () => ({ address: [{ address_id: 'adr_home', is_default: true }] }) },
			},
			{ provide: SettingStore, useValue: { selectedCurrency: () => ({ code: 'GBP' }), setCurrency: vi.fn() } },
			{ provide: CartFacade, useValue: cartFacade },
		],
	});
	TestBed.overrideComponent(Checkout, { set: { imports: [], template } });
	const fixture = TestBed.createComponent(Checkout);
	fixture.detectChanges();
	return { page: fixture.componentInstance, place, open };
};

/** A refusal as the API answers it: the domain code and its figures in the envelope's issues. */
const refusal = (code: string, params: Record<string, unknown> = {}) =>
	new HttpErrorResponse({
		status: 409,
		error: { error: { code: 'conflict', message: '', issues: [{ path: 'request', message: '', code, params }] } },
	});

/** £320.75 order; the wallet's ₹5,000 takes £47.17 off at ₹106 a pound. */
const quote = (over: Record<string, unknown> = {}) => ({
	currency: 'GBP',
	lines: [],
	shipping: { reason: [] },
	coupons: [],
	totals: { total: 320.75, totalINR: 34_000 },
	payBlocked: null,
	seen: 'seen_1',
	wallet: { balanceINR: 5_000, takesINR: 5_000, takes: 47.17, inrPerUnit: 106, toPay: 273.58, heldINR: 0, holds: [] },
	...over,
});

afterEach(() => {
	quoteData.set(undefined);
	refetchQuote.mockClear();
});

describe('Shop checkout: the wallet step (wallet brief W1–W5)', () => {
	it('starts ticked and prices the wallet in; unticking keeps the balance and the whole total', () => {
		const { page } = render();
		expect(page.toPay()).toBe(0);
		expect(page.request()?.useWallet).toBe(true);
		quoteData.set(quote());
		expect(page.walletUsed()).toBe(true);
		expect(page.toPay()).toBe(273.58);
		expect(page.walletLeftINR()).toBe(0);
		expect(page.payWords()).toBe('chk_pay_paypal(£273.58)');
		page.useWallet.set(false);
		expect(page.request()?.useWallet).toBe(false);
		expect(page.walletUsed()).toBe(false);
		expect(page.toPay()).toBe(320.75);
		expect(page.walletLeftINR()).toBe(0);
	});

	it('says what stays in the wallet, and offers Place order when the wallet covers it all (W2)', () => {
		const { page } = render();
		quoteData.set(
			quote({
				currency: 'INR',
				totals: { total: 34_000, totalINR: 34_000 },
				wallet: {
					balanceINR: 36_400,
					takesINR: 34_000,
					takes: 34_000,
					inrPerUnit: null,
					toPay: 0,
					heldINR: 0,
					holds: [],
				},
			}),
		);
		expect(page.walletLeftINR()).toBe(2_400);
		expect(page.payWords()).toBe('chk_place_order');
	});

	it('shows no step when the shopper has nothing in the wallet', () => {
		const { page } = render();
		quoteData.set(quote({ wallet: null }));
		expect(page.wallet()).toBeNull();
		expect(page.walletUsed()).toBe(false);
		expect(page.toPay()).toBe(320.75);
	});

	it('writes one unit and our rate the way the conversion line reads', () => {
		const { page } = render();
		quoteData.set(quote());
		expect(page.oneUnit()).toBe('£1');
		expect(page.rateWords(106)).toBe('₹106.00');
		expect(page.rateWords(null)).toBe('₹0.00');
	});

	it('picks the words after the rest to pay, which start with the comma', () => {
		const { page } = render();
		expect([page.restTail('INR'), page.restTail('USD')]).toEqual(['chk_pay_rest_inr', 'chk_pay_rest_paypal']);
	});

	it('sends what the screen showed with Pay, with the wallet or in another currency (W5, Q7)', async () => {
		const { page, place } = render();
		quoteData.set(quote());
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({ useWallet: true, expected: { total: 320.75, walletTakes: 47.17 } }),
		);
		place.mockClear();
		quoteData.set(quote({ currency: 'INR', wallet: null, totals: { total: 1_000, totalINR: 1_000 } }));
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({ useWallet: false, expected: { total: 1_000, walletTakes: 0 }, seen: 'seen_1' }),
		);
		place.mockClear();
		quoteData.set(quote({ wallet: null }));
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({ useWallet: false, expected: { total: 320.75, walletTakes: 0 } }),
		);
	});

	it('when our rate moved, charges nothing, takes the new figures and opens the popup (W5)', async () => {
		const figures = { inrPerUnitAfter: 107.1, walletTakesBefore: 47.17, walletTakesAfter: 46.69 };
		const place = vi.fn(() => throwError(() => refusal('checkout_amount_changed', figures)));
		const { page, open } = render({ template: '<ng-template #rateChanged></ng-template>', place });
		quoteData.set(quote());
		// The re-read answers the new figures before the page's own ones change: the popup takes the re-read's.
		const after = { balanceINR: 5_000, takesINR: 5_000, takes: 46.69, inrPerUnit: 107.1, toPay: 274.06 };
		// The same rupees, and another amount in pounds: only our rate moved.
		const moved = { totals: { total: 317.46, totalINR: 34_000 }, wallet: { ...after, heldINR: 0, holds: [] } };
		refetchQuote.mockResolvedValueOnce({ isError: false, data: quote(moved) });
		await page.pay();
		expect(refetchQuote).toHaveBeenCalled();
		expect(page.rateChange()).toEqual({
			rateOnly: true,
			rateBefore: 106,
			rateAfter: 107.1,
			takesBefore: 47.17,
			takesAfter: 46.69,
			takesINR: 5_000,
			toPay: 274.06,
		});
		expect(open).toHaveBeenCalledOnce();
		expect(page.error()).toBeNull();
		// Unticked, the new total is what is left to pay.
		page.useWallet.set(false);
		refetchQuote.mockResolvedValueOnce({
			isError: false,
			data: quote({ totals: { total: 321.4, totalINR: 34_000 } }),
		});
		await page.pay();
		expect(page.rateChange()?.toPay).toBe(321.4);
	});

	it('fills a rate change with zeros when the refusal or the quote lacks a figure, and opens nothing without its popup', async () => {
		const place = vi.fn(() => throwError(() => refusal('checkout_amount_changed')));
		const { page, open } = render({ place });
		quoteData.set(quote({ wallet: null }));
		await page.pay();
		expect(page.rateChange()).toEqual({
			rateOnly: false,
			rateBefore: 0,
			rateAfter: 0,
			takesBefore: 0,
			takesAfter: 0,
			takesINR: 0,
			toPay: 320.75,
		});
		expect(open).not.toHaveBeenCalled();
	});

	it('greys the step and names the dispute when one holds it all, and names the rest when it holds part (W23)', () => {
		const { page } = render();
		quoteData.set(quote());
		expect(page.walletHold()).toBeNull();
		quoteData.set(quote({ wallet: null }));
		expect(page.walletHold()).toBeNull();
		const hold = { orderNumber: 'ST-2611-881068', amountINR: 4_680, since: 'x' };
		quoteData.set(
			quote({
				wallet: {
					balanceINR: 0,
					takesINR: 0,
					takes: 0,
					inrPerUnit: 106,
					toPay: 320.75,
					heldINR: 4_680,
					holds: [hold],
				},
			}),
		);
		expect(page.walletHold()).toEqual({
			all: true,
			key: 'chk_wallet_held_all',
			params: { amount: '₹4,680', order: 'ST-2611-881068' },
		});
		expect(page.walletUsed()).toBe(false);
		quoteData.set(
			quote({
				wallet: {
					balanceINR: 1_000,
					takesINR: 1_000,
					takes: 9.43,
					inrPerUnit: 106,
					toPay: 311.32,
					heldINR: 500,
					holds: [],
				},
			}),
		);
		expect(page.walletHold()).toEqual({
			all: false,
			key: 'chk_wallet_held_part_no_order',
			params: { amount: '₹500', order: '' },
		});
	});

	it('goes to the paid view when the wallet paid it all, with no gateway step (W2)', async () => {
		const place = vi.fn(() => of({ orderId: 'o9', orderNumber: 'ST-2611-582543', handoff: { kind: 'none' } }));
		const { page } = render({ place: place as never });
		const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
		quoteData.set(quote({ currency: 'INR', totals: { total: 1_850, totalINR: 1_850 } }));
		await page.pay();
		expect(navigate).toHaveBeenCalledWith(['/checkout/payment-return'], {
			replaceUrl: true,
			state: { walletPaid: { orderId: 'o9', orderNumber: 'ST-2611-582543' } },
		});
		expect(cartFacade.getCartItems).toHaveBeenCalledOnce();
		expect(page.error()).toBeNull();
	});

	it('reads a refusal’s figures, or none', () => {
		expect(refusalParams({ error: { error: { issues: [{ params: { a: 1 } }] } } })).toEqual({ a: 1 });
		expect(refusalParams({ error: { error: { issues: [] } } })).toEqual({});
		expect(refusalParams(null)).toEqual({});
	});
});

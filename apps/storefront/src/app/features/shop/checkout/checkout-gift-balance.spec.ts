import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';

import { Checkout } from './checkout';

const quoteData = signal<unknown>(undefined);
/** The quote read again: as it is on screen, unless a case answers otherwise. */
const refetchQuote = vi.fn(async () => ({ isError: false, data: quoteData() }));

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) => {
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

const t = (key: string, params?: Record<string, unknown>) =>
	params ? `${key}(${Object.values(params).join(',')})` : key;

const render = (place = vi.fn(() => of({ handoff: { kind: 'redirect', url: 'x' } }))) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: TranslocoService, useValue: { selectTranslate: () => of(''), translate: t } },
			{ provide: CheckoutGateway, useValue: { place, quote: vi.fn(), cart: vi.fn(), currencies: vi.fn() } },
			{
				provide: AccountStore,
				useValue: { user: () => ({ address: [{ address_id: 'adr_home', is_default: true }] }) },
			},
			{ provide: SettingStore, useValue: { selectedCurrency: () => ({ code: 'INR' }), setCurrency: vi.fn() } },
			{ provide: CartFacade, useValue: { cartItems$: NEVER, deleteCart: vi.fn(), getCartItems: vi.fn() } },
		],
	});
	TestBed.overrideComponent(Checkout, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Checkout);
	fixture.detectChanges();
	return { page: fixture.componentInstance, place };
};

/** A refusal as the API answers it: the domain code and its figures in the envelope's issues. */
const refusal = (code: string, params: Record<string, unknown> = {}) =>
	new HttpErrorResponse({
		status: 409,
		error: { error: { code: 'conflict', message: '', issues: [{ path: 'request', message: '', code, params }] } },
	});

const GIFT = {
	balanceINR: 3200,
	takesINR: 3200,
	takes: 3200,
	draws: [
		{ lotId: 'l1', last4: '7Q4R', kind: 'loaded', orderNumber: null, amountINR: 3200, expiresOn: '2027-01-10' },
	],
	blocked: null,
};

/** ₹5,945 order: the gift cards take ₹3,200, the wallet ₹500, ₹2,245 to pay. */
const quote = (over: Record<string, unknown> = {}) => ({
	currency: 'INR',
	lines: [],
	shipping: { reason: [] },
	coupons: [],
	totals: { total: 5945, totalINR: 5945 },
	payBlocked: null,
	seen: 'seen_1',
	wallet: { balanceINR: 500, takesINR: 500, takes: 500, inrPerUnit: null, toPay: 2245, heldINR: 0, holds: [] },
	giftCards: GIFT,
	...over,
});

afterEach(() => {
	quoteData.set(undefined);
	refetchQuote.mockClear();
});

describe('Shop checkout: gift cards before the wallet (gift cards brief S3)', () => {
	it('asks for the balance by default, and takes it off first', () => {
		const { page } = render();
		expect(page.request()).toMatchObject({ useGiftCards: true, useWallet: true });
		quoteData.set(quote());
		expect(page.giftUsed()).toBe(true);
		expect(page.balancesUsed()).toBe(true);
		expect(page.toPay()).toBe(2245);
		page.useWallet.set(false);
		expect(page.toPay()).toBe(2745);
		quoteData.set(quote({ wallet: null }));
		expect(page.toPay()).toBe(2745);
		page.useGiftCards.set(false);
		expect(page.giftUsed()).toBe(false);
		expect(page.toPay()).toBe(5945);
		expect(page.request()).toMatchObject({ useGiftCards: false });
	});

	it('uses no balance with a gift card in the bag, or none to use', () => {
		const { page } = render();
		quoteData.set(quote({ wallet: null, giftCards: { ...GIFT, blocked: 'giftCardInBag', takesINR: 0, takes: 0 } }));
		expect(page.giftUsed()).toBe(false);
		expect(page.toPay()).toBe(5945);
		quoteData.set(quote({ wallet: null, giftCards: null }));
		expect(page.gift()).toBeNull();
		expect(page.giftUsed()).toBe(false);
		quoteData.set(quote({ wallet: null, giftCards: { ...GIFT, takesINR: 0, takes: 0 } }));
		expect(page.giftUsed()).toBe(false);
		expect(page.balancesUsed()).toBe(false);
	});

	it('offers Place order when the gift cards cover it all', () => {
		const { page } = render();
		quoteData.set(quote({ wallet: null, giftCards: { ...GIFT, takesINR: 5945, takes: 5945 } }));
		expect(page.toPay()).toBe(0);
		expect(page.payWords()).toBe('chk_place_order');
		expect(page.rupees2(500)).toBe('₹500.00');
	});

	it('sends the gift cards’ figure with Pay, and only when it is used', async () => {
		const { page, place } = render();
		quoteData.set(quote({ wallet: null }));
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({
				useGiftCards: true,
				useWallet: false,
				expected: { total: 5945, walletTakes: 0, giftCardTakes: 3200 },
			}),
		);
		place.mockClear();
		page.useGiftCards.set(false);
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({ useGiftCards: false, expected: { total: 5945, walletTakes: 0 } }),
		);
		place.mockClear();
		page.useGiftCards.set(true);
		quoteData.set(quote());
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({ expected: { total: 5945, walletTakes: 500, giftCardTakes: 3200 } }),
		);
	});

	it('when the balance was spent elsewhere, charges nothing and shows it as it is now', async () => {
		const place = vi.fn(() => throwError(() => refusal('gift_card_balance_changed')));
		const { page } = render(place as never);
		quoteData.set(quote());
		await page.pay();
		expect(page.payProblem()).toBe('chk_gc_balance_changed');
		expect(page.payOff()).toBeNull();
		expect(refetchQuote).toHaveBeenCalledOnce();
		expect(page.busy()).toBe(false);
	});

	it('takes the gift cards off the new total when our rate moved without the wallet', async () => {
		const place = vi.fn(() => throwError(() => refusal('checkout_amount_changed')));
		const { page } = render(place as never);
		quoteData.set(quote({ wallet: null }));
		refetchQuote.mockResolvedValueOnce({
			isError: false,
			data: quote({ wallet: null, totals: { total: 6000, totalINR: 6000 } }),
		});
		await page.pay();
		expect(page.rateChange()?.toPay).toBe(2800);
		refetchQuote.mockResolvedValueOnce({
			isError: false,
			data: quote({ wallet: null, giftCards: { ...GIFT, blocked: 'giftCardInBag' } }),
		});
		await page.pay();
		expect(page.rateChange()?.toPay).toBe(5945);
		page.useGiftCards.set(false);
		refetchQuote.mockResolvedValueOnce({ isError: false, data: quote({ wallet: null }) });
		await page.pay();
		expect(page.rateChange()?.toPay).toBe(5945);
	});
});

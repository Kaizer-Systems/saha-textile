import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { BehaviorSubject, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';
import { ADDRESS_SENTENCES, refusedCall, spoken } from '@shared/util/said-refusals.testing';

import { Checkout } from './checkout';

/**
 * What the page does when Pay is refused, on its real template: it reads the bag and the price again, the reason shows on
 * the line or the block it belongs to, and Pay is off until it is dealt with. "Please try again" is only for a payment that
 * could not start. With no answer the page says so. A balance that pays part of the order is said to be still theirs.
 */

const quoteData = signal<unknown>(undefined);
const quoteError = signal<unknown>(null);
const cartData = signal<unknown>(undefined);
const bag$ = new BehaviorSubject<unknown[]>([]);
/** The server's next answer to the price: a quote, or an error. */
let next: { quote?: unknown; error?: unknown } = {};
const refetchQuote = vi.fn(async () => {
	if (next.quote) quoteData.set(next.quote);
	quoteError.set(next.error ?? null);
	return { data: quoteData(), isError: !!next.error, error: next.error ?? null };
});
const refetchCart = vi.fn();

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) => {
		const name = options().queryKey[1];
		if (name === 'quote')
			return {
				data: quoteData,
				isError: () => !!quoteError(),
				error: quoteError,
				isPlaceholderData: () => false,
				refetch: refetchQuote,
			};
		return name === 'cart' ? { data: cartData, refetch: refetchCart } : { data: signal([]) };
	},
}));
vi.mock('@core/geo/geo.gateway', () => ({ injectGeoCountryQuery: () => ({ data: () => null }) }));

const failed = (status: number, code?: string, params: Record<string, unknown> = {}) =>
	new HttpErrorResponse({
		status,
		error: {
			error: {
				code: 'refused',
				message: '',
				issues: code ? [{ path: 'request', message: '', code, params }] : [],
			},
		},
	});

const line = (over: Record<string, unknown> = {}) => ({
	lineId: 'l1',
	title: 'Red Banarasi',
	quantity: 2,
	unitPrice: 10_200,
	lineTotal: 20_400,
	couponAmount: 0,
	problem: null,
	available: 2,
	cannotShipReason: null,
	giftCard: null,
	...over,
});
const quote = (over: Record<string, unknown> = {}) => ({
	currency: 'INR',
	lines: [line()],
	shipping: { charge: 0, chargeINR: 0, zone: 'domestic', reason: [] },
	coupons: [],
	couponRefusals: [],
	totals: { goods: 20_400, coupon: 0, shipping: 0, total: 20_400, totalINR: 20_400 },
	showAddressInIndia: false,
	notes: [],
	currencyPicker: null,
	payBlocked: null,
	wallet: null,
	giftCards: null,
	seen: 'seen_1',
	...over,
});
const inBag = (quantity: number) => [{ id: 'l1', variation_id: null, quantity, sub_total: quantity * 10_200 }];
const ADDRESS = {
	title: 'Home',
	street: '12 Jessore Rd',
	city: 'Barasat',
	state: { name: 'West Bengal' },
	country: { name: 'India', iso_3166_2: 'IN' },
};

const render = (refusal: unknown) => {
	const place = vi.fn(() => throwError(() => refusal));
	const open = vi.fn();
	const getCartItems = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Checkout,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			{ provide: NgbModal, useValue: { open } },
			{ provide: CheckoutGateway, useValue: { place } },
			{
				provide: AccountStore,
				useValue: {
					user: () => ({
						address: [
							{ ...ADDRESS, address_id: 'adr_home', is_default: true },
							{ ...ADDRESS, address_id: 'adr_work', is_default: false },
						],
					}),
				},
			},
			{ provide: SettingStore, useValue: { selectedCurrency: () => ({ code: 'INR' }), setCurrency: vi.fn() } },
			{ provide: CartFacade, useValue: { cartItems$: bag$, deleteCart: vi.fn(), getCartItems } },
		],
	});
	const transloco = TestBed.inject(TranslocoService);
	vi.spyOn(transloco, 'translate').mockImplementation(((key: string, params: Record<string, unknown> = {}) =>
		[key, ...Object.values(params).filter((value) => value !== undefined && value !== '')].join(' ')) as never);
	const fixture = TestBed.createComponent(Checkout);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	/** What the shopper sees: Pay's words, whether it can be pressed, the line above it, and the marks under the lines. */
	const seen = () => {
		fixture.detectChanges();
		const pay = root.querySelector('.pos-detail-card button.proceed-btn, button.proceed-btn') as HTMLButtonElement;
		return {
			pay: pay.textContent?.trim(),
			on: !pay.disabled,
			above: pay.previousElementSibling?.matches('p.text-danger')
				? pay.previousElementSibling.textContent?.trim()
				: null,
			marks: [...root.querySelectorAll('.cart-listing p.text-danger')].map((p) =>
				p.textContent?.replace(/\s+/g, ' ').trim(),
			),
		};
	};
	return { page: fixture.componentInstance, place, open, getCartItems, seen };
};
const PAY = 'chk_pay_amount ₹20,400';

beforeEach(() => {
	quoteData.set(quote());
	quoteError.set(null);
	cartData.set({ lines: [{ id: 'l1', mrpINR: null, unitPriceINR: 10_200, image: null }] });
	bag$.next(inBag(2));
	next = {};
	refetchQuote.mockClear();
	refetchCart.mockClear();
});

describe('Pay refused: the page reads the bag and the price again and says why', () => {
	it.each(['out_of_stock', 'pay_blocked', 'checkout_amount_changed'])(
		'a piece sold meanwhile (%s): its line says so, and Pay is off until it is out of the bag',
		async (code) => {
			const { page, place, open, getCartItems, seen } = render(failed(409, code));
			expect(seen()).toEqual({ pay: PAY, on: true, above: null, marks: [] });
			const sold = [line({ problem: 'out_of_stock', available: 0 })];
			next = { quote: quote({ payBlocked: 'lineProblem', lines: sold }) };

			await page.pay();

			expect([getCartItems, refetchCart, refetchQuote].map((read) => read.mock.calls.length)).toEqual([1, 1, 1]);
			expect(seen()).toEqual({
				pay: 'chk_pay_off_lineProblem',
				on: false,
				above: 'chk_piece_sold',
				marks: ['cart_line_out_of_stock 0'],
			});
			expect(open).not.toHaveBeenCalled();
			await page.pay();
			expect(place).toHaveBeenCalledOnce();

			// It leaves the bag, on this page or in the header's cart: the words go, and Pay is on for the rest.
			bag$.next([]);
			quoteData.set(quote({ lines: [line({ lineId: 'l2' })] }));
			expect(seen()).toEqual({ pay: PAY, on: true, above: null, marks: [] });
		},
	);

	it('fewer left than asked: the line says how many, and Pay is off until the quantity fits', async () => {
		const short = quote({ lines: [line({ problem: 'limited', available: 1 })] });
		quoteData.set(short);
		const { page, seen } = render(failed(409, 'out_of_stock'));
		// Before Pay is refused for it, too few left doesn't stop the shopper.
		expect(seen()).toEqual({ pay: PAY, on: true, above: null, marks: [] });

		await page.pay();
		expect(seen()).toEqual({
			pay: 'chk_pay_off_lineProblem',
			on: false,
			above: null,
			marks: ['cart_line_limited 1'],
		});
		// Fabric is cut by the metre, so what is left is a length.
		cartData.set({ lines: [{ id: 'l1', soldBy: 'metre', mrpINR: null, unitPriceINR: 10_200, image: null }] });
		quoteData.set(quote({ lines: [line({ problem: 'limited', available: 15 })] }));
		expect(seen().marks).toEqual([expect.stringMatching(/^cart_line_limited_metre 1\.5/)]);

		bag$.next(inBag(1));
		quoteData.set(quote({ lines: [line({ quantity: 1, available: 1 })] }));
		expect(seen()).toMatchObject({ on: true, above: null, marks: [] });
	});

	it('a piece that is free again by the time the page reads it: Pay says so and stays on', async () => {
		const { page, seen } = render(failed(409, 'out_of_stock'));
		await page.pay();
		expect(seen()).toEqual({ pay: PAY, on: true, above: 'chk_piece_sold', marks: [] });
	});

	it.each([
		['pieceCannotShip', 'chk_remove_cannot_ship', ['We don’t send blouses there. chk_remove']],
		['deliveryAbroadNotOffered', 'chk_pay_off_deliveryAbroadNotOffered', []],
		['cartEmpty', 'chk_pay_off_cartEmpty', []],
	])('no longer sold as shown (%s): Pay itself says why', async (payBlocked, pay, marks) => {
		const { page, seen } = render(failed(409, 'pay_blocked'));
		const lines = [line({ cannotShipReason: marks.length ? 'We don’t send blouses there.' : null })];
		next = { quote: quote({ payBlocked, lines }) };
		await page.pay();
		expect(seen()).toEqual({ pay, on: false, above: null, marks });
	});

	it.each(['checkout_amount_changed', 'wallet_balance_changed'])(
		'another amount (%s): the popup says what is due now, with the coupon’s reason beside the coupon',
		async (code) => {
			const { page, open, seen } = render(failed(409, code));
			next = {
				quote: quote({
					couponRefusals: [{ code: 'PUJA500', refusal: 'expired' }],
					totals: { goods: 21_000, coupon: 0, shipping: 0, total: 21_000, totalINR: 21_000 },
				}),
			};
			await page.pay();
			expect(open).toHaveBeenCalledOnce();
			expect(page.rateChange()).toMatchObject({ rateOnly: false, toPay: 21_000 });
			expect(seen()).toMatchObject({ pay: 'chk_pay_amount ₹21,000', on: true, above: null });
		},
	);

	it.each([
		['saved_address_incomplete', 'chk_saved_address_incomplete'],
		['address_missing', 'chk_saved_address_removed'],
		['currency_unknown', 'chk_pay_off_noGateway'],
		['another_refusal', 'chk_quote_failed'],
	])(
		'a choice the server no longer takes (%s): it is named, and Pay is off until it changes',
		async (code, words) => {
			const { page, seen } = render(failed(400, code));
			next = { error: failed(400, code) };
			await page.pay();
			expect(seen()).toEqual({ pay: PAY, on: false, above: words, marks: [] });

			page.pickDelivery('adr_work');
			quoteError.set(null);
			expect(seen()).toEqual({ pay: PAY, on: true, above: null, marks: [] });
		},
	);

	it('a country we don’t offer (Settings): it is named above Pay, which is off until another address is chosen', async () => {
		quoteError.set(failed(400, 'country_not_offered', { country: 'San Marino', countryCode: 'SM' }));
		const { page, seen } = render(failed(400));
		expect(seen()).toEqual({ pay: PAY, on: false, above: 'country_not_offered San Marino', marks: [] });
		page.pickDelivery('adr_work');
		quoteError.set(null);
		expect(seen()).toEqual({ pay: PAY, on: true, above: null, marks: [] });
	});

	it.each(ADDRESS_SENTENCES)(
		'what is wrong in a typed address (%s) is said above Pay, in both languages',
		(code, en, bn) => {
			const { seen } = render(failed(400));
			const translate = vi.mocked(TestBed.inject(TranslocoService).translate);
			const said = (['en', 'bn'] as const).map((lang) => {
				translate.mockImplementation(spoken(lang).translate as never);
				quoteError.set(refusedCall(code));
				return seen();
			});
			expect(said.map(({ on, above }) => [on, above])).toEqual([
				[false, en],
				[false, bn],
			]);
		},
	);

	it('a typed address the server can’t use says what to check in it, for delivery or billing', () => {
		quoteError.set(failed(400, 'pinState'));
		const { page } = render(failed(400));
		expect(page.quoteProblem().key).toBe('chk_quote_failed');
		page.pickDelivery('new');
		expect(page.quoteProblem().key).toBe('chk_address_refused');
		page.pickDelivery('adr_home');
		page.billingSame.set(false);
		expect(page.quoteProblem().key).toBe('chk_quote_failed');
		page.pickBilling('new');
		expect(page.quoteProblem().key).toBe('chk_address_refused');
		// The connection, not the address.
		quoteError.set(new HttpErrorResponse({ status: 0 }));
		expect(page.quoteProblem().key).toBe('chk_quote_failed');
	});

	it('a delivery State only Pay can refuse: said above Pay, which is off until another address is chosen', async () => {
		const { page, place, seen } = render(failed(409, 'delivery_outside_state'));
		await page.pay();
		expect(seen()).toEqual({ pay: PAY, on: false, above: 'chk_delivery_outside_state', marks: [] });
		await page.pay();
		expect(place).toHaveBeenCalledOnce();
		page.pickDelivery('adr_work');
		expect(seen()).toEqual({ pay: PAY, on: true, above: null, marks: [] });
	});

	it.each([
		['coupon_on_waiting_order', 'chk_coupon_on_waiting_order PUJA500 ST-1'],
		['coupon_order_being_paid', 'chk_coupon_order_being_paid PUJA500 ST-1'],
		['piece_on_waiting_order', 'chk_piece_on_waiting_order ST-1'],
		['piece_order_being_paid', 'chk_piece_order_being_paid ST-1'],
		['balance_order_being_paid', 'chk_balance_order_being_paid ST-1'],
	])('the shopper’s other order has it (%s): that order is named', async (code, above) => {
		const params = { orderNumber: 'ST-1', ...(code.startsWith('coupon') ? { coupon: 'PUJA500' } : {}) };
		const { page, seen } = render(failed(409, code, params));
		await page.pay();
		expect(seen()).toEqual({ pay: PAY, on: true, above, marks: [] });
		expect(refetchQuote).toHaveBeenCalledOnce();
	});

	it.each([
		['the gateway', failed(503, 'payment_not_started'), 0],
		['too many requests', failed(429), 0],
		['a refusal with nothing wrong when read again', failed(409, 'order_not_payable'), 1],
	])('says "please try again" only when trying again can work: %s', async (_what, error, reads) => {
		const { page, seen } = render(error);
		await page.pay();
		expect(seen()).toEqual({ pay: PAY, on: true, above: 'chk_pay_failed', marks: [] });
		expect(refetchQuote).toHaveBeenCalledTimes(reads);
		expect(page.busy()).toBe(false);
	});

	it.each([
		['the connection', new HttpErrorResponse({ status: 0 })],
		['the server', new HttpErrorResponse({ status: 502 })],
	])('says no answer came, not that nothing happened, when %s fails', async (_what, error) => {
		const { page, seen } = render(error);
		await page.pay();
		expect(seen()).toEqual({ pay: PAY, on: true, above: 'chk_no_answer', marks: [] });
		expect(page.busy()).toBe(false);
	});

	it('says what a balance pays is still theirs when the rest did not go through', async () => {
		quoteData.set(
			quote({
				wallet: {
					balanceINR: 400,
					takesINR: 400,
					takes: 400,
					toPay: 20_000,
					inrPerUnit: null,
					heldINR: 0,
					holds: [],
				},
			}),
		);
		const { page, seen } = render(failed(503, 'payment_not_started'));
		await page.pay();
		expect(seen().above).toBe('chk_pay_failed chk_balance_yours');
		// Unticked, the balance has no part in it.
		page.useWallet.set(false);
		expect(seen().above).toBe('chk_pay_failed');
	});

	it('says the total couldn’t be worked out when the page can’t read it again, and leaves Pay on', async () => {
		const { page, seen } = render(failed(409, 'checkout_amount_changed'));
		next = { error: new HttpErrorResponse({ status: 0 }) };
		await page.pay();
		expect(seen()).toEqual({ pay: PAY, on: true, above: 'chk_quote_failed', marks: [] });
		expect(page.rateChange()).toBeNull();
	});
});

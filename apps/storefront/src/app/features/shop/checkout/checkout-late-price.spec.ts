import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of, Subject, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';

import { Checkout } from './checkout';

/**
 * The page with its real price query, while the price is still on its way: the last one stays on screen, but Pay waits
 * for this checkout's own, and a popup never names an amount the server has not just given.
 */

vi.mock('@core/geo/geo.gateway', () => ({ injectGeoCountryQuery: () => ({ data: () => null }) }));

const quote = (seen: string, total: number) => ({
	currency: 'INR',
	lines: [{ lineId: 'l1', title: 'Red Banarasi', quantity: 1, unitPrice: total, lineTotal: total, couponAmount: 0 }],
	shipping: { charge: 0, chargeINR: 0, zone: 'domestic', reason: [] },
	coupons: [],
	couponRefusals: [],
	totals: { goods: total, coupon: 0, shipping: 0, total, totalINR: total },
	showAddressInIndia: false,
	notes: [],
	currencyPicker: null,
	payBlocked: null,
	wallet: null,
	giftCards: null,
	seen,
});
const bagAt = (price: number) => [{ id: 'l1', variation_id: null, quantity: 1, sub_total: price }];
const ADDRESS = {
	title: 'Home',
	street: '12 Jessore Rd',
	city: 'Barasat',
	state: { name: 'West Bengal' },
	country: { name: 'India', iso_3166_2: 'IN' },
};

const render = (
	place: () => Observable<unknown>,
	readBag: (bag$: BehaviorSubject<unknown[]>) => void = () => undefined,
) => {
	/** Every price asked for, answered when the test says so. */
	const asked: Array<{ savedAddressId: string; answer: (seen: string, total: number) => void }> = [];
	const bag$ = new BehaviorSubject<unknown[]>(bagAt(5_490));
	const gateway = {
		quote: vi.fn((request: { delivery: { savedAddressId: string } }) => {
			const answer = new Subject<unknown>();
			asked.push({
				savedAddressId: request.delivery.savedAddressId,
				answer: (seen, total) => {
					answer.next(quote(seen, total));
					answer.complete();
				},
			});
			return answer;
		}),
		cart: vi.fn(() => of({ lines: [] })),
		currencies: vi.fn(() => of([])),
		place: vi.fn(place),
	};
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
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: CheckoutGateway, useValue: gateway },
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
			{
				provide: CartFacade,
				useValue: { cartItems$: bag$, deleteCart: vi.fn(), getCartItems: () => readBag(bag$) },
			},
		],
	});
	vi.spyOn(TestBed.inject(TranslocoService), 'translate').mockImplementation(((
		key: string,
		params: Record<string, unknown> = {},
	) => [key, ...Object.values(params)].join(' ')) as never);
	const fixture = TestBed.createComponent(Checkout);
	const root = fixture.nativeElement as HTMLElement;
	/** Waits until the page shows Pay so. */
	const paySays = (words: string, on: boolean) =>
		vi.waitFor(() => {
			fixture.detectChanges();
			const pay = root.querySelector<HTMLButtonElement>('button.proceed-btn');
			expect({ words: pay?.textContent?.trim(), on: !pay?.disabled }).toEqual({ words, on });
		});
	const askedFor = (count: number) =>
		vi.waitFor(() => {
			fixture.detectChanges();
			expect(asked).toHaveLength(count);
		});
	return { page: fixture.componentInstance, gateway, asked, paySays, askedFor };
};

describe('the checkout while a price is on its way', () => {
	it('another address: Pay waits for that address’s own price, and is sent with it', async () => {
		const { page, gateway, asked, paySays, askedFor } = render(() =>
			throwError(() => new HttpErrorResponse({ status: 503 })),
		);
		await askedFor(1);
		asked[0]?.answer('seen_home', 5_490);
		await paySays('chk_pay_amount ₹5,490', true);

		page.pickDelivery('adr_work');
		await askedFor(2);
		expect(asked[1]?.savedAddressId).toBe('adr_work');
		// The old amount stays on screen, and Pay can't be pressed under it.
		await paySays('chk_pay_amount ₹5,490', false);
		await page.pay();
		expect(gateway.place).not.toHaveBeenCalled();

		asked[1]?.answer('seen_work', 5_690);
		await paySays('chk_pay_amount ₹5,690', true);
		await page.pay();
		expect(gateway.place).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				delivery: { kind: 'saved', savedAddressId: 'adr_work' },
				seen: 'seen_work',
				expected: { total: 5_690, walletTakes: 0 },
			}),
		);
	});

	it('a price that rose: the popup names the new amount, though the bag comes in while the price is read', async () => {
		const changed = new HttpErrorResponse({
			status: 409,
			error: {
				error: {
					code: 'refused',
					message: '',
					issues: [{ path: 'request', message: '', code: 'checkout_amount_changed', params: {} }],
				},
			},
		});
		const { page, asked, paySays, askedFor } = render(
			() => throwError(() => changed),
			(bag$) => void Promise.resolve().then(() => bag$.next(bagAt(5_990))),
		);
		await askedFor(1);
		asked[0]?.answer('seen_1', 5_490);
		await paySays('chk_pay_amount ₹5,490', true);

		const pressed = page.pay();
		// Asked again for the same bag, and then for the bag as it has just come in.
		await askedFor(3);
		// The first answer comes under the bag as it was: the page still holds the price from before Pay.
		asked[1]?.answer('seen_2', 5_990);
		await new Promise((resolve) => setTimeout(resolve));
		asked[2]?.answer('seen_2', 5_990);
		await pressed;
		expect(page.rateChange()?.toPay).toBe(5_990);
		await paySays('chk_pay_amount ₹5,990', true);
	});
});

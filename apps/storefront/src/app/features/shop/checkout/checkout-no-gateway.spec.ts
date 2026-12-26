import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { NEVER } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';

import { Checkout } from './checkout';

/**
 * Revision 6, C5, on the page itself: with no gateway keys for the order's currency, the Payment box gives the notice
 * in place of the payment help, and Pay shows its amount, off.
 */

const quoteData = signal<unknown>(undefined);
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) => {
		const key = options().queryKey;
		if (key[1] === 'quote')
			return {
				data: quoteData,
				isError: () => false,
				error: () => null,
				isPlaceholderData: () => false,
				refetch: vi.fn(),
			};
		if (key[1] === 'currencies')
			return { data: signal([{ code: 'INR', symbol: '₹', enabled: true, rateFromINR: 1 }]) };
		return {
			data: signal({ lines: [{ id: 'l1', mrpINR: 12_000, unitPriceINR: 10_200, image: null }] }),
			refetch: vi.fn(),
		};
	},
}));
vi.mock('@core/geo/geo.gateway', () => ({ injectGeoCountryQuery: () => ({ data: () => null }) }));

const quote = (payBlocked: string | null) => ({
	currency: 'INR',
	lines: [],
	shipping: { charge: 0, chargeINR: 0, zone: 'domestic', reason: [] },
	coupons: [],
	couponRefusals: [],
	totals: { goods: 4_725, coupon: 0, shipping: 0, total: 4_725, totalINR: 4_725 },
	showAddressInIndia: false,
	notes: [],
	currencyPicker: null,
	payBlocked,
});

function page() {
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
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: CheckoutGateway, useValue: { place: vi.fn() } },
			{
				provide: AccountStore,
				useValue: {
					user: () => ({
						address: [
							{
								address_id: 'adr_home',
								is_default: true,
								title: 'Home',
								street: '12 Jessore Rd',
								city: 'Barasat',
								state: { name: 'West Bengal' },
								country: { name: 'India' },
							},
						],
					}),
				},
			},
			{ provide: SettingStore, useValue: { selectedCurrency: () => ({ code: 'INR' }), setCurrency: vi.fn() } },
			{ provide: CartFacade, useValue: { cartItems$: NEVER, deleteCart: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(Checkout);
	fixture.detectChanges();
	return fixture;
}

describe('checkout without the gateway keys (revision 6, C5)', () => {
	it('says online payment isn’t open yet, and keeps Pay off with its amount', () => {
		quoteData.set(quote('noGateway'));
		const fixture = page();
		const root = fixture.nativeElement as HTMLElement;
		expect(root.querySelector('#chk_pay_not_open')?.textContent).toContain('chk_online_payment_not_open');
		expect(root.textContent).not.toContain('chk_pay_inr_help');
		const pay = root.querySelector('.proceed-btn') as HTMLButtonElement;
		expect([pay.disabled, pay.textContent?.trim()]).toEqual([true, 'chk_pay_amount']);
	});

	it('gives the usual payment help when the gateway is there', () => {
		quoteData.set(quote(null));
		const root = page().nativeElement as HTMLElement;
		expect(root.querySelector('#chk_pay_not_open')).toBeNull();
		expect(root.textContent).toContain('chk_pay_inr_help');
	});
});

import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { CartFacade } from '@core/state/cart/cart.facade';
import { SettingStore } from '@core/state/setting.store';

import { Checkout } from './checkout';

/** OD7 brief B1–B4 (approved 29 Nov): buying as a person or a business, and what the server is told. */

const quoteData = signal<unknown>(undefined);
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: (options: () => { queryKey: unknown[] }) =>
		options().queryKey[1] === 'quote'
			? {
					data: quoteData,
					isError: () => false,
					error: () => null,
					isPlaceholderData: () => false,
					refetch: async () => ({ data: quoteData() }),
				}
			: { data: () => undefined, isError: () => false, isPlaceholderData: () => false, refetch: vi.fn() },
}));
vi.mock('@core/geo/geo.gateway', () => ({ injectGeoCountryQuery: () => ({ data: () => null }) }));

const t = (key: string, params?: Record<string, unknown>) =>
	params ? `${key}(${Object.values(params).join(',')})` : key;

const HOME = {
	address_id: 'adr_home',
	is_default: true,
	country: { iso_3166_2: 'IN' },
	state: { name: 'West Bengal' },
};
const LONDON = { address_id: 'adr_uk', is_default: false, country: { iso_3166_2: 'GB' }, state: { name: '' } };
const OLD = { address_id: 'adr_old', is_default: false, country: {}, state: { name: '' } };

const render = (addresses: unknown[] = [HOME, LONDON, OLD], place: unknown = vi.fn()) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideRouter([]),
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: TranslocoService, useValue: { selectTranslate: () => of(''), translate: t } },
			{ provide: CheckoutGateway, useValue: { place } },
			{ provide: AccountStore, useValue: { user: () => ({ address: addresses }) } },
			{ provide: SettingStore, useValue: { selectedCurrency: () => ({ code: 'INR' }), setCurrency: vi.fn() } },
			{ provide: CartFacade, useValue: { cartItems$: NEVER, deleteCart: vi.fn(), getCartItems: vi.fn() } },
		],
	});
	TestBed.overrideComponent(Checkout, { set: { imports: [], template: '' } });
	return TestBed.createComponent(Checkout).componentInstance;
};
const GOOD = '19AAKFR1234M1Z' as const;
const QUOTE = {
	payBlocked: null,
	currency: 'INR',
	lines: [],
	totals: { total: 1_000, totalINR: 1_000 },
	seen: 'seen_1',
};

/** A refusal as the API answers it: the domain code and its figures in the envelope's issues. */
const refusal = (code: string, params: Record<string, unknown> = {}) =>
	new HttpErrorResponse({
		status: 409,
		error: { error: { code: 'conflict', message: '', issues: [{ path: 'request', message: '', code, params }] } },
	});

describe('Buying as at the shop checkout', () => {
	it('starts as Personal and sends a person', () => {
		const page = render();
		expect(page.buyingAs()).toBe('personal');
		expect(page.businessProblem()).toBeNull();
		expect(page.buyer()).toEqual({ kind: 'personal' });
		expect(page.request()?.buyer).toEqual({ kind: 'personal' });
	});

	it('holds Pay until a business has its name, saying so once the field is left', () => {
		const page = render();
		page.buyingAs.set('business');
		expect(page.businessProblem()).toBe('');
		page.businessNameLeft.set(true);
		expect(page.businessProblem()).toBe('chk_business_name_needed');
		expect(page.buyer()).toEqual({ kind: 'personal' });
	});

	it('sends a business billed in India with its GSTIN, upper-cased, once it checks out', () => {
		const page = render();
		page.buyingAs.set('business');
		page.businessName.set(' Rang Mahal Textiles ');
		expect(page.buyer()).toEqual({
			kind: 'business',
			businessName: 'Rang Mahal Textiles',
			gstin: null,
			taxId: null,
		});
		const check = valid(GOOD);
		page.businessNumber.set(check.toLowerCase());
		expect(page.businessProblem()).toBeNull();
		expect(page.buyer()).toMatchObject({ gstin: check, taxId: null });
	});

	it('says what is wrong with a GSTIN, State by State, and sends a person meanwhile', () => {
		const page = render();
		page.buyingAs.set('business');
		page.businessName.set('Rang Mahal');
		page.businessNumber.set('19ABC');
		expect(page.businessProblem()).toBe('chk_gstin_shape()');
		page.businessNumber.set('00AAKFR1234M1Z5');
		expect(page.businessProblem()).toBe('chk_gstin_state()');
		page.businessNumber.set(`${GOOD}${valid(GOOD).endsWith('0') ? '1' : '0'}`);
		expect(page.businessProblem()).toBe(`chk_gstin_check_digit(${valid(GOOD).slice(-1)})`);
		const maharashtra = valid('27AAKFR1234M1Z');
		page.businessNumber.set(maharashtra);
		expect(page.businessProblem()).toBe('chk_gstin_other_state(Maharashtra,West Bengal)');
		expect(page.buyer()).toEqual({ kind: 'personal' });
	});

	it('asks a business billed abroad for a tax ID instead, and clears what was typed when the country changes', () => {
		const page = render();
		page.buyingAs.set('business');
		page.businessName.set('Thames Silks Ltd');
		page.businessNumber.set(valid(GOOD));
		page.billingSame.set(false);
		page.pickBilling('adr_uk');
		expect(page.billedInIndia()).toBe(false);
		expect(page.businessNumber()).toBe('');
		page.businessNumber.set('GB');
		expect(page.businessProblem()).toBe('chk_tax_id_short');
		page.businessNumber.set('GB123456789');
		expect(page.buyer()).toEqual({
			kind: 'business',
			businessName: 'Thames Silks Ltd',
			gstin: null,
			taxId: 'GB123456789',
		});
	});

	it('reads the bill’s place from a typed address, and treats an unknown place as India', () => {
		const page = render([]);
		expect(page.billingPlace()).toBeNull();
		expect(page.billedInIndia()).toBe(true);
		page.newDelivery.set({ countryCode: 'GB' } as never);
		expect(page.billingPlace()).toEqual({ country: 'GB', state: '' });
		page.newDelivery.set({ countryCode: 'IN', state: 'Maharashtra' } as never);
		expect(page.billingPlace()).toEqual({ country: 'IN', state: 'Maharashtra' });
		page.billingSame.set(false);
		page.pickBilling('new');
		expect(page.billingPlace()).toBeNull();
		const other = render();
		other.billingSame.set(false);
		other.pickBilling('adr_old');
		expect(other.billingPlace()).toEqual({ country: '', state: '' });
		other.pickBilling('adr_gone');
		expect(other.billingPlace()).toBeNull();
	});

	it('takes any GSTIN whose State matches when the bill’s State is not known', () => {
		const page = render([]);
		page.buyingAs.set('business');
		page.businessName.set('Rang Mahal');
		page.businessNumber.set(valid('27AAKFR1234M1Z'));
		expect(page.businessProblem()).toBeNull();
		page.newDelivery.set({ countryCode: 'IN' } as never);
		expect(page.businessProblem()).toBeNull();
	});

	it('prices the order as a person whatever is typed, and sends the business with Pay (review A6)', async () => {
		const place = vi.fn(() => of({ handoff: { kind: 'none' } }));
		const page = render([HOME], place);
		quoteData.set(QUOTE);
		page.buyingAs.set('business');
		page.businessName.set('Rang Mahal');
		expect(page.request()?.buyer).toEqual({ kind: 'personal' });
		await page.pay();
		expect(place).toHaveBeenCalledWith(
			expect.objectContaining({
				buyer: expect.objectContaining({ kind: 'business', businessName: 'Rang Mahal' }),
			}),
		);
		quoteData.set(undefined);
	});

	it('says beside the details that the server refused them, until they or the billing address change', async () => {
		const place = vi.fn(() => throwError(() => refusal('buyer_stateMismatch')));
		const MUMBAI = { ...HOME, address_id: 'adr_2', is_default: false, state: { name: 'Maharashtra' } };
		const page = render([HOME, MUMBAI], place);
		quoteData.set(QUOTE);
		page.buyingAs.set('business');
		page.businessName.set('Rang Mahal');
		await page.pay();
		expect(page.businessProblem()).toBe('chk_buyer_refused');
		expect(page.payProblem()).toBeNull();
		await page.pay();
		expect(place).toHaveBeenCalledOnce();

		page.businessName.set('Rang Mahal Sarees');
		expect(page.businessProblem()).toBeNull();
		await page.pay();
		expect(page.businessProblem()).toBe('chk_buyer_refused');
		page.pickDelivery('adr_2');
		expect(page.businessProblem()).toBeNull();
		quoteData.set(undefined);
	});

	it('never pays while the business details are wrong', async () => {
		const page = render();
		page.buyingAs.set('business');
		await page.pay();
		expect(TestBed.inject(CheckoutGateway).place).not.toHaveBeenCalled();
	});
});

/** A GSTIN with its right check character, from its first 14. */
function valid(first14: string): string {
	const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
	let sum = 0;
	for (let i = 0; i < 14; i += 1) {
		const product = alphabet.indexOf(first14[i] as string) * (i % 2 === 0 ? 1 : 2);
		sum += Math.floor(product / 36) + (product % 36);
	}
	return `${first14}${alphabet[(36 - (sum % 36)) % 36]}`;
}

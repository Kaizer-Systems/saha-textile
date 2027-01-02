import { AsyncPipe } from '@angular/common';
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { toAccountUser } from '@data-access/adapters/customer-to-account-user';
import { ICustomer, ICustomerAddress } from '@data-access/interfaces/customer.interface';
import { TitleCasePipe } from '@shared/pipes/title-case.pipe';
import { ADDRESS_SENTENCES, refusedCall, spoken } from '@shared/util/said-refusals.testing';

import { Adresses } from './adresses';
import { draftOfSaved, ShopAddressPopup } from './shop-address-popup';

import type { PostalAddressInput } from '@saha-textile/contracts';
import type { SaidRefusal } from '@shared/util/said-refusals';

// The server's list only names a country in a browser that can't.
vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectCountryList: () => signal({ version: 'v1', countries: [], notOffered: [] }),
}));

const ADDRESS = { fullName: 'Asha', line1: '12 Park Street', city: 'Kolkata' } as PostalAddressInput;

/** One address as `GET /auth/storefront/me` answers it. */
const SAVED: ICustomerAddress = {
	id: 'adr_1',
	label: 'Home',
	fullName: 'Asha Roy',
	line1: '12 Park Street',
	line2: 'Park Circus',
	landmark: 'Near the market',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700016',
	country: 'IN',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9830012345' },
	altMobile: { countryCallingCode: '44', number: '7700900123' },
	phone: '+91 9830012345',
	isDefault: true,
};

const customerWith = (address: ICustomerAddress): ICustomer => ({
	id: 'cus_1',
	email: 'asha@example.com',
	emailVerified: true,
	phone: null,
	phoneVerified: false,
	status: 'active',
	identities: [],
	addresses: [address],
});

const renderPopup = (saveAddress = vi.fn(() => of({})), lang = 'en') => {
	const close = vi.fn();
	const loadUser = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: { close } },
			{ provide: CheckoutGateway, useValue: { saveAddress } },
			{ provide: AccountStore, useValue: { loadUser } },
			{ provide: TranslocoService, useValue: { getActiveLang: () => lang } },
		],
	});
	TestBed.overrideComponent(ShopAddressPopup, { set: { imports: [], template: '' } });
	return { popup: TestBed.createComponent(ShopAddressPopup).componentInstance, close, loadUser, saveAddress };
};

describe('ShopAddressPopup', () => {
	it('starts a new address, default only when it is the first one', () => {
		const { popup } = renderPopup();
		popup.start(null, true);
		expect([popup.addressId(), popup.label(), popup.isDefault()]).toEqual([null, '', true]);
		popup.start(null, false);
		expect(popup.isDefault()).toBe(false);
	});

	it('starts from a saved address with its own name and default switch', () => {
		const { popup } = renderPopup();
		popup.start({ address_id: 'adr_1', title: 'Home', is_default: true }, false);
		expect([popup.addressId(), popup.label(), popup.isDefault()]).toEqual(['adr_1', 'Home', true]);
		popup.start({}, true);
		expect([popup.addressId(), popup.label(), popup.isDefault()]).toEqual([null, '', false]);
	});

	it('opens Edit with every part of the saved address, from the row the account page holds', () => {
		const { popup } = renderPopup();
		const row = toAccountUser(customerWith(SAVED)).address?.[0] ?? null;
		popup.start(row, false);
		expect([popup.addressId(), popup.label(), popup.isDefault()]).toEqual(['adr_1', 'Home', true]);
		expect(popup.initial()).toEqual({
			fullName: 'Asha Roy',
			countryCode: 'IN',
			callingCode: '91',
			mobile: '9830012345',
			altCallingCode: '44',
			altMobile: '7700900123',
			// The form has one street line: a second one saved elsewhere is shown in it, never kept out of sight.
			line1: '12 Park Street, Park Circus',
			landmark: 'Near the market',
			postalCode: '700016',
			city: 'Kolkata',
			subdivisionCode: 'WB',
		});

		popup.start(null, false);
		expect(popup.initial()).toBeNull();
	});

	it('opens an address from before the country rules with what it has', () => {
		const older: ICustomerAddress = {
			id: 'adr_2',
			fullName: 'Jo Bloggs',
			line1: '1 High Street',
			city: 'London',
			postalCode: 'SW1A 1AA',
			country: 'gb',
			phone: '+44 7700900123',
			isDefault: false,
		};
		expect(draftOfSaved(older)).toEqual({
			fullName: 'Jo Bloggs',
			countryCode: 'GB',
			callingCode: '44',
			mobile: '7700900123',
			line1: '1 High Street',
			landmark: '',
			postalCode: 'SW1A 1AA',
			city: 'London',
			subdivisionCode: '',
		});

		// A number without its plus is a number within the country, so the form gives it the country's code.
		const plain = draftOfSaved({ ...older, country: 'India', phone: '9830012345' });
		expect(plain).toMatchObject({ countryCode: 'IN', mobile: '9830012345' });
		expect(plain).not.toHaveProperty('callingCode');
		expect(draftOfSaved({ ...older, phone: undefined }).mobile).toBe('');
	});

	it('saves only a complete address with a name, then reads the account again and closes', async () => {
		const { popup, saveAddress, loadUser, close } = renderPopup();
		popup.start({ address_id: 'adr_1' }, false);
		await popup.save();
		popup.address.set(ADDRESS);
		popup.label.set('  ');
		expect(popup.ready()).toBe(false);
		await popup.save();
		expect(saveAddress).not.toHaveBeenCalled();

		popup.label.set(' Office ');
		popup.isDefault.set(true);
		await popup.save();
		expect(saveAddress).toHaveBeenCalledWith('adr_1', { ...ADDRESS, label: 'Office', isDefault: true });
		expect(loadUser).toHaveBeenCalled();
		expect(close).toHaveBeenCalledWith(true);
		expect(popup.busy()).toBe(false);
	});

	it('says so and stays open when the address cannot be saved', async () => {
		const { popup, close } = renderPopup(vi.fn(() => throwError(() => new Error('refused'))));
		popup.address.set(ADDRESS);
		popup.label.set('Home');
		await popup.save();
		expect(popup.refusal()).toEqual({ key: 'adr_not_saved', params: {} });
		expect(popup.busy()).toBe(false);
		expect(close).not.toHaveBeenCalled();
	});

	it('says that the address was saved the first time when it was changed after the answer got lost', async () => {
		const issues = [{ path: ['request'], code: 'once_saved_already_unnumbered', message: 'm' }];
		const { popup } = renderPopup(vi.fn(() => throwError(() => ({ error: { error: { issues } } }))));
		popup.address.set(ADDRESS);
		popup.label.set('Home');
		await popup.save();
		expect(popup.refusal()).toEqual({ key: 'refused_once_saved_already_unnumbered', params: {} });
	});

	it.each(ADDRESS_SENTENCES)('says what to correct in the address (%s), in both languages', async (code, en, bn) => {
		const { popup, close } = renderPopup(vi.fn(() => throwError(() => refusedCall(code))));
		popup.address.set(ADDRESS);
		popup.label.set('Home');
		await popup.save();
		const { key, params } = popup.refusal() as SaidRefusal;
		expect([spoken('en').translate(key, params), spoken('bn').translate(key, params)]).toEqual([en, bn]);
		expect(close).not.toHaveBeenCalled();
	});

	it.each([
		['en', 'San Marino'],
		['bn', 'সান মারিনো'],
	])('names the country we don’t offer, in the page’s language (%s), until the next save', async (lang, country) => {
		const params = { country: 'San Marino', countryCode: 'SM' };
		const saveAddress = vi.fn(() => of({}));
		saveAddress.mockReturnValueOnce(throwError(() => refusedCall('country_not_offered', params)));
		const { popup, close } = renderPopup(saveAddress, lang);
		popup.address.set(ADDRESS);
		popup.label.set('Home');
		await popup.save();
		expect(popup.refusal()).toEqual({ key: 'country_not_offered', params: { country } });
		expect(close).not.toHaveBeenCalled();
		await popup.save();
		expect(popup.refusal()).toBeNull();
		expect(close).toHaveBeenCalledWith(true);
	});
});

describe('Adresses', () => {
	const render = (user: unknown) => {
		const start = vi.fn();
		const open = vi.fn(() => ({ componentInstance: { start } }));
		const deleteAddress = vi.fn(async () => undefined);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: NgbModal, useValue: { open } },
				{ provide: AccountStore, useValue: { user: signal(user), deleteAddress } },
				{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
			],
		});
		TestBed.overrideComponent(Adresses, { set: { imports: [], template: '' } });
		return { page: TestBed.createComponent(Adresses).componentInstance, open, start, deleteAddress };
	};

	it('opens the address pop-up, making the first address the default', () => {
		const first = render(null);
		first.page.openAddress(null);
		expect(first.open).toHaveBeenCalledWith(ShopAddressPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
		});
		expect(first.start).toHaveBeenCalledWith(null, true);

		const row = { address_id: 'adr_1' } as never;
		const more = render({ address: [row] });
		more.page.openAddress(row);
		expect(more.start).toHaveBeenCalledWith(row, false);
	});

	it('deletes by the server’s id, and only on a delete', () => {
		const { page, deleteAddress } = render(null);
		page.delete('cancel', { address_id: 'adr_1' } as never);
		page.delete('delete', { id: 7 } as never);
		page.delete('delete', { address_id: 'adr_1' } as never);
		expect(deleteAddress).toHaveBeenCalledExactlyOnceWith('adr_1');
	});

	/** Fault 2 (owner, 25 Dec 2026): the cards as drawn. */
	it('draws each card with only the parts its address has, the country by name and the label beside the name', () => {
		const abroad: ICustomerAddress = {
			...SAVED,
			id: 'adr_2',
			label: undefined,
			line2: undefined,
			city: 'San Marino',
			state: undefined,
			postalCode: '',
			country: 'SM',
			countryCode: 'SM',
			phone: undefined,
		};
		const customer = customerWith(SAVED);
		const user = signal(toAccountUser({ ...customer, displayName: 'Asha Roy', addresses: [SAVED, abroad] }));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TranslocoTestingModule.forRoot({
					langs: { en: { address: 'Address', pin_code: 'Pin Code', phone: 'Phone' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				}),
			],
			providers: [
				{ provide: NgbModal, useValue: {} },
				{ provide: AccountStore, useValue: { user } },
			],
		});
		TestBed.overrideComponent(Adresses, {
			set: { imports: [AsyncPipe, TitleCasePipe, TranslocoTestingModule], schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
		const fixture = TestBed.createComponent(Adresses);
		fixture.detectChanges();
		const cards = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.address-box')].map((card) =>
			[...card.querySelectorAll('tr')].map((line) =>
				[...line.querySelectorAll('td:not([colspan]), span, label')]
					.map((words) => (words.textContent ?? '').trim())
					.join(' '),
			),
		);
		expect(cards).toEqual([
			[
				'Asha Roy Home',
				'Address : 12 Park Street, Park Circus, Kolkata, West Bengal, India',
				'Pin Code : 700016',
				'Phone : +91 9830012345',
			],
			['Asha Roy', 'Address : 12 Park Street, San Marino, San Marino'],
		]);
	});
});

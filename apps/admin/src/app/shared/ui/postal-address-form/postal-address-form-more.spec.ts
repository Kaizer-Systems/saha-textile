import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CustomerAddressBookGateway } from '@core/admin-customers/customer-address-book.gateway';
import { GeoGateway } from '@core/geo/geo.gateway';
import {
	CustomerAddressPopup,
	addressCardLine,
	phoneTextOf,
	postalLabelKeyOf,
} from '@features/customer/form-customer/customer-address-popup';
import { refusedAt } from '@shared/util/address-refusal.testing';

import { PostalAddressForm, flagOf } from './postal-address-form';

const h = vi.hoisted(() => ({ country: undefined as unknown }));
/** The server's one list (Settings, Countries we don't offer). */
const LISTS = {
	version: 'v1',
	countries: [
		{ code: 'GB', name: 'United Kingdom', callingCode: '44' },
		{ code: 'IN', name: 'India', callingCode: '91' },
		{ code: 'US', name: 'United States', callingCode: '1' },
		{ code: 'CA', name: 'Canada', callingCode: '1' },
		{ code: 'BD', name: 'Bangladesh', callingCode: '880' },
	],
	notOffered: [
		{ code: 'CW', name: 'Curaçao', callingCode: '599', phoneCode: '599' },
		{ code: 'SM', name: 'San Marino', callingCode: '378', phoneCode: '378' },
	],
};
const NO_LISTS = { version: '', countries: [], notOffered: [] };
const lists = signal<unknown>(LISTS);
vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectCountryList: () => lists,
	injectGeoCountryQuery: (code: () => string | null) => {
		code();
		return { data: () => h.country };
	},
}));

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

function form(lang = 'en', pin: unknown = of(null)) {
	const geo = {
		pin: vi.fn(() => pin),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: GeoGateway, useValue: geo },
			{
				provide: TranslocoService,
				useValue: { translate: t, getActiveLang: () => lang, selectTranslation: () => of({}) },
			},
		],
	});
	TestBed.overrideComponent(PostalAddressForm, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(PostalAddressForm);
	const out: unknown[] = [];
	fixture.componentInstance.changed.subscribe((value) => out.push(value));
	fixture.detectChanges();
	return { c: fixture.componentInstance, fixture, geo, out };
}

afterEach(() => {
	h.country = undefined;
	lists.set(LISTS);
});

describe('the shared postal address form (ad04, ad05, ad07)', () => {
	it('lists countries with India first, and labels with their defaults', () => {
		const { c } = form('bn');
		expect(c.countryRows()[0]?.code).toBe('IN');
		expect(c.countryRows()[1]?.name).toBeTypeOf('string');
		expect(c.states()).toEqual([]);
		expect(c.subdivisionLabel()).toBe('state');
		expect(c.postalLabel()).toBe('postal');
		expect(flagOf('in')).toBe('');
		expect(flagOf('IN')).toBe('🇮🇳');
	});

	it('picks the flag for a shared phone code', () => {
		const { c } = form();
		c.set('phoneCountry', 'CA');
		c.set('callingCode', '+1');
		expect(c.mobilePick()).toBe('CA');
		c.set('phoneCountry', 'GB');
		expect(c.mobilePick()).toBe('US');
		c.set('callingCode', '999');
		expect(c.mobilePick()).toBe('GB');
		expect(c.altPick()).toBe('IN');
	});

	it('says which State list is shown, naming “the” countries', () => {
		h.country = {
			subdivisions: [{ code: 'KEN', name: 'Kent' }],
			subdivisionLabel: 'county',
			postalCodeLabel: 'postcode',
		};
		const { c } = form();
		expect(c.statesHelp()).toBe('addr_states_help_in(1)');
		// Theme dropdowns (dd-p2b_001): Country, the calling codes (their line names the country) and State.
		expect(c.countryOptions()[0]).toEqual({ value: 'IN', label: 'India' });
		expect(c.callingOptions()[0]).toEqual({
			value: 'IN',
			label: '🇮🇳 +91 India',
			data: { flag: '🇮🇳', callingCode: '91' },
		});
		expect(c.stateOptions()).toEqual([
			{ value: '', label: 'ord_choose' },
			{ value: 'KEN', label: 'Kent' },
		]);
		c.setCountry('GB');
		expect(c.statesHelp()).toBe('addr_states_help_the(United Kingdom|addr_sub_plural_county)');
		c.setCountry('BD');
		expect(c.statesHelp()).toBe('addr_states_help(Bangladesh|addr_sub_plural_county)');
		c.setCountry('ZZ');
		expect(c.statesHelp()).toBe('addr_states_help(Unknown Region|addr_sub_plural_county)');
		expect(c.draft().callingCode).toBe('880');
	});

	it('offers no country we don’t offer for a new address, neither as a country nor as a phone code', () => {
		const { c } = form();
		expect(c.countryRows().map((row) => row.code)).toEqual(['IN', 'BD', 'CA', 'GB', 'US']);
		expect(c.phoneRows().map((row) => row.code)).toEqual(['IN', 'BD', 'CA', 'GB', 'US']);
	});

	it('shows a saved address its own country and phone codes, and still hands back its other fields', () => {
		const { c, fixture } = form();
		fixture.componentRef.setInput('initial', {
			fullName: 'Marco Rossi',
			line1: 'Via Gino 1',
			city: 'Serravalle',
			countryCode: 'SM',
			callingCode: '378',
			altCallingCode: '599',
			mobile: '66661212',
		});
		fixture.detectChanges();
		expect(c.countryRows().map((row) => row.code)).toEqual(['IN', 'BD', 'CA', 'SM', 'GB', 'US']);
		expect(c.phoneRows().map((row) => row.code)).toEqual(['IN', 'BD', 'CA', 'CW', 'SM', 'GB', 'US']);
		expect([c.mobilePick(), c.altPick()]).toEqual(['SM', 'CW']);
		c.set('city', 'Domagnano');
		expect(c.value()).toMatchObject({
			countryCode: 'SM',
			city: 'Domagnano',
			mobile: { countryCallingCode: '378', number: '66661212' },
		});
	});

	it('holds the chosen country’s line while the list has not come', () => {
		lists.set(NO_LISTS);
		const { c } = form();
		expect(c.countryRows()).toMatchObject([{ code: 'IN', callingCode: '91', name: 'India' }]);
		expect(c.callingOptions()).toHaveLength(1);
		c.set('countryCode', '');
		expect(c.countryRows()).toEqual([]);
	});

	it('hands back the address only once complete, with its optional parts', () => {
		h.country = { subdivisions: [{ code: 'WB', name: 'West Bengal' }] };
		const { c, fixture, out } = form();
		const fill = (field: Parameters<typeof c.set>[0], value: string) => c.set(field, value as never);
		fill('fullName', ' Kavita ');
		fill('line1', ' 12 Rash Behari ');
		fill('city', 'Kolkata');
		fill('mobile', '983');
		expect(c.value()).toBeNull();
		fill('mobile', '98311 22334');
		expect(c.value()).toBeNull();
		fill('subdivisionCode', 'WB');
		fill('callingCode', '');
		expect(c.value()).toMatchObject({
			fullName: 'Kavita',
			state: 'West Bengal',
			mobile: { countryCallingCode: '91', number: '9831122334' },
		});
		expect(c.value()).not.toHaveProperty('line2');
		fill('line2', ' Flat 2 ');
		fill('landmark', ' Near the park ');
		fill('altMobile', '98300 00000');
		fill('altCallingCode', '');
		expect(c.value()).toMatchObject({
			line2: 'Flat 2',
			landmark: 'Near the park',
			altMobile: { countryCallingCode: '91' },
		});
		fill('subdivisionCode', 'XX');
		expect(c.value()).not.toHaveProperty('state');
		fill('countryCode', '');
		expect(c.value()).toBeNull();
		fixture.detectChanges();
		expect(out.length).toBeGreaterThan(0);
	});

	it('starts from an initial address, in its own country', () => {
		const { c, fixture } = form();
		fixture.componentRef.setInput('initial', { fullName: 'A', countryCode: 'GB', callingCode: '44' });
		fixture.detectChanges();
		expect(c.draft()).toMatchObject({ countryCode: 'GB', phoneCountry: 'GB', altCallingCode: '44' });
		fixture.componentRef.setInput('initial', { fullName: 'B' });
		fixture.detectChanges();
		expect(c.draft()).toMatchObject({ countryCode: 'IN', altCallingCode: '91' });
	});

	it('changes the country or the code picker beside a phone', () => {
		const { c } = form();
		c.set('subdivisionCode', 'WB');
		c.setCountry('GB');
		expect(c.draft()).toMatchObject({
			countryCode: 'GB',
			callingCode: '44',
			phoneCountry: 'GB',
			subdivisionCode: '',
		});
		c.setCountry('ZZ');
		expect(c.draft()).toMatchObject({ countryCode: 'ZZ', callingCode: '44', phoneCountry: 'GB' });
		c.setPhoneCountry('mobile', 'US');
		expect(c.draft()).toMatchObject({ phoneCountry: 'US', callingCode: '1' });
		c.setPhoneCountry('alt', 'BD');
		expect(c.draft()).toMatchObject({ altPhoneCountry: 'BD', altCallingCode: '880' });
		c.setPhoneCountry('alt', 'ZZ');
		expect(c.draft().altPhoneCountry).toBe('BD');
	});

	it('fills the city and State from an Indian PIN code, and notes one it does not know', async () => {
		const found = { pin: '700026', found: true, city: 'Kolkata', subdivisionCode: 'WB' };
		const { c, geo } = form('en', of(found));
		await c.setPostalCode('7000');
		expect(geo.pin).not.toHaveBeenCalled();
		await c.setPostalCode('700026');
		expect(c.draft()).toMatchObject({ city: 'Kolkata', subdivisionCode: 'WB' });
		expect(c.pinNote()).toBe('found');
		c.set('city', 'Howrah');
		geo.pin.mockReturnValueOnce(of({ pin: '711101', found: true, city: null, subdivisionCode: null }) as never);
		await c.setPostalCode('711101');
		expect(c.draft()).toMatchObject({ city: 'Howrah', subdivisionCode: 'WB' });
		c.set('city', ' ');
		geo.pin.mockReturnValueOnce(of({ pin: '711101', found: true, city: null, subdivisionCode: null }) as never);
		await c.setPostalCode('711101');
		expect(c.draft().city).toBe(' ');
		geo.pin.mockReturnValueOnce(of({ pin: '999999', found: false }) as never);
		await c.setPostalCode('999999');
		expect(c.pinNote()).toBe('unknown');
		geo.pin.mockReturnValueOnce(of(null) as never);
		await c.setPostalCode('700001');
		expect(c.pinNote()).toBeNull();
		geo.pin.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.setPostalCode('700002');
		geo.pin.mockImplementationOnce(() => {
			c.set('postalCode', '700099');
			return of(found) as never;
		});
		await c.setPostalCode('700003');
		expect(c.pinNote()).toBeNull();
		c.setCountry('GB');
		await c.setPostalCode('700026');
		expect(geo.pin).toHaveBeenCalledTimes(7);
	});
});

describe('the customer address popup and card words (ad04, bz02)', () => {
	function popup(save: unknown = of({})) {
		const close = vi.fn();
		const gateway = { save: vi.fn(() => save) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: NgbActiveModal, useValue: { close } },
				{ provide: CustomerAddressBookGateway, useValue: gateway },
				{ provide: TranslocoService, useValue: { translate: t, selectTranslation: () => of({}) } },
			],
		});
		TestBed.overrideComponent(CustomerAddressPopup, { set: { imports: [], template: '' } });
		return { c: TestBed.createComponent(CustomerAddressPopup).componentInstance, close, gateway };
	}
	const row = (over: Record<string, unknown> = {}) =>
		({
			id: 'adr_1',
			label: 'Home',
			fullName: 'Asha Roy',
			line1: '12 Road',
			city: 'Kolkata',
			postalCode: '700026',
			country: 'IN',
			isDefault: true,
			...over,
		}) as never;
	const address = {
		fullName: 'Asha',
		line1: 'x',
		city: 'y',
		postalCode: '1',
		countryCode: 'IN',
		mobile: { countryCallingCode: '91', number: '1' },
	} as never;

	it('starts new, from a saved row, or from a typed one still to be saved', () => {
		const { c } = popup();
		c.start({ customerId: 'cus_1', customerName: 'Asha Roy', firstAddress: true });
		expect(c.editing()).toBe(false);
		expect(c.isDefault()).toBe(true);
		expect(c.initial()).toEqual({ fullName: 'Asha Roy' });
		c.start({ customerId: 'cus_1', customerName: '' });
		expect(c.initial()).toBeNull();
		expect(c.isDefault()).toBe(false);
		c.start({ customerId: 'cus_1', customerName: 'Asha', row: row({ label: undefined }) });
		expect(c.editing()).toBe(true);
		expect(c.label()).toBe('');
		c.start({ customerId: null, customerName: 'Asha', row: row({ id: 'draft_0', isDefault: false }) });
		expect(c.addressId()).toBeNull();
	});

	it('hands back an address for a customer not saved yet, and saves one for a saved customer', async () => {
		const unsaved = popup();
		unsaved.c.start({ customerId: null, customerName: 'Asha' });
		await unsaved.c.save();
		expect(unsaved.close).not.toHaveBeenCalled();
		unsaved.c.address.set(address);
		unsaved.c.label.set('  ');
		expect(unsaved.c.ready()).toBe(false);
		await unsaved.c.save();
		unsaved.c.label.set('Home');
		await unsaved.c.save();
		expect(unsaved.close).toHaveBeenCalledWith(expect.objectContaining({ label: 'Home' }));
		expect(unsaved.gateway.save).not.toHaveBeenCalled();
		const saved = popup();
		saved.c.start({ customerId: 'cus_1', customerName: 'Asha', row: row() });
		saved.c.address.set(address);
		saved.c.label.set('Office');
		await saved.c.save();
		// A customer with no time of its own yet says so; one that has it names the copy the popup was opened from.
		const over = (expectedUpdatedAt: string | null) => [
			'cus_1',
			{ id: 'adr_1', expectedUpdatedAt },
			expect.objectContaining({ label: 'Office' }),
		];
		expect(saved.gateway.save).toHaveBeenLastCalledWith(...over(null));
		const customerUpdatedAt = '2026-12-31T10:00:00.000Z';
		saved.c.start({ customerId: 'cus_1', customerName: 'Asha', customerUpdatedAt, row: row() });
		saved.c.address.set(address);
		saved.c.label.set('Office');
		await saved.c.save();
		expect(saved.gateway.save).toHaveBeenLastCalledWith(...over(customerUpdatedAt));
		expect(saved.close).toHaveBeenCalledTimes(2);
		const refused = popup(throwError(() => new Error('down')));
		refused.c.start({ customerId: 'cus_1', customerName: 'Asha' });
		refused.c.address.set(address);
		refused.c.label.set('Home');
		await refused.c.save();
		expect(refused.c.error()).toBe('cust_address_not_saved');
		expect(refused.c.busy()).toBe(false);
		expect(refused.c.refused()).toEqual([]);
	});

	it('hands the form the boxes a save was refused for, and the ones an address typed before was', async () => {
		const wrong = throwError(() => refusedAt(['mobile', 'mobile_invalid'], ['postalCode', 'postal_code_required']));
		const { c, close, gateway } = popup(wrong);
		c.start({ customerId: 'cus_1', customerName: 'Asha' });
		c.address.set(address);
		c.label.set('Home');
		await c.save();
		const boxes = [
			{ box: 'mobile', code: 'mobile_invalid', params: {} },
			{ box: 'postalCode', code: 'postal_code_required', params: {} },
		] as const;
		expect([c.error(), c.refused(), c.busy()]).toEqual(['cust_address_not_saved', boxes, false]);
		expect(close).not.toHaveBeenCalled();
		// Pressed again: the old words go while it saves, and stay away once it is saved.
		gateway.save.mockReturnValueOnce(of({}));
		await c.save();
		expect([c.error(), c.refused(), close.mock.calls.length]).toEqual([null, [], 1]);
		c.start({ customerId: null, customerName: 'Asha', row: row({ id: 'draft_0' }), refused: boxes });
		expect(c.refused()).toEqual(boxes);
		c.start({ customerId: null, customerName: 'Asha' });
		expect(c.refused()).toEqual([]);
	});

	it('saves through the page that has an address book of its own, and stays open with what was typed when it refuses', async () => {
		const { c, close, gateway } = popup();
		const save = vi.fn(async () => undefined as unknown);
		const said = (error: unknown) => `said ${(error as Error).message}`;
		c.start({ customerId: null, customerName: 'Asha', own: { save, said } });
		c.address.set(address);
		c.label.set('Shop');
		save.mockRejectedValueOnce(new Error('changed'));
		await c.save();
		expect([c.error(), c.busy(), c.label(), c.address()]).toEqual(['said changed', false, 'Shop', address]);
		expect(close).not.toHaveBeenCalled();
		await c.save();
		expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'Shop' }));
		expect(c.error()).toBeNull();
		expect(close).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ label: 'Shop' }));
		expect(gateway.save).not.toHaveBeenCalled();
	});

	it('writes a card line, its postal label and its phone', () => {
		expect(addressCardLine(row({ line2: ' ', landmark: 'Park', state: 'West Bengal' }), 'en')).toBe(
			'12 Road, Park, Kolkata, West Bengal, India',
		);
		expect(addressCardLine(row({ country: 'India' }), 'bn')).toBe('12 Road, Kolkata, India');
		expect(addressCardLine(row({ countryCode: 'India' }), 'en')).toBe('12 Road, Kolkata, IN');
		expect(postalLabelKeyOf({ country: 'India' } as never)).toBe('addr_postal_pin');
		expect(postalLabelKeyOf({ country: 'x', countryCode: 'GB' } as never)).toBe('addr_postal_postcode');
		expect(postalLabelKeyOf({ country: 'US' } as never)).toBe('addr_postal_zip');
		expect(postalLabelKeyOf({ country: 'DE' } as never)).toBe('addr_postal_postal');
		expect(phoneTextOf({ mobile: { countryCallingCode: '91', number: '98' } } as never)).toBe('+91 98');
		expect(phoneTextOf({ phone: '033' } as never)).toBe('033');
		expect(phoneTextOf({} as never)).toBe('');
	});
});

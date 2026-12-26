import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { Subject, throwError, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GeoGateway } from '@core/geo/geo.gateway';
import { flagOf } from '@shared/util/country-rows';

import { EMPTY_ADDRESS, ShopAddressForm, type PostalAddressDraft } from './shop-address-form';

import type { PinLookup } from '@saha-textile/contracts';

const countryData = signal<unknown>(undefined);
const lists = signal<unknown>(undefined);
const asked = vi.hoisted(() => ({ code: null as null | (() => string | null) }));

vi.mock('@core/geo/geo.gateway', () => ({
	GeoGateway: class {},
	injectCountryList: () => lists,
	injectGeoCountryQuery: (code: () => string | null) => {
		asked.code = code;
		return { data: countryData };
	},
}));

const row = (code: string, name: string, callingCode: string) => ({ code, name, callingCode, phoneCode: callingCode });
const COUNTRIES = [
	row('GB', 'United Kingdom', '44'),
	row('IN', 'India', '91'),
	row('US', 'United States', '1'),
	row('CA', 'Canada', '1'),
	row('FR', 'France', '33'),
];
/** The server's one list: these countries, and two staff don't offer (Settings, Countries we don't offer). */
const LISTS = {
	version: 'v1',
	countries: COUNTRIES,
	notOffered: [row('CW', 'Curaçao', '599'), row('SM', 'San Marino', '378')],
};
const NO_LISTS = { version: '', countries: [], notOffered: [] };
lists.set(LISTS);

const pins = new Subject<PinLookup | null>();
const lookup = (found: Partial<PinLookup>): PinLookup => ({
	pin: '700001',
	found: true,
	city: 'Kolkata',
	subdivisionCode: 'WB',
	state: 'West Bengal',
	gstStateCode: '19',
	deliverable: true,
	...found,
});

let lang = 'en';
const transloco = {
	getActiveLang: () => lang,
	translate: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
};

const render = (geo: { pin: (pin: string) => Observable<PinLookup | null> } = { pin: () => pins }) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: GeoGateway, useValue: geo },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	TestBed.overrideComponent(ShopAddressForm, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(ShopAddressForm);
	const emitted: unknown[] = [];
	fixture.componentInstance.changed.subscribe((value) => emitted.push(value));
	fixture.detectChanges();
	return { fixture, form: fixture.componentInstance, emitted };
};

const fill = (form: ShopAddressForm, draft: Partial<PostalAddressDraft>) =>
	form.draft.set({ ...EMPTY_ADDRESS, ...draft });

const COMPLETE: Partial<PostalAddressDraft> = {
	fullName: ' Asha Roy ',
	line1: ' 12 Park Street ',
	city: ' Kolkata ',
	mobile: '098300 12345',
	postalCode: ' 700016 ',
};

afterEach(() => {
	countryData.set(undefined);
	lists.set(LISTS);
	lang = 'en';
	vi.restoreAllMocks();
});

describe('flagOf', () => {
	it('draws a flag from two capital letters and nothing from anything else', () => {
		expect(flagOf('IN')).toBe('🇮🇳');
		expect(flagOf('in')).toBe('');
		expect(flagOf('IND')).toBe('');
	});
});

describe('ShopAddressForm', () => {
	it('starts empty in India, asks for India’s States and labels them by default', () => {
		const { form } = render();
		expect(form.draft()).toEqual(EMPTY_ADDRESS);
		expect(asked.code?.()).toBe('IN');
		expect(form.states()).toEqual([]);
		expect(form.subdivisionLabel()).toBe('state');
		expect(form.postalLabel()).toBe('postal');

		form.set('countryCode', '');
		expect(asked.code?.()).toBeNull();
	});

	it('uses the country’s own labels and States once they arrive', () => {
		const { form } = render();
		countryData.set({
			subdivisionLabel: 'county',
			postalCodeLabel: 'postcode',
			subdivisions: [{ code: 'KEN', name: 'Kent' }],
		});
		expect(form.subdivisionLabel()).toBe('county');
		expect(form.postalLabel()).toBe('postcode');
		expect(form.states()).toEqual([{ code: 'KEN', name: 'Kent' }]);
	});

	it('lists India first, then the rest by their names in the page language', () => {
		const { form } = render();
		const rows = form.countryRows();
		expect(rows[0]).toMatchObject({ code: 'IN', callingCode: '91', flag: '🇮🇳' });
		expect(rows.map((r) => r.code).slice(1)).toEqual(['CA', 'FR', 'GB', 'US']);

		lang = 'bn';
		expect(render().form.countryRows()[0].code).toBe('IN');
	});

	it('falls back to the English names when the browser cannot name regions', () => {
		vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
			throw new Error('no region names');
		});
		const { form } = render();
		expect(form.countryRows().map((r) => r.name)).toEqual([
			'India',
			'Canada',
			'France',
			'United Kingdom',
			'United States',
		]);
	});

	it('shows the chosen country’s flag on a code picker, else the first country with that code, else the chosen one', () => {
		const { form } = render();
		form.set('phoneCountry', 'US');
		form.set('callingCode', '+1');
		expect(form.mobilePick()).toBe('US');

		form.set('phoneCountry', 'IN');
		expect(form.mobilePick()).toBe('US');

		form.set('callingCode', '999');
		expect(form.mobilePick()).toBe('IN');

		form.set('altPhoneCountry', 'GB');
		form.set('altCallingCode', '44');
		expect(form.altPick()).toBe('GB');
	});

	it('explains the State list: India’s PIN help, “the” countries, other countries and unknown codes', () => {
		const { form } = render();
		countryData.set({ subdivisions: [{ code: 'WB', name: 'West Bengal' }] });
		expect(form.statesHelp()).toBe('addr_states_help_in {"count":1}');

		form.set('countryCode', 'GB');
		countryData.set({ subdivisionLabel: 'county', subdivisions: [] });
		expect(form.statesHelp()).toContain('addr_states_help_the');
		expect(form.statesHelp()).toContain('addr_sub_plural_county');

		form.set('countryCode', 'FR');
		expect(form.statesHelp()).toMatch(/^addr_states_help \{"country":"France"/);

		form.set('countryCode', 'ZZ');
		expect(form.statesHelp()).toContain('"country":"Unknown Region"');
	});

	it('emits nothing sendable until name, line 1, city, country and a mobile are there', () => {
		const { form, fixture, emitted } = render();
		expect(form.value()).toBeNull();

		fill(form, { ...COMPLETE, fullName: ' ' });
		expect(form.value()).toBeNull();
		fill(form, { ...COMPLETE, line1: '' });
		expect(form.value()).toBeNull();
		fill(form, { ...COMPLETE, city: '' });
		expect(form.value()).toBeNull();
		fill(form, { ...COMPLETE, countryCode: '' });
		expect(form.value()).toBeNull();
		fill(form, { ...COMPLETE, mobile: '0123' });
		expect(form.value()).toBeNull();

		fill(form, COMPLETE);
		fixture.detectChanges();
		expect(emitted.at(-1)).toEqual({
			fullName: 'Asha Roy',
			line1: '12 Park Street',
			city: 'Kolkata',
			postalCode: '700016',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
		});
	});

	it('needs a State where the country has them, and sends it with the optional lines and the second number', () => {
		const { form } = render();
		countryData.set({ subdivisions: [{ code: 'WB', name: 'West Bengal' }] });
		fill(form, COMPLETE);
		expect(form.value()).toBeNull();

		fill(form, {
			...COMPLETE,
			subdivisionCode: 'WB',
			line2: ' Park Circus ',
			landmark: ' Near the market ',
			callingCode: '',
			altCallingCode: '+44',
			altMobile: '07700 900123',
		});
		expect(form.value()).toMatchObject({
			line2: 'Park Circus',
			landmark: 'Near the market',
			state: 'West Bengal',
			subdivisionCode: 'WB',
			mobile: { countryCallingCode: '91' },
			altMobile: { countryCallingCode: '44', number: '7700900123' },
		});

		fill(form, { ...COMPLETE, subdivisionCode: 'WB', altCallingCode: '', altMobile: '98300' });
		expect(form.value()).toMatchObject({ altMobile: { countryCallingCode: '91', number: '98300' } });
	});

	it('sends a code the country list does not hold without a State', () => {
		const { form } = render();
		countryData.set({ subdivisions: [{ code: 'WB', name: 'West Bengal' }] });
		fill(form, { ...COMPLETE, subdivisionCode: 'XX' });
		expect(form.value()).not.toHaveProperty('state');
	});

	it('starts from an initial address, giving the phones its country', () => {
		const { form, fixture } = render();
		fixture.componentRef.setInput('initial', { countryCode: 'GB', callingCode: '44', fullName: 'Jo' });
		fixture.detectChanges();
		expect(form.draft()).toMatchObject({
			countryCode: 'GB',
			phoneCountry: 'GB',
			altPhoneCountry: 'GB',
			callingCode: '44',
			altCallingCode: '44',
			fullName: 'Jo',
		});

		fixture.componentRef.setInput('initial', { fullName: 'Ravi' });
		fixture.detectChanges();
		expect(form.draft()).toMatchObject({
			countryCode: 'IN',
			phoneCountry: 'IN',
			altCallingCode: '91',
			fullName: 'Ravi',
		});
	});

	it('gives an address without a phone code the code of its country once the countries are here', () => {
		lists.set(NO_LISTS);
		const { form, fixture } = render();
		fixture.componentRef.setInput('initial', { countryCode: 'GB', fullName: 'Jo' });
		fixture.detectChanges();
		expect(form.draft()).toMatchObject({ callingCode: '91', altCallingCode: '91' });

		lists.set(LISTS);
		fixture.detectChanges();
		expect(form.draft()).toMatchObject({ callingCode: '44', altCallingCode: '44', phoneCountry: 'GB' });
	});

	it('sends a saved State by its code while the country’s list is still on its way', () => {
		const { form } = render();
		fill(form, { ...COMPLETE, subdivisionCode: 'WB' });
		expect(form.value()).toMatchObject({ subdivisionCode: 'WB' });
		expect(form.value()).not.toHaveProperty('state');

		countryData.set({ subdivisions: [{ code: 'WB', name: 'West Bengal' }] });
		expect(form.value()).toMatchObject({ subdivisionCode: 'WB', state: 'West Bengal' });
	});

	it('changes country: its code for both phones, no State, no PIN note; an unknown country keeps the codes', () => {
		const { form } = render();
		form.set('subdivisionCode', 'WB');
		form.pinNote.set('found');
		form.setCountry('GB');
		expect(form.draft()).toMatchObject({
			countryCode: 'GB',
			callingCode: '44',
			phoneCountry: 'GB',
			altCallingCode: '44',
			altPhoneCountry: 'GB',
			subdivisionCode: '',
		});
		expect(form.pinNote()).toBeNull();
		expect(form.pinFound()).toBeNull();

		form.setCountry('ZZ');
		expect(form.draft()).toMatchObject({ countryCode: 'ZZ', callingCode: '44', phoneCountry: 'GB' });
	});

	it('changes one phone’s code from its picker and ignores an unknown country', () => {
		const { form } = render();
		form.setPhoneCountry('mobile', 'US');
		expect(form.draft()).toMatchObject({ phoneCountry: 'US', callingCode: '1', altPhoneCountry: 'IN' });
		form.setPhoneCountry('alt', 'FR');
		expect(form.draft()).toMatchObject({ altPhoneCountry: 'FR', altCallingCode: '33' });
		const before = form.draft();
		form.setPhoneCountry('alt', 'ZZ');
		expect(form.draft()).toBe(before);
	});

	describe('countries we don’t offer', () => {
		const codes = (rows: readonly { code: string }[]) => rows.map((r) => r.code);

		it('offers none of them for a new address, neither as a country nor as a phone code', () => {
			const { form } = render();
			expect(codes(form.countryRows())).toEqual(['IN', 'CA', 'FR', 'GB', 'US']);
			expect(codes(form.phoneRows())).toEqual(['IN', 'CA', 'FR', 'GB', 'US']);
		});

		it('shows a saved address its own country and phone codes, and still sends its other fields', () => {
			const { form, fixture } = render();
			fixture.componentRef.setInput('initial', {
				...COMPLETE,
				countryCode: 'SM',
				phoneCountry: 'SM',
				callingCode: '378',
				altCallingCode: '599',
				mobile: '66661212',
				altMobile: '91234567',
			});
			fixture.detectChanges();
			expect(codes(form.countryRows())).toEqual(['IN', 'CA', 'FR', 'SM', 'GB', 'US']);
			expect(codes(form.phoneRows())).toEqual(['IN', 'CA', 'CW', 'FR', 'SM', 'GB', 'US']);
			expect(form.mobilePick()).toBe('SM');
			expect(form.altPick()).toBe('CW');
			form.set('city', 'Serravalle');
			expect(form.value()).toMatchObject({
				countryCode: 'SM',
				city: 'Serravalle',
				mobile: { countryCallingCode: '378', number: '66661212' },
				altMobile: { countryCallingCode: '599', number: '91234567' },
			});
		});

		it('keeps what the shopper has typed when the list is read again while the form is open', () => {
			const { form, fixture } = render();
			fixture.componentRef.setInput('initial', { countryCode: 'GB', fullName: 'Jo' });
			fixture.detectChanges();
			form.set('city', 'Leeds');
			lists.set({ ...LISTS, version: 'v2', countries: COUNTRIES.slice(0, 3) });
			fixture.detectChanges();
			expect(form.draft()).toMatchObject({ city: 'Leeds', callingCode: '44' });
		});

		it('holds the chosen country’s line while the list has not come', () => {
			lists.set(NO_LISTS);
			const { form, fixture } = render();
			expect(form.countryRows()).toMatchObject([{ code: 'IN', callingCode: '91' }]);
			fixture.componentRef.setInput('initial', { countryCode: 'GB', callingCode: '44' });
			fixture.detectChanges();
			expect(form.countryRows()).toMatchObject([{ code: 'GB', callingCode: '44', name: 'United Kingdom' }]);
			expect(form.phoneRows()).toMatchObject([{ code: 'GB', callingCode: '44' }]);
		});
	});

	describe('PIN code', () => {
		it('looks nothing up outside India or for anything but six digits', async () => {
			const pin = vi.fn(() => pins);
			const { form } = render({ pin });
			await form.setPostalCode('70001');
			form.setCountry('GB');
			await form.setPostalCode('700001');
			expect(pin).not.toHaveBeenCalled();
			expect(form.draft().postalCode).toBe('700001');
		});

		it('fills the city and State from a found PIN, keeping a city already typed', async () => {
			const { form } = render();
			const typing = form.setPostalCode(' 700001 ');
			pins.next(lookup({}));
			await typing;
			expect(form.draft()).toMatchObject({ city: 'Kolkata', subdivisionCode: 'WB' });
			expect(form.pinNote()).toBe('found');
			expect(form.pinFound()?.state).toBe('West Bengal');

			form.set('city', 'Salt Lake');
			const again = form.setPostalCode('700091');
			pins.next(lookup({ pin: '700091', city: 'Bidhannagar' }));
			await again;
			expect(form.draft().city).toBe('Salt Lake');
		});

		it('keeps the city and State when the directory has neither', async () => {
			const { form } = render();
			form.set('subdivisionCode', 'WB');
			const typing = form.setPostalCode('700001');
			pins.next(lookup({ city: null, subdivisionCode: null }));
			await typing;
			expect(form.draft()).toMatchObject({ city: '', subdivisionCode: 'WB' });
		});

		const open = (initial: Partial<PostalAddressDraft>) => {
			const { form, fixture } = render();
			fixture.componentRef.setInput('initial', { postalCode: '400001', city: 'Chennai', ...initial });
			fixture.detectChanges();
			return { form, fixture };
		};

		it('says where a saved address’s PIN is, and leaves its State and city as they were saved', async () => {
			const { form } = open({ subdivisionCode: 'TN' });
			pins.next(lookup({ pin: '400001', city: 'Mumbai', subdivisionCode: 'MH', state: 'Maharashtra' }));
			await vi.waitFor(() => expect(form.pinFound()?.state).toBe('Maharashtra'));
			expect(form.draft()).toMatchObject({ postalCode: '400001', subdivisionCode: 'TN', city: 'Chennai' });

			// Typed by the shopper, the right PIN brings its State as it does for a new address.
			const typing = form.setPostalCode('600001');
			pins.next(lookup({ pin: '600001', city: 'Chennai', subdivisionCode: 'TN', state: 'Tamil Nadu' }));
			await typing;
			expect(form.draft()).toMatchObject({ postalCode: '600001', subdivisionCode: 'TN', city: 'Chennai' });
			expect(form.pinFound()?.state).toBe('Tamil Nadu');
		});

		it('fills the State a saved address lacks, and marks a saved PIN the directory does not have', async () => {
			const { form } = open({ subdivisionCode: '' });
			pins.next(lookup({ pin: '400001', subdivisionCode: 'MH' }));
			await vi.waitFor(() => expect(form.draft().subdivisionCode).toBe('MH'));

			const unknown = open({ subdivisionCode: 'TN' }).form;
			pins.next(lookup({ pin: '400001', found: false }));
			await vi.waitFor(() => expect(unknown.pinNote()).toBe('unknown'));
			expect(unknown.draft().subdivisionCode).toBe('TN');
		});

		it('drops an answer that comes after the shopper has picked another country', async () => {
			const { form } = render();
			const typing = form.setPostalCode('700001');
			form.setCountry('GB');
			pins.next(lookup({}));
			await typing;
			expect(form.draft()).toMatchObject({ countryCode: 'GB', subdivisionCode: '', city: '' });
			expect(form.pinNote()).toBeNull();
		});

		it('says a PIN is unknown when the directory does not have it', async () => {
			const { form } = render();
			const typing = form.setPostalCode('999999');
			pins.next(lookup({ found: false }));
			await typing;
			expect(form.pinNote()).toBe('unknown');
			expect(form.pinFound()).toBeNull();
		});

		it('drops an empty answer and an answer for a PIN that was changed since', async () => {
			const { form } = render();
			const empty = form.setPostalCode('700001');
			pins.next(null);
			await empty;
			expect(form.pinNote()).toBeNull();

			const stale = form.setPostalCode('700001');
			form.set('postalCode', '700002');
			pins.next(lookup({}));
			await stale;
			expect(form.pinNote()).toBeNull();
			expect(form.draft().city).toBe('');
		});

		it('stays quiet when the lookup fails', async () => {
			const { form } = render({ pin: () => throwError(() => new Error('offline')) });
			await expect(form.setPostalCode('700001')).resolves.toBeUndefined();
			expect(form.pinNote()).toBeNull();
		});
	});
});

describe('names and addresses in capitals (brief 26 B10, NC)', () => {
	it('starts each word of the name and address lines with a capital when the field is left', () => {
		const { form } = render();
		form.draft.set({
			...EMPTY_ADDRESS,
			fullName: 'priya das',
			line1: '12 lake road, salt lake',
			landmark: "behind d'souza park",
			city: 'kolkata',
		});
		for (const field of ['fullName', 'line1', 'landmark', 'city'] as const) form.capitalise(field);
		expect(form.draft()).toMatchObject({
			fullName: 'Priya Das',
			line1: '12 Lake Road, Salt Lake',
			landmark: "behind D'souza Park",
			city: 'Kolkata',
		});
	});

	it('NC: the address lines keep the linking words small, even first; the name keeps the names rule', () => {
		const { form } = render();
		form.draft.set({
			...EMPTY_ADDRESS,
			fullName: 'near the lake',
			line1: 'flat 2b, 14 bose para lane, Next To The post office',
			landmark: 'opp sbi atm',
			city: 'kolkata',
		});
		for (const field of ['fullName', 'line1', 'landmark', 'city'] as const) form.capitalise(field);
		expect(form.draft()).toMatchObject({
			fullName: 'Near The Lake',
			line1: 'Flat 2b, 14 Bose Para Lane, next to the Post Office',
			landmark: 'opp Sbi Atm',
			city: 'Kolkata',
		});
	});
});

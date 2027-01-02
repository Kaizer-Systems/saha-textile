import { type ComponentFixture, TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GeoGateway } from '@core/geo/geo.gateway';

import { PostalAddressForm } from './postal-address-form';
import en from '../../../../../public/assets/i18n/en.json';

import type { AddressBox, RefusedBox } from '@shared/util/address-refusal';

const LISTS = {
	version: 'v1',
	countries: [
		{ code: 'IN', name: 'India', callingCode: '91' },
		{ code: 'GB', name: 'United Kingdom', callingCode: '44' },
		{ code: 'SG', name: 'Singapore', callingCode: '65' },
	],
	notOffered: [],
};
vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectCountryList: () => () => LISTS,
	injectGeoCountryQuery: (code: () => string | null) => ({
		data: () =>
			code() === 'SG'
				? { subdivisionLabel: 'state', postalCodeLabel: 'postal', subdivisions: [] }
				: {
						subdivisionLabel: 'state',
						postalCodeLabel: 'pin',
						subdivisions: [{ code: 'WB', name: 'West Bengal' }],
					},
	}),
}));

const HOME = {
	...{ fullName: 'Kavita Iyer', line1: '12 Rash Behari Avenue', line2: 'Flat 2', landmark: 'Park' },
	...{ city: 'Kolkata', subdivisionCode: 'WB', postalCode: '700026', countryCode: 'IN' },
	...{ callingCode: '91', mobile: '9831122334', altCallingCode: '91', altMobile: '9830000000' },
};
const box = (name: AddressBox, code: string): RefusedBox => ({ box: name, code, params: {} });

function form(refused: RefusedBox[], initial: object = HOME) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: GeoGateway, useValue: { pin: vi.fn(() => of(null)) } }],
	});
	const fixture: ComponentFixture<PostalAddressForm> = TestBed.createComponent(PostalAddressForm);
	const give = (name: 'initial' | 'refused', value: unknown) => {
		fixture.componentRef.setInput(name, value);
		fixture.detectChanges();
	};
	fixture.componentRef.setInput('initial', initial);
	give('refused', refused);
	const el = fixture.nativeElement as HTMLElement;
	/** Every sentence under a field, by what the field is called. */
	const said = () => {
		fixture.detectChanges();
		return Object.fromEntries(
			[...el.querySelectorAll('.invalid-feedback')].map((one) => [
				one.parentElement
					?.querySelector('label')
					?.textContent.trim()
					.split(/\s{2,}|\n/)[0],
				one.textContent.trim(),
			]),
		);
	};
	return { page: fixture.componentInstance, said, give };
}

describe('the boxes an address was refused for', () => {
	it('says under each box why, in its own words', () => {
		const letters = 'Please use English letters.';
		const { said } = form([
			...(['fullName', 'line1', 'line2', 'landmark', 'city'] as const).map((name) =>
				box(name, 'english_letters_only'),
			),
			box('countryCode', 'unknown_country'),
			box('mobile', 'mobile_india_ten_digits'),
			box('altMobile', 'alt_mobile_invalid'),
			box('postalCode', 'postal_code_shape'),
			box('subdivisionCode', 'pin_state_mismatch'),
		]);
		expect(said()).toEqual({
			'Full name': letters,
			Country: en.cno_error_unknown_country,
			'Mobile number': '10 digits, without the leading 0',
			'Second number (optional)': '10 digits, without the leading 0',
			'PIN code': 'A PIN code has 6 digits.',
			'House, building, street': letters,
			'Area (optional)': letters,
			'Landmark (optional)': letters,
			City: letters,
			State: 'This PIN code belongs to another State.',
		});
	});

	it('keeps the words until what they are about is changed, and only those go', () => {
		const { page, said } = form([
			box('city', 'english_letters_only'),
			box('mobile', 'mobile_invalid'),
			box('subdivisionCode', 'pin_state_mismatch'),
		]);
		page.set('line1', '14 Rash Behari Avenue');
		expect(Object.keys(said())).toEqual(['Mobile number', 'City', 'State']);
		page.set('callingCode', '65');
		expect(Object.keys(said())).toEqual(['City', 'State']);
		page.set('postalCode', '110001');
		expect(Object.keys(said())).toEqual(['City']);
		page.set('city', 'Howrah');
		expect(said()).toEqual({});
	});

	it('says a State with no list of its own under the country, and a reason without words in general ones', () => {
		const { said } = form([box('state', 'english_letters_only')], { ...HOME, countryCode: 'SG' });
		expect(said()).toEqual({ Country: 'State: Please use English letters.' });
		const other = form([box('state', 'state_required'), box('line1', 'too_long')]);
		expect(other.said()).toEqual({
			State: 'Pick one from the list.',
			'House, building, street': 'The address could not be saved',
		});
	});

	it('says a second refusal of an address changed meanwhile', () => {
		const { page, said, give } = form([box('city', 'english_letters_only')]);
		page.set('city', 'হাওড়া');
		expect(said()).toEqual({});
		give('refused', [box('city', 'english_letters_only')]);
		expect(Object.keys(said())).toEqual(['City']);
	});
});

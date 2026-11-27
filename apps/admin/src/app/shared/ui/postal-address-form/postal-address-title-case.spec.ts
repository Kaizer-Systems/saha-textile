import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GeoGateway } from '@core/geo/geo.gateway';

import { PostalAddressForm } from './postal-address-form';

/**
 * Names and addresses start each word with a capital when left (brief 26 B10): the full name, both address lines,
 * the area and the city of the address form used at checkout and in the address books. A PIN code or a mobile
 * number is left as typed.
 */

vi.mock('@core/geo/geo.gateway', async (original) => ({
	...(await original<typeof import('@core/geo/geo.gateway')>()),
	injectGeoCountryQuery: () => ({
		data: () => ({
			subdivisionLabel: 'state',
			postalCodeLabel: 'pin',
			subdivisions: [{ code: 'WB', name: 'West Bengal', gstStateCode: '19' }],
		}),
	}),
}));

function addressForm() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PostalAddressForm,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{
				provide: GeoGateway,
				useValue: {
					countries: vi.fn(() => of([{ code: 'IN', name: 'India', callingCode: '91' }])),
					pin: vi.fn(() => of({ pin: '700091', found: false })),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(PostalAddressForm);
	fixture.componentRef.setInput('idPrefix', 'ship');
	fixture.detectChanges();
	const field = (suffix: string) => fixture.nativeElement.querySelector(`#ship_${suffix}`) as HTMLInputElement;
	const typeAndLeave = (suffix: string, value: string) => {
		const box = field(suffix);
		box.value = value;
		box.dispatchEvent(new Event('input'));
		box.dispatchEvent(new Event('blur'));
		fixture.detectChanges();
		return box.value;
	};
	return { form: fixture.componentInstance, field, typeAndLeave };
}

describe('the address form’s names and lines on leaving (B10)', () => {
	it('capitalises each word of the full name, both lines, the area and the city, keeping the rest as typed', () => {
		const { form, typeAndLeave } = addressForm();
		expect([
			typeAndLeave('name', 'priya das'),
			typeAndLeave('line1', '12 lake road, salt lake'),
			typeAndLeave('line2', 'second floor, flat b'),
			typeAndLeave('landmark', 'near IIT gate'),
			typeAndLeave('city', 'kolkata'),
		]).toEqual(['Priya Das', '12 Lake Road, Salt Lake', 'Second Floor, Flat B', 'Near IIT Gate', 'Kolkata']);
		expect(form.draft()).toMatchObject({
			fullName: 'Priya Das',
			line1: '12 Lake Road, Salt Lake',
			line2: 'Second Floor, Flat B',
			landmark: 'Near IIT Gate',
			city: 'Kolkata',
		});
		// The rest of each word stays as typed.
		expect(typeAndLeave('name', 'ronald mcDonald')).toBe('Ronald McDonald');
		expect(form.draft().fullName).toBe('Ronald McDonald');
	});

	it('leaves the PIN code and the mobile number as typed', () => {
		const { form, typeAndLeave } = addressForm();
		expect([typeAndLeave('postal', '700091'), typeAndLeave('mobile', '98300 12345')]).toEqual([
			'700091',
			'98300 12345',
		]);
		expect(form.draft().postalCode).toBe('700091');
	});
});

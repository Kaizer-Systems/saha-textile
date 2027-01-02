import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { FormCustomer } from './form-customer';
import { newCustomerRefusal } from './new-customer-refusal';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

/** A refusal as the browser gets it: each issue's path as a list of its steps. */
const refused = (...issues: { path: string; code?: string; message?: string; params?: object }[]) =>
	new HttpErrorResponse({
		status: 400,
		error: {
			error: {
				code: 'validation_failed',
				message: 'Validation failed',
				issues: issues.map(({ path, message = 'In English', ...issue }) => ({
					...issue,
					message,
					path: path.split('.').filter(Boolean),
				})),
			},
		},
	});
const row = (id: string, country: string) =>
	({ id, fullName: 'Asha', line1: '1', city: 'X', postalCode: '1', country, isDefault: false }) as const;

describe('why a new customer was not saved', () => {
	const words = (lang: 'en' | 'bn') => ({
		getActiveLang: () => lang,
		translate: (key: string, params: Record<string, string> = {}) =>
			Object.entries(params).reduce(
				(text, [name, value]) => text.replace(`{{${name}}}`, value),
				String(({ en, bn }[lang] as Record<string, string>)[key] ?? `no words: ${key}`),
			),
	});
	const say = (error: unknown, lang: 'en' | 'bn' = 'en') =>
		newCustomerRefusal(
			error,
			[row('home', 'IN'), row('son', 'GB')],
			words(lang) as never,
			'As every page says it.',
		);

	it('says it at the box of the form it names, and only in the notice when it names none', () => {
		const notice = 'As every page says it.';
		expect(say(refused({ path: 'email', code: 'customer_identifier_taken' }))).toEqual({
			notice,
			at: { email: [notice] },
		});
		expect([refused({ path: '' }), new HttpErrorResponse({ status: 0 }), null].map((error) => say(error))).toEqual(
			Array.from({ length: 3 }, () => ({ notice, at: {} })),
		);
	});

	it('says at each address which of its boxes is wrong, and why where there are words for it', () => {
		const wrong = refused(
			{ path: 'addresses.0.postalCode', code: 'pin_unknown' },
			{ path: 'addresses.0.mobile', code: 'mobile_india_ten_digits' },
			{ path: 'addresses.1.countryCode', code: 'country_not_offered', params: { countryCode: 'GB' } },
			{ path: 'addresses.1.postalCode', code: 'postal_code_shape' },
			{ path: 'addresses.1.line1', message: 'english_letters_only' },
		);
		expect(say(wrong)).toEqual({
			notice: 'The address could not be saved',
			at: {
				home: [
					'PIN code: India Post doesn’t list this PIN code.',
					'Mobile number: 10 digits, without the leading 0',
				],
				son: [
					'Country: We don’t offer United Kingdom.',
					'The address could not be saved: Postcode',
					'The address could not be saved: House, building, street',
				],
			},
		});
		expect(say(wrong, 'bn').at['son']?.[0]).toBe('দেশ: আমরা এই দেশে পরিষেবা দিই না: যুক্তরাজ্য।');
	});

	it('has words for every box of an address, in both languages', () => {
		const boxes = ['label', 'fullName', 'line1', 'line2', 'landmark', 'city', 'state', 'subdivisionCode'];
		const wrong = refused(
			...[...boxes, 'postalCode', 'countryCode', 'mobile.number', 'altMobile'].map((box) => ({
				path: `addresses.0.${box}`,
			})),
		);
		for (const lang of ['en', 'bn'] as const) {
			const said = say(wrong, lang).at['home'] ?? [];
			expect(said).toHaveLength(12);
			expect(said.filter((text) => text.includes('no words'))).toEqual([]);
		}
	});
});

describe('the page of a new customer that is refused', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	const home = {
		...{ label: 'Home', fullName: 'Kavita Iyer', line1: '12 Rash Behari Avenue', city: 'Kolkata' },
		...{ state: 'West Bengal', subdivisionCode: 'WB', postalCode: '999999', countryCode: 'IN' },
		...{ mobile: { countryCallingCode: '91', number: '9831122334' }, isDefault: true },
	};

	async function pressed(refusal: HttpErrorResponse) {
		const create = vi.fn(() => throwError(() => refusal));
		const shop = new ShopAnswers();
		shop.answers.set('geo/countries', { version: '1', countries: [], notOffered: [] });
		const opened = await openForm(shop, FormCustomer, {
			inputs: { type: 'create' },
			providers: [{ provide: AdminCustomersGateway, useValue: { create } }],
		});
		const { page, el, settle } = opened;
		vi.spyOn(TestBed.inject(NgbModal), 'open').mockReturnValue({
			componentInstance: { start: vi.fn() },
			result: Promise.resolve(home),
		} as never);
		page.openAddressModal();
		page.form.patchValue({ displayName: 'Kavita Iyer', email: 'k@example.test', phone: '9831122334' });
		await settle();
		el.querySelector<HTMLButtonElement>('#customer_btn')?.click();
		await settle();
		const shown = () => [...el.querySelectorAll('.invalid-feedback')].map((one) => one.textContent.trim());
		return { ...opened, create, shown, notices: TestBed.inject(NotificationService).showError };
	}

	it('says it on the address’s own card, keeps what was typed, and takes it away once that address is changed', async () => {
		const { page, el, settle, shown, notices, create } = await pressed(
			refused({ path: 'addresses.0.postalCode', code: 'pin_unknown' }),
		);
		expect(shown()).toEqual(['addr_postal_pin: ord_pin_unknown']);
		expect(el.querySelector('.delivery-address-box .invalid-feedback')).not.toBeNull();
		expect(notices).toHaveBeenCalledExactlyOnceWith('cust_address_not_saved');
		expect(page.addresses()).toMatchObject([{ label: 'Home', postalCode: '999999' }]);
		expect(page.form.value).toMatchObject({ displayName: 'Kavita Iyer', phone: '9831122334' });
		page.openAddressModal(page.addresses()[0] as never);
		await settle();
		expect(shown()).toEqual([]);
		create.mockReturnValueOnce(of({ id: 'c9' }) as never);
		el.querySelector<HTMLButtonElement>('#customer_btn')?.click();
		await settle();
		expect([create.mock.calls.length, page.addresses()]).toEqual([2, []]);
	});

	it.each(['displayName', 'email', 'phone'])('says it under %s, until something is typed', async (box) => {
		const { page, settle, shown, el, notices } = await pressed(
			refused({ path: box, code: 'customer_identifier_taken' }),
		);
		const words = 'refused_customer_identifier_taken';
		expect(shown()).toEqual([words]);
		const field = el.querySelector(`[formcontrolname="${box}"]`)?.closest('app-form-fields');
		expect(field?.querySelector('.invalid-feedback')?.textContent).toBe(words);
		expect(notices).toHaveBeenCalledExactlyOnceWith(words);
		page.form.patchValue({ email: 'kavita@example.test' });
		await settle();
		expect(shown()).toEqual([]);
	});
});

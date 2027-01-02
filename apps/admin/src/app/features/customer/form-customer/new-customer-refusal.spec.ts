import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { FormCustomer } from './form-customer';
import { newCustomerRefusal } from './new-customer-refusal';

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
const row = (id: string) => ({ id });

describe('why a new customer was not saved', () => {
	const say = (error: unknown) =>
		newCustomerRefusal(
			error,
			[row('home'), row('son')],
			{ translate: (key: string) => key } as never,
			'As every page says it.',
		);

	it('says it at the box of the form it names, and only in the notice when it names none', () => {
		const notice = 'As every page says it.';
		expect(say(refused({ path: 'email', code: 'customer_identifier_taken' }))).toEqual({
			notice,
			at: { email: notice },
			addresses: {},
		});
		expect([refused({ path: '' }), new HttpErrorResponse({ status: 0 }), null].map((error) => say(error))).toEqual(
			Array.from({ length: 3 }, () => ({ notice, at: {}, addresses: {} })),
		);
	});

	it('names the refused boxes of each address, by the address’s own row', () => {
		const wrong = refused(
			{ path: 'addresses.0.postalCode', code: 'pin_unknown' },
			{ path: 'addresses.1.countryCode', code: 'country_not_offered', params: { countryCode: 'GB' } },
			{ path: 'addresses.1.line1', message: 'english_letters_only' },
		);
		expect(say(wrong)).toEqual({
			notice: 'cust_address_not_saved',
			at: {},
			addresses: {
				home: [{ box: 'postalCode', code: 'pin_unknown', params: {} }],
				son: [
					{ box: 'countryCode', code: 'country_not_offered', params: { countryCode: 'GB' } },
					{ box: 'line1', code: 'english_letters_only', params: {} },
				],
			},
		});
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

	async function pressed(refusal: HttpErrorResponse, permissions = ['customer.create', 'customer.update']) {
		const create = vi.fn(() => throwError(() => refusal));
		const shop = new ShopAnswers();
		shop.answers.set('geo/countries', { version: '1', countries: [], notOffered: [] });
		const opened = await openForm(shop, FormCustomer, {
			inputs: { type: 'create' },
			providers: [
				{ provide: AdminCustomersGateway, useValue: { create } },
				{ provide: AuthStore, useValue: { permissions: () => permissions } },
			],
		});
		const { page, el, settle } = opened;
		const start = vi.fn();
		vi.spyOn(TestBed.inject(NgbModal), 'open').mockReturnValue({
			componentInstance: { start },
			result: Promise.resolve(home),
		} as never);
		page.openAddressModal();
		page.form.patchValue({ displayName: 'Kavita Iyer', email: 'k@example.test', phone: '9831122334' });
		await settle();
		el.querySelector<HTMLButtonElement>('#customer_btn')?.click();
		await settle();
		const shown = () => [...el.querySelectorAll('.invalid-feedback')].map((one) => one.textContent.trim());
		return { ...opened, create, shown, start, notices: TestBed.inject(NotificationService).showError };
	}

	it('says it on the address’s own card, keeps what was typed, and takes it away once that address is changed', async () => {
		const { page, el, settle, shown, notices, create, start } = await pressed(
			refused(
				{ path: 'addresses.0.postalCode', code: 'pin_unknown' },
				{ path: 'addresses.0.mobile', code: 'mobile_india_ten_digits' },
				{ path: 'addresses.0.altMobile', code: 'alt_mobile_invalid' },
				{ path: 'addresses.0.line1', message: 'english_letters_only' },
			),
		);
		// Each at the line of the card that shows it: the address, its postal code, its phone.
		expect(shown()).toEqual([
			'addr_line1: addr_problem_english_letters',
			'addr_postal_pin: ord_pin_unknown',
			'addr_mobile: addr_mobile_india',
			'addr_alt_mobile: addr_problem_number',
		]);
		expect(el.querySelector('.delivery-address-box .invalid-feedback')).not.toBeNull();
		expect(notices).toHaveBeenCalledExactlyOnceWith('cust_address_not_saved');
		expect(page.addresses()).toMatchObject([{ label: 'Home', postalCode: '999999' }]);
		expect(page.form.value).toMatchObject({ displayName: 'Kavita Iyer', phone: '9831122334' });
		page.openAddressModal(page.addresses()[0] as never);
		// The pop-up says the same under its own boxes.
		expect(start.mock.lastCall?.[0].refused).toHaveLength(4);
		await settle();
		expect(shown()).toEqual([]);
		create.mockReturnValueOnce(of({ id: 'c9' }) as never);
		el.querySelector<HTMLButtonElement>('#customer_btn')?.click();
		await settle();
		expect([create.mock.calls.length, page.addresses()]).toEqual([2, []]);
	});

	it('asks for no address of who may add a customer but not change one', async () => {
		const taken = refused({ path: 'email', code: 'customer_identifier_taken' });
		const may = await pressed(taken);
		expect(may.el.textContent).toContain('cust_add_address');
		TestBed.resetTestingModule();
		const mayNot = await pressed(taken, ['customer.create']);
		expect(mayNot.el.textContent).not.toContain('cust_add_address');
		expect(mayNot.el.querySelector('#customer_btn')).not.toBeNull();
	});

	it.each([
		['displayName', 'customer_identifier_taken'],
		['email', 'customer_identifier_taken'],
		['phone', 'phone_number_is_invalid'],
	])('says it under %s, until something is typed: %s', async (box, code) => {
		const { page, settle, shown, el, notices } = await pressed(refused({ path: box, code }));
		const words = `refused_${code}`;
		expect(shown()).toEqual([words]);
		const field = el.querySelector(`[formcontrolname="${box}"]`)?.closest('app-form-fields');
		expect(field?.querySelector('.invalid-feedback')?.textContent).toBe(words);
		expect(notices).toHaveBeenCalledExactlyOnceWith(words);
		page.form.patchValue({ email: 'kavita@example.test' });
		await settle();
		expect(shown()).toEqual([]);
	});
});

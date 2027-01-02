import { HttpClient } from '@angular/common/http';
import { Directive, forwardRef, NO_ERRORS_SCHEMA, PLATFORM_ID, signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { type ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { NEVER, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { AuthStore } from '@core/state/auth.store';
import { AuthService } from '@data-access/services/auth.service';
import { NotificationService } from '@data-access/services/notification.service';
import { SocialSignIn } from '@shared/ui/social-sign-in/social-sign-in';

import { ForgotPassword } from './forgot-password/forgot-password';
import { Login } from './login/login';
import { Otp } from './otp/otp';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { CountryListResponse } from '@saha-textile/contracts';

const lists = signal<CountryListResponse>({ version: '', countries: [], notOffered: [] });
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));

/** The phone-code picker's place in the form: the form sets its code, and it draws nothing. */
@Directive({
	selector: 'select2',
	providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => CodePickerDirective), multi: true }],
})
class CodePickerDirective implements ControlValueAccessor {
	writeValue(): void {}
	registerOnChange(): void {}
	registerOnTouched(): void {}
}

/** Signing in by phone or with a code: what the form can't send, it says under the box. */

const SAID = {
	en: {
		needed: 'Phone number is required',
		india: 'Type a 10-digit Indian mobile number.',
		abroad: 'Check the number: it doesn’t fit that country.',
		digits: 'Type all 6 digits of the code.',
	},
	bn: {
		needed: 'ফোন নম্বর দেওয়া আবশ্যক',
		india: '10 সংখ্যার ভারতীয় মোবাইল নম্বর লিখুন।',
		abroad: 'নম্বরটা দেখে নিন: ওই দেশের নম্বরের সঙ্গে মিলছে না।',
		digits: 'কোডের 6টি সংখ্যাই লিখুন।',
	},
};

const store = {
	error: signal(null),
	pending: signal(false),
	isResolving: signal(false),
	requestLoginOtp: vi.fn(async () => true),
	loginWithPassword: vi.fn(async () => false),
	verifyLoginOtp: vi.fn(async () => false),
	requestPasswordReset: vi.fn(async () => true),
};
beforeEach(() => vi.clearAllMocks());

function draw<T>(type: Type<T>, lang: 'en' | 'bn') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			type,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			{ provide: PLATFORM_ID, useValue: 'browser' },
			{ provide: AuthStore, useValue: store },
			{ provide: AuthService, useValue: {} },
			{ provide: HttpClient, useValue: {} },
			{ provide: StorefrontAuthGateway, useValue: { sessionNotice: () => of(null) } },
			{ provide: NotificationService, useValue: { alertSubject: NEVER } },
		],
	});
	TestBed.overrideComponent(Login, {
		remove: { imports: [SocialSignIn, Select2] },
		add: { imports: [CodePickerDirective], schemas: [NO_ERRORS_SCHEMA] },
	});
	TestBed.overrideComponent(ForgotPassword, {
		remove: { imports: [Select2] },
		add: { imports: [CodePickerDirective], schemas: [NO_ERRORS_SCHEMA] },
	});
	vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
	const fixture = TestBed.createComponent(type);
	fixture.detectChanges();
	return fixture;
}

const on = (fixture: ComponentFixture<unknown>) => {
	const page = fixture.nativeElement as HTMLElement;
	const box = (selector: string) => page.querySelector(selector) as HTMLInputElement;
	return {
		box,
		type: (selector: string, text: string) => {
			box(selector).value = text;
			box(selector).dispatchEvent(new Event('input'));
			fixture.detectChanges();
		},
		press: async () => {
			page.querySelector('form')?.dispatchEvent(new Event('submit'));
			await fixture.whenStable();
			fixture.detectChanges();
		},
		lines: () => [...page.querySelectorAll('.invalid-feedback')].map((line) => line.textContent?.trim()),
		readWith: (selector: string) =>
			page.querySelector(`#${box(selector).getAttribute('aria-describedby')}`)?.textContent?.trim(),
	};
};

describe.each(['en', 'bn'] as const)('what a sign-in form can’t send, in %s', (lang) => {
	const said = SAID[lang];

	it.each([
		['Log in', Login],
		['Forgot password', ForgotPassword],
	] as const)('%s takes a phone as people type it, and says when it can’t be one', async (_page, type) => {
		const fixture = draw(type as Type<Login | ForgotPassword>, lang);
		const { box, type: typed, press, lines, readWith } = on(fixture);
		fixture.componentInstance.selectChannel('phone');
		fixture.detectChanges();
		const sent = () =>
			type === Login
				? store.loginWithPassword.mock.calls.map(
						([body]: unknown[]) => (body as { identifier: string }).identifier,
					)
				: store.requestPasswordReset.mock.calls.map(([identifier]: unknown[]) => identifier);
		if (type === Login) typed('#password', 'a password');

		typed('#phone', '98300 1234');
		expect(lines()).toEqual([]);
		await press();
		expect(lines()).toEqual([said.india]);
		expect(readWith('#phone')).toBe(said.india);
		expect(sent()).toEqual([]);

		// The same digits are judged again when the country's code changes.
		fixture.componentInstance.form.patchValue({ country_code: '44' });
		fixture.detectChanges();
		expect(lines()).toEqual([]);
		typed('#phone', '12');
		expect(lines()).toEqual([said.abroad]);

		typed('#phone', '');
		expect(lines()).toEqual([said.needed]);
		expect(box('#phone').hasAttribute('aria-describedby')).toBe(false);

		fixture.componentInstance.form.patchValue({ country_code: '91' });
		for (const phone of ['98300 12345', '+91 98300 12345']) {
			typed('#phone', phone);
			expect(lines()).toEqual([]);
			await press();
		}
		expect(sent()).toEqual(['+919830012345', '+919830012345']);
	});

	it.each([
		['Log in', Login, '#email'],
		['the code page', Otp, '#otp-email'],
	] as const)('%s says how many digits the code has', async (_page, type, email) => {
		const fixture = draw(type as Type<Login | Otp>, lang);
		const { type: typed, press, lines, readWith, box } = on(fixture);
		if (type === Login) (fixture.componentInstance as Login).selectMethod('code');
		typed(email, 'asha@example.test');
		await press();
		const code = '.inner-otp input';
		expect(lines()).toEqual([]);

		await press();
		expect(lines()).toEqual([said.digits]);
		typed(code, '123');
		expect(lines()).toEqual([said.digits]);
		expect(readWith(code)).toBe(said.digits);
		expect(store.verifyLoginOtp).not.toHaveBeenCalled();

		typed(code, '123456');
		expect(lines()).toEqual([]);
		expect(box(code).hasAttribute('aria-describedby')).toBe(false);
		await press();
		expect(store.verifyLoginOtp).toHaveBeenCalledWith(
			expect.objectContaining({ identifier: 'asha@example.test', code: '123456' }),
		);
	});
});

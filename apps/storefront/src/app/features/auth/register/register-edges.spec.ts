import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { ProviderSdkLoader } from '@core/auth/provider-sdk.loader';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { Register } from './register';

import type { CountryListResponse, ListedCountry } from '@saha-textile/contracts';

/** The server's one list: three countries we offer and two we don't. */
const listed = (code: string, name: string, callingCode: string): ListedCountry => ({
	code,
	name,
	callingCode,
	phoneCode: callingCode,
	mobileLengths: [],
	subdivisionLabel: 'state',
	postalCodeLabel: 'postal',
	postalCodeRequired: false,
	postalCodePattern: null,
	hasSubdivisions: false,
});
const LISTS: CountryListResponse = {
	version: 'v1',
	countries: [listed('IN', 'India', '91'), listed('SG', 'Singapore', '65'), listed('US', 'United States', '1')],
	notOffered: [listed('CW', 'Curaçao', '599'), listed('SM', 'San Marino', '378')],
};
const NO_LISTS: CountryListResponse = { version: '', countries: [], notOffered: [] };
const lists = signal<CountryListResponse>(LISTS);
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));

const fieldState = (value: string | null, overrides: Record<string, unknown> = {}) => ({
	value,
	verified: false,
	locked: false,
	sendsRemaining: 5,
	resendAvailableAt: null,
	codeSent: false,
	...overrides,
});
const record = (overrides: Record<string, unknown> = {}) => ({
	origin: 'password',
	email: fieldState('a@b.co'),
	phone: fieldState(null),
	displayName: null,
	complete: false,
	expiresAt: new Date(Date.now() + 60_000).toISOString(),
	...overrides,
});
const refused = () => throwError(() => ({ error: { code: 'too_many_requests' } }));
/** The API holds no sign-up for this browser any more. */
const ended = () => throwError(() => ({ error: { issues: [{ code: 'signup_expired' }] } }));

const render = async (pending: unknown = null, platform = 'browser') => {
	const gateway = {
		currentSignup: vi.fn(() => of<unknown>(pending)),
		discardSignup: vi.fn(() => of(undefined)),
		startSignup: vi.fn(() => of<unknown>(record())),
		updateSignupField: vi.fn(() => of<unknown>(record())),
		requestSignupOtp: vi.fn(() => of<unknown>(record())),
		verifySignupOtp: vi.fn(() => of<unknown>({ state: record(), existingAccount: false, accountUsable: false })),
	};
	const store = {
		error: vi.fn((): string | null => null),
		pending: vi.fn(() => false),
		finaliseSignup: vi.fn(async () => true),
		signInFromSignup: vi.fn(async () => true),
	};
	const router = { navigateByUrl: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: StorefrontAuthGateway, useValue: gateway },
			{ provide: ProviderSdkLoader, useValue: { revokeGoogleGrant: async () => true } },
			{ provide: AuthStore, useValue: store },
			{ provide: Router, useValue: router },
			{ provide: PLATFORM_ID, useValue: platform },
			{
				provide: TranslocoService,
				useValue: {
					selectTranslate: () => of('Title'),
					getActiveLang: () => 'de',
					translate: (key: string) => key,
				},
			},
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
		],
	});
	TestBed.overrideComponent(Register, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Register);
	fixture.detectChanges();
	await fixture.whenStable();
	return { screen: fixture.componentInstance, gateway, store, router };
};
const email = (screen: Register, value: string) => screen.form.patchValue({ email: value });

afterEach(() => lists.set(LISTS));

describe('Register phone codes (Countries we don’t offer)', () => {
	const codes = (screen: Register) => screen.codes().map((option) => option.value);

	it('lists the codes of the countries we offer', async () => {
		expect(codes((await render()).screen)).toEqual(['91', '65', '1']);
	});

	it('keeps India’s code while the list has not come, and the code of a number the server already holds', async () => {
		lists.set(NO_LISTS);
		const { screen } = await render(record({ phone: fieldState('+59991234567') }));
		expect(codes(screen)).toEqual(['599']);
		expect(screen.form.getRawValue()).toMatchObject({ country_code: '599', phone: '91234567' });
		lists.set(LISTS);
		expect(codes(screen)).toEqual(['599', '91', '65', '1']);
	});

	it('says which country we don’t offer, in the page’s language, and clears it with the next refusal', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ name: 'Asha', email: 'a@b.co', country_code: '378', phone: '66661212' });
		const issue = { code: 'country_not_offered', params: { country: 'San Marino', countryCode: 'SM' } };
		gateway.startSignup.mockReturnValueOnce(throwError(() => ({ error: { error: { issues: [issue] } } })));
		await screen.verify('phone');
		expect(screen.refusal()).toBe('country_not_offered');
		expect(screen.refusalWords()).toEqual({ country: new Intl.DisplayNames(['de'], { type: 'region' }).of('SM') });
		gateway.startSignup.mockReturnValueOnce(refused());
		await screen.verify('phone');
		expect(screen.refusalWords()).toEqual({});
	});
});

describe('Register’s phone box', () => {
	/** What is sent for a number typed beside a code. */
	const sentFor = async (country_code: string, phone: string) => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ email: '', country_code, phone });
		await screen.verify('phone');
		return (gateway.startSignup.mock.calls as unknown as [{ phone?: string }][])[0]?.[0].phone;
	};

	it.each([
		['91', '98300 12345', '+919830012345'],
		['91', '৯৮৩০০ ১২৩৪৫', '+919830012345'],
		['44', ' +91 98300-12345 ', '+919830012345'],
		['44', '07700 900123', '+4407700900123'],
		// Not a number of its country: the server says so.
		['91', '98300', '+9198300'],
	])('sends a number with its code, as it was typed or pasted: +%s, %s', async (code, typed, sent) => {
		expect(await sentFor(code, typed)).toBe(sent);
	});

	it('sends nothing that is not a number, and says so at the box', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ phone: 'call me' });
		await screen.verify('phone');
		expect(gateway.startSignup).not.toHaveBeenCalled();
		expect(screen.form.get('phone')).toMatchObject({ touched: true, errors: { pattern: expect.anything() } });
	});

	it('shows the number the server read, and asks for the code sent to it', async () => {
		const { screen, gateway } = await render();
		const read = record({ phone: fieldState('+447700900123', { codeSent: true }) });
		gateway.startSignup.mockReturnValue(of(read));
		gateway.requestSignupOtp.mockReturnValue(of(read));
		lists.set({ ...LISTS, countries: [...LISTS.countries, listed('GB', 'United Kingdom', '44')] });
		screen.form.patchValue({ country_code: '44', phone: '07700 900123' });
		await screen.verify('phone');
		expect(screen.form.getRawValue()).toMatchObject({ country_code: '44', phone: '7700900123' });
		expect(screen.codeSentFor('phone')).toBe(true);
	});
});

describe('Register on the server', () => {
	it('asks nothing, because only a browser holds the signup cookie', async () => {
		const { gateway } = await render(null, 'server');
		expect(gateway.currentSignup).not.toHaveBeenCalled();
	});
});

describe('Register reading the record', () => {
	it('names the provider and exposes the phone state', async () => {
		const { screen } = await render(record({ origin: 'google', phone: fieldState('+919000000000') }));
		expect(screen.providerKey()).toBe('provider_google');
		expect(screen.phoneState()?.value).toBe('+919000000000');
		expect(screen.form.getRawValue()).toMatchObject({ country_code: '91', phone: '9000000000' });
	});

	it('has no field state before a signup exists', async () => {
		const { screen } = await render();
		expect(screen.emailState()).toBeNull();
		expect(screen.phoneState()).toBeNull();
	});

	it('keeps a number it cannot split, and accepts one without a plus', async () => {
		const odd = await render(record({ phone: fieldState('+0000') }));
		expect(odd.screen.form.getRawValue()).toMatchObject({ country_code: '91', phone: '0000' });
		const plain = await render(record({ phone: fieldState('919000000000') }));
		expect(plain.screen.form.getRawValue()).toMatchObject({ country_code: '91', phone: '9000000000' });
	});

	it('keeps what was typed when the server has nothing for a field', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ name: 'Typed', email: 'typed@b.co' });
		gateway.startSignup.mockReturnValue(of(record({ displayName: null, email: fieldState(null) })));
		gateway.requestSignupOtp.mockReturnValue(of(record({ displayName: null, email: fieldState(null) })));
		await screen.verify('email');
		expect(screen.form.getRawValue()).toMatchObject({ name: 'Typed', email: 'typed@b.co' });
		screen.form.patchValue({ name: null, email: null });
		await screen.verify('phone');
	});

	it('flags a password mismatch once the confirmation was touched', async () => {
		const { screen } = await render();
		screen.form.patchValue({ password: 'long-enough-password', password_confirmation: 'other' });
		expect(screen.passwordMatchError).toBeFalsy();
		screen.form.get('password_confirmation')?.markAsTouched();
		expect(screen.passwordMatchError).toBe(true);
	});
});

describe('Register code box', () => {
	it('follows the phone value as well as the address', async () => {
		const { screen } = await render(
			record({
				email: fieldState('a@b.co', { codeSent: true }),
				phone: fieldState('+919000000000', { codeSent: true }),
			}),
		);
		expect(screen.codeSentFor('email')).toBe(true);
		expect(screen.codeSentFor('phone')).toBe(true);
		screen.form.patchValue({ phone: '9111111111' });
		expect(screen.codeSentFor('phone')).toBe(false);
	});

	it('closes when the box it belongs to is emptied', async () => {
		const { screen } = await render(
			record({
				email: fieldState('a@b.co', { codeSent: true }),
				phone: fieldState('+919000000000', { codeSent: true }),
			}),
		);
		screen.form.patchValue({ email: null, phone: null });
		expect([screen.codeSentFor('email'), screen.codeSentFor('phone')]).toEqual([false, false]);
	});
});

describe('Register.verify', () => {
	it('stops on an invalid field, or while busy', async () => {
		const { screen, gateway } = await render();
		email(screen, 'not-an-address');
		await screen.verify('email');
		email(screen, 'a@b.co');
		screen.busyField.set('phone');
		await screen.verify('email');
		expect(gateway.startSignup).not.toHaveBeenCalled();
	});

	it('starts the signup, then sends a code', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ name: 'Asha', email: 'a@b.co', phone: '9000000000' });
		// The offers box no longer rides the first Verify: it goes with Sign Up (consent brief, 23 Dec 2026).
		screen.offers.setValue(true);
		await screen.verify('email');
		expect(gateway.startSignup).toHaveBeenCalledWith({
			email: 'a@b.co',
			phone: '+919000000000',
			displayName: 'Asha',
		});
		expect(gateway.requestSignupOtp).toHaveBeenCalledWith('email');
		expect(screen.busyField()).toBeNull();
	});

	it('sends no empty display name', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ name: '', email: 'a@b.co' });
		await screen.verify('email');
		expect(gateway.startSignup.mock.lastCall).toBeDefined();
		expect((gateway.startSignup.mock.lastCall as unknown[])[0]).toMatchObject({ displayName: undefined });
	});

	it('updates the field of a signup already in flight', async () => {
		const { screen, gateway } = await render(record());
		email(screen, 'new@b.co');
		await screen.verify('email');
		expect(gateway.updateSignupField).toHaveBeenCalledWith('email', 'new@b.co');
		screen.form.patchValue({ phone: '9000000000', country_code: null });
		await screen.verify('phone');
		expect(gateway.updateSignupField).toHaveBeenLastCalledWith('phone', '+919000000000');
	});

	it('begins a new sign-up when the open one has ended, with what was typed', async () => {
		const { screen, gateway } = await render(record({ email: fieldState('a@b.co', { verified: true }) }));
		screen.form.patchValue({ name: 'Asha', phone: '9000000000' });
		gateway.updateSignupField.mockReturnValue(ended());
		await screen.verify('phone');
		expect(gateway.startSignup).toHaveBeenCalledExactlyOnceWith({
			email: 'a@b.co',
			phone: '+919000000000',
			displayName: 'Asha',
		});
		expect(gateway.requestSignupOtp).toHaveBeenCalledExactlyOnceWith('phone');
		expect(screen.refusal()).toBeNull();
		// The new sign-up has no proof of the email yet, and the page shows what the server says.
		expect(screen.emailState()?.verified).toBe(false);
	});

	it('says that a Google sign-up has ended, and is ready for another', async () => {
		const google = record({ origin: 'google', email: fieldState('a@b.co', { verified: true, locked: true }) });
		const { screen, gateway } = await render(google);
		screen.form.patchValue({ phone: '9000000000' });
		gateway.updateSignupField.mockReturnValue(ended());
		await screen.verify('phone');
		expect(gateway.startSignup).not.toHaveBeenCalled();
		expect([screen.refusal(), screen.signup(), screen.showSocial()]).toEqual(['signup_expired', null, true]);
		expect([screen.form.get('email')?.enabled, screen.form.get('password')?.enabled]).toEqual([true, true]);
		await screen.verify('phone');
		expect(gateway.startSignup).toHaveBeenCalledTimes(1);
	});

	it('shows a refusal and frees the button', async () => {
		const { screen, gateway } = await render(record());
		gateway.requestSignupOtp.mockReturnValue(refused());
		await screen.verify('email');
		expect(screen.refusal()).toBe('too_many_requests');
		expect(screen.busyField()).toBeNull();
	});
});

describe('Register.submitCode', () => {
	it('ignores a second press', async () => {
		const { screen, gateway } = await render(record());
		screen.busyField.set('email');
		await screen.submitCode('email', '123456');
		expect(gateway.verifySignupOtp).not.toHaveBeenCalled();
	});

	it('adopts the answer when no account exists', async () => {
		const { screen } = await render(record());
		await screen.submitCode('email', '123456');
		expect(screen.existingAccount()).toBe(false);
		expect(screen.refusal()).toBeNull();
	});

	it('explains an account that cannot be entered', async () => {
		const { screen, gateway } = await render(record());
		gateway.verifySignupOtp.mockReturnValue(of({ state: record(), existingAccount: true, accountUsable: false }));
		await screen.submitCode('email', '123456');
		expect(screen.refusal()).toBe('account_not_accessible');
		expect(screen.existingAccountField()).toBeNull();
	});

	it('lets go of a sign-up that ended while the code was typed', async () => {
		const later = new Date(Date.now() + 25_000).toISOString();
		const waiting = record({ email: fieldState('a@b.co', { codeSent: true, resendAvailableAt: later }) });
		const { screen, gateway } = await render(waiting);
		screen.changeField('email');
		gateway.verifySignupOtp.mockReturnValue(ended());
		await screen.submitCode('email', '123456');
		expect([screen.refusal(), screen.signup()]).toEqual(['signup_expired', null]);
		expect([screen.resend.email.waiting, screen.editing.email()]).toEqual([false, false]);
		expect(screen.form.getRawValue().email).toBe('a@b.co');
	});

	it('shows a refused code', async () => {
		const { screen, gateway } = await render(record());
		gateway.verifySignupOtp.mockReturnValue(refused());
		await screen.submitCode('email', '000000');
		expect(screen.refusal()).toBe('too_many_requests');
	});
});

describe('Register.signInToExisting', () => {
	it('does nothing without a proven field, or while busy', async () => {
		const { screen, store } = await render(record());
		await screen.signInToExisting();
		screen.existingAccountField.set('email');
		store.pending.mockReturnValue(true);
		await screen.signInToExisting();
		expect(store.signInFromSignup).not.toHaveBeenCalled();
	});

	it('explains a refused sign-in', async () => {
		const { screen, store } = await render(record());
		screen.existingAccountField.set('email');
		store.signInFromSignup.mockResolvedValue(false);
		await screen.signInToExisting();
		expect(screen.refusal()).toBe('registration_failed');
		store.error.mockReturnValue('expired');
		screen.existingAccountField.set('email');
		await screen.signInToExisting();
		expect(screen.refusal()).toBe('expired');
	});
});

describe('Register.useDifferentDetails', () => {
	it('reopens the matched field, or just clears the message', async () => {
		const { screen } = await render(record());
		screen.refusal.set('signup_identifier_taken');
		screen.useDifferentDetails();
		expect(screen.refusal()).toBeNull();
		screen.existingAccountField.set('phone');
		screen.useDifferentDetails();
		expect(screen.existingAccountField()).toBeNull();
	});
});

describe('Register empty controls', () => {
	it('leaves out what is not filled in, whichever field is verified first', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ name: null, email: null, phone: '9000000000' });
		await screen.verify('phone');
		expect(gateway.startSignup).toHaveBeenLastCalledWith({
			email: undefined,
			phone: '+919000000000',
			displayName: undefined,
		});
		const second = await render();
		second.screen.form.patchValue({ email: 'a@b.co', phone: null });
		await second.screen.verify('email');
		expect(second.gateway.startSignup).toHaveBeenLastCalledWith({
			email: 'a@b.co',
			phone: undefined,
			displayName: undefined,
		});
	});

	it('leaves out an email that shows an error, so the phone can be verified', async () => {
		const { screen, gateway } = await render();
		screen.form.patchValue({ email: 'a@', phone: '9000000000' });
		await screen.verify('phone');
		expect(gateway.startSignup).toHaveBeenLastCalledWith(expect.objectContaining({ email: undefined }));
	});

	it('adopts a record with nothing in it over an empty form', async () => {
		const { screen, gateway } = await render();
		const empty = record({ displayName: null, email: fieldState(null) });
		gateway.startSignup.mockReturnValue(of(empty));
		gateway.requestSignupOtp.mockReturnValue(of(empty));
		screen.form.patchValue({ name: null, email: null, phone: '9000000000' });
		await screen.verify('phone');
		expect(screen.form.getRawValue()).toMatchObject({ name: '', email: '' });
	});
});

describe('Register.submit', () => {
	const ready = async () => {
		const verified = fieldState('a@b.co', { verified: true });
		const parts = await render(
			record({ email: verified, phone: fieldState('+919000000000', { verified: true }), complete: true }),
		);
		parts.screen.tnc.setValue(true);
		parts.screen.form.patchValue({
			name: 'Asha',
			password: 'long-enough-password',
			password_confirmation: 'long-enough-password',
		});
		return parts;
	};

	it('stops without consent, or while busy', async () => {
		const noConsent = await ready();
		noConsent.screen.tnc.setValue(false);
		await noConsent.screen.submit();
		expect(noConsent.store.finaliseSignup).not.toHaveBeenCalled();
		const busy = await ready();
		busy.store.pending.mockReturnValue(true);
		await busy.screen.submit();
		expect(busy.store.finaliseSignup).not.toHaveBeenCalled();
	});

	it('sends the name as it stands when Sign Up is pressed', async () => {
		const { screen, store, gateway } = await ready();
		screen.form.patchValue({ name: 'Asha Sen ' });
		// An answer of the server never puts back the name the sign-up began with.
		gateway.verifySignupOtp.mockReturnValue(
			of({ state: { ...screen.signup(), displayName: 'Ash' }, existingAccount: false, accountUsable: true }),
		);
		await screen.submitCode('phone', '123456');
		await screen.submit();
		expect(store.finaliseSignup).toHaveBeenCalledWith(expect.objectContaining({ displayName: 'Asha Sen' }));
	});

	it.each([['   '], [null], ['আশা']])('stops at a name it cannot use (%s), and its box says why', async (typed) => {
		const { screen, store } = await ready();
		screen.form.patchValue({ name: typed });
		await screen.submit();
		expect(store.finaliseSignup).not.toHaveBeenCalled();
		const box = screen.form.get('name');
		expect(box?.touched).toBe(true);
		expect(box?.errors).toEqual(typed === 'আশা' ? { englishLetters: true } : { required: true });
	});

	it('says that the name is missing once it is all that is missing', async () => {
		const waiting = await render(record());
		expect(waiting.screen.form.get('name')?.touched).toBe(false);
		const { screen } = await render(record({ complete: true }));
		expect(screen.form.get('name')?.touched).toBe(true);
	});

	it('sends empty text for a password control that holds nothing', async () => {
		const { screen, store } = await ready();
		screen.form.patchValue({ password: null });
		await screen.submit();
		// A page in a language with no consent words of its own sends none, so the API keeps English.
		expect(store.finaliseSignup).toHaveBeenCalledWith(
			expect.objectContaining({ password: '', termsAccepted: true, offers: false, locale: undefined }),
		);
	});

	it('reports a generic refusal when the store has no code', async () => {
		const { screen, store } = await ready();
		store.finaliseSignup.mockResolvedValue(false);
		await screen.submit();
		expect(screen.refusal()).toBe('registration_failed');
	});
});

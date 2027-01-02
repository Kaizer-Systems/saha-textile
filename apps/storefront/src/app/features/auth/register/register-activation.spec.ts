import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { ProviderSdkLoader } from '@core/auth/provider-sdk.loader';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { noAnswer } from '@shared/util/lost-calls.testing';

import { Register } from './register';

import type { CountryListResponse } from '@saha-textile/contracts';

const lists = signal<CountryListResponse>({ version: '', countries: [], notOffered: [] });
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));

/**
 * The activation page: the sign-up form in activation mode (consent brief, approved by the owner on 23 Dec 2026,
 * question 6 A with an OPTIONAL password). A customer staff created opens their link, sees their details filled in
 * and disabled, ticks the terms box (and, if they like, the offers box), may type a password twice, and presses
 * Activate Account. A used, expired or broken link lands on the home page with the toast saying which.
 */

const VIEW = {
	displayName: 'Riya Sen',
	email: 'riya.sen@example.test',
	phone: '+919830012345',
	proves: 'email' as const,
	emailVerified: false,
	phoneVerified: false,
	terms: { terms: 3, privacy: 2 },
};
const refused = (code: string) => throwError(() => ({ error: { error: { code: 'bad_request', issues: [{ code }] } } }));
const STRONG = 'long-enough-password';

interface Options {
	token?: string | null;
	platform?: string;
	read?: () => unknown;
	error?: string | null;
}

async function render(options: Options = {}) {
	const gateway = { readActivation: vi.fn(options.read ?? (() => of<unknown>(VIEW))), currentSignup: vi.fn() };
	const store = {
		error: vi.fn(() => (options.error === undefined ? null : options.error)),
		pending: vi.fn(() => false),
		activateAccount: vi.fn(async (_input: unknown) => true),
	};
	const router = { navigateByUrl: vi.fn(async () => true) };
	const notifications = { showError: vi.fn(), showSuccess: vi.fn() };
	const token = options.token === undefined ? 'tok' : options.token;
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: StorefrontAuthGateway, useValue: gateway },
			{ provide: ProviderSdkLoader, useValue: { revokeGoogleGrant: async () => true } },
			{ provide: AuthStore, useValue: store },
			{ provide: Router, useValue: router },
			{ provide: PLATFORM_ID, useValue: options.platform ?? 'browser' },
			{ provide: NotificationService, useValue: notifications },
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { data: { activation: true }, queryParamMap: { get: () => token } } },
			},
			{
				provide: TranslocoService,
				useValue: {
					selectTranslate: (key: string) => of(key),
					getActiveLang: () => 'bn',
					translate: (key: string) => `t:${key}`,
				},
			},
		],
	});
	TestBed.overrideComponent(Register, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(Register);
	fixture.detectChanges();
	await fixture.whenStable();
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { screen: fixture.componentInstance, gateway, store, router, notifications };
}

const ready = async (options: Options = {}) => {
	const parts = await render(options);
	parts.screen.tnc.setValue(true);
	return parts;
};

describe('the activation page, as the server renders it', () => {
	it('is the sign-up form in activation mode: details locked, no provider buttons, nothing read yet', async () => {
		const { screen, gateway } = await render({ platform: 'server' });
		expect(screen.activation).toBe(true);
		expect(gateway.readActivation).not.toHaveBeenCalled();
		expect(gateway.currentSignup).not.toHaveBeenCalled();
		for (const field of ['name', 'email', 'phone', 'country_code'])
			expect(screen.form.get(field)?.disabled).toBe(true);
		expect(screen.showSocial()).toBe(false);
		expect(screen.activationVerified('email')).toBe(false);
	});

	it('takes an empty password: it is optional', async () => {
		const { screen } = await render({ platform: 'server' });
		expect(screen.form.valid).toBe(true);
	});
});

describe('reading the activation link', () => {
	it('fills the form from the link, and shows the address the link came to as proven', async () => {
		const { screen, gateway } = await render();
		expect(gateway.readActivation).toHaveBeenCalledWith('tok');
		expect(screen.form.getRawValue()).toMatchObject({
			name: 'Riya Sen',
			email: 'riya.sen@example.test',
			country_code: '91',
			phone: '9830012345',
		});
		expect(screen.activationVerified('email')).toBe(true);
		expect(screen.activationVerified('phone')).toBe(false);
	});

	it('shows the mobile proven when the SMS link was opened, or an address already proven', async () => {
		const sms = await render({ read: () => of({ ...VIEW, proves: 'sms' }) });
		expect(sms.screen.activationVerified('phone')).toBe(true);
		expect(sms.screen.activationVerified('email')).toBe(false);
		const both = await render({ read: () => of({ ...VIEW, phoneVerified: true }) });
		expect(both.screen.activationVerified('phone')).toBe(true);
		const emailBefore = await render({ read: () => of({ ...VIEW, proves: 'sms', emailVerified: true }) });
		expect(emailBefore.screen.activationVerified('email')).toBe(true);
	});

	it('stays and says that no answer came: nothing is known about the link then', async () => {
		const { screen, router, notifications } = await render({ read: () => throwError(() => noAnswer()) });
		expect(screen.refusal()).toBe('no_answer_again');
		expect(screen.activationView()).toBeNull();
		expect(router.navigateByUrl).not.toHaveBeenCalled();
		expect(notifications.showError).not.toHaveBeenCalled();
	});

	it('leaves the fields empty that the account has no value for', async () => {
		const { screen } = await render({ read: () => of({ ...VIEW, displayName: null, email: null, phone: null }) });
		expect(screen.form.getRawValue()).toMatchObject({ name: '', email: '', phone: '' });
	});

	it('goes home with the toast for a link that does nothing', async () => {
		const used = await render({ read: () => refused('link_used') });
		expect(used.notifications.showError).toHaveBeenCalledWith('t:link_used');
		expect(used.router.navigateByUrl).toHaveBeenCalledWith('/');
		const expired = await render({ read: () => refused('link_expired') });
		expect(expired.notifications.showError).toHaveBeenCalledWith('t:link_expired');
		const offline = await render({ read: () => throwError(() => new Error('offline')) });
		expect(offline.notifications.showError).toHaveBeenCalledWith('t:link_invalid');
		const limited = await render({ read: () => refused('rate_limited') });
		expect(limited.notifications.showError).toHaveBeenCalledWith('t:something_went_wrong_please_try_again');
	});

	it('goes home saying the link is not valid when it carries no token', async () => {
		const { gateway, notifications, router } = await render({ token: null });
		expect(gateway.readActivation).not.toHaveBeenCalled();
		expect(notifications.showError).toHaveBeenCalledWith('t:link_invalid');
		expect(router.navigateByUrl).toHaveBeenCalledWith('/');
	});
});

describe('Activate Account', () => {
	it('waits for the terms box, the link and a valid form, and never presses twice', async () => {
		const noTerms = await render();
		await noTerms.screen.submit();
		expect(noTerms.store.activateAccount).not.toHaveBeenCalled();

		const unread = await ready({ platform: 'server' });
		await unread.screen.submit();
		expect(unread.store.activateAccount).not.toHaveBeenCalled();

		const busy = await ready();
		busy.store.pending.mockReturnValue(true);
		await busy.screen.submit();
		expect(busy.store.activateAccount).not.toHaveBeenCalled();

		const short = await ready();
		short.screen.form.patchValue({ password: 'short', password_confirmation: 'short' });
		await short.screen.submit();
		expect(short.store.activateAccount).not.toHaveBeenCalled();

		const one = await ready();
		one.screen.form.patchValue({ password: STRONG });
		await one.screen.submit();
		expect(one.store.activateAccount).not.toHaveBeenCalled();
	});

	it('activates with the terms, the offers box and no password, then goes home with the welcome toast', async () => {
		const { screen, store, notifications, router } = await ready();
		screen.offers.setValue(true);
		await screen.submit();
		const sent = store.activateAccount.mock.lastCall?.[0] as Record<string, unknown>;
		expect(sent).toMatchObject({
			token: 'tok',
			termsAccepted: true,
			offers: true,
			termsVersions: { terms: 3, privacy: 2 },
			locale: 'bn',
		});
		expect(sent).not.toHaveProperty('password');
		expect(sent['requestKey']).toMatch(/^[0-9a-f-]{36}$/);
		expect(notifications.showSuccess).toHaveBeenCalledWith('t:account_ready_welcome');
		expect(router.navigateByUrl).toHaveBeenCalledWith('/');
	});

	it('sends no password from fields that hold nothing', async () => {
		const { screen, store } = await ready();
		screen.form.patchValue({ password: null, password_confirmation: null });
		await screen.submit();
		expect(store.activateAccount.mock.lastCall?.[0]).not.toHaveProperty('password');
	});

	it('sends a password typed twice', async () => {
		const { screen, store } = await ready();
		screen.form.patchValue({ password: STRONG, password_confirmation: STRONG });
		await screen.submit();
		expect(store.activateAccount).toHaveBeenCalledWith(
			expect.objectContaining({ password: STRONG, passwordConfirm: STRONG, offers: false }),
		);
	});

	it('goes home with the toast when the link was used meanwhile (or no reason came back)', async () => {
		const used = await ready({ error: 'link_used' });
		used.store.activateAccount.mockResolvedValue(false);
		await used.screen.submit();
		expect(used.notifications.showError).toHaveBeenCalledWith('t:link_used');
		expect(used.router.navigateByUrl).toHaveBeenCalledWith('/');
		const silent = await ready({ error: null });
		silent.store.activateAccount.mockResolvedValue(false);
		await silent.screen.submit();
		expect(silent.notifications.showError).toHaveBeenCalledWith('t:link_invalid');
	});

	it('stays on the form and says any other refusal beside it', async () => {
		const { screen, store, router } = await ready({ error: 'terms_version_unknown' });
		store.activateAccount.mockResolvedValue(false);
		await screen.submit();
		expect(screen.refusal()).toBe('terms_version_unknown');
		expect(router.navigateByUrl).not.toHaveBeenCalled();
	});
});

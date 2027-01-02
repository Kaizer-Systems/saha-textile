import { CUSTOM_ELEMENTS_SCHEMA, PLATFORM_ID, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NEVER } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { ProviderSdkLoader } from '@core/auth/provider-sdk.loader';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { SocialSignIn } from '@shared/ui/social-sign-in/social-sign-in';

import { Register } from './register/register';
import { UpdatePassword } from './update-password/update-password';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

import type { CountryListResponse } from '@saha-textile/contracts';

const lists = signal<CountryListResponse>({ version: '', countries: [], notOffered: [] });
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));

/** A password the form holds back for being short: the line under its box, on both of the shop's password pages. */

const SAID = {
	en: 'Password must be at least 12 characters.',
	bn: 'পাসওয়ার্ডে অন্তত 12টি অক্ষর থাকতে হবে।',
};

function draw<T>(type: Type<T>, lang: 'en' | 'bn', activation = false) {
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
			{ provide: AuthStore, useValue: { error: signal(null), pending: signal(false) } },
			{
				provide: StorefrontAuthGateway,
				useValue: { currentSignup: () => NEVER, readActivation: () => NEVER },
			},
			{ provide: ProviderSdkLoader, useValue: {} },
			{ provide: NotificationService, useValue: { alertSubject: NEVER } },
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { data: { activation }, queryParamMap: { get: () => 'tok' } } },
			},
		],
	});
	TestBed.overrideComponent(Register, {
		remove: { imports: [SocialSignIn] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(type);
	fixture.detectChanges();
	return fixture;
}

describe.each(['en', 'bn'] as const)('a password that is too short, in %s', (lang) => {
	it.each([
		['the new-password page', UpdatePassword, '#newPassword', false],
		['Register', Register, '#password', false],
		['Register for an account the shop made', Register, '#password', true],
	] as const)('%s says so under the box, and stops saying so', (_page, type, id, activation) => {
		const fixture = draw(type as Type<unknown>, lang, activation);
		const box = fixture.nativeElement.querySelector(id) as HTMLInputElement;
		const lines = () =>
			[...(box.parentElement as HTMLElement).querySelectorAll('.invalid-feedback')].map((line) => ({
				text: line.textContent?.trim(),
				read: line.id === box.getAttribute('aria-describedby'),
			}));
		const typed = (text: string) => {
			box.value = text;
			box.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		};
		typed('eleven char');
		expect(lines()).toEqual([]);
		box.dispatchEvent(new Event('blur'));
		fixture.detectChanges();
		expect(lines()).toEqual([{ text: SAID[lang], read: true }]);
		typed('twelve chars');
		expect(lines()).toEqual([]);
		expect(box.hasAttribute('aria-describedby')).toBe(false);
		// Emptied, the box says only that a password is needed, where one is.
		typed('');
		expect(lines()).toHaveLength(activation ? 0 : 1);
		expect(lines().map((line) => line.text)).not.toContain(SAID[lang]);
	});
});

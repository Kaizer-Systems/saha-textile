import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbConfig, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { SocialSignIn } from '@shared/ui/social-sign-in/social-sign-in';

import { LoginMethods } from './login-methods';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

/** My account › login methods, its pop-up drawn: a password of more than 256 characters, as the new one and as the current one. */

const LONGEST = 'x'.repeat(256);
const SAID = {
	en: { long: 'Use at most 256 characters.', least: 'At least 12 characters.', wrong: 'Please confirm it is you.' },
	bn: {
		long: 'সর্বোচ্চ 256টি অক্ষর দিন।',
		least: 'অন্তত 12টি অক্ষর।',
		wrong: 'অনুগ্রহ করে নিশ্চিত করুন যে এটি আপনিই।',
	},
};

async function opened(lang: 'en' | 'bn') {
	const methods = { passwordSet: true, stepUpMethod: 'password', emailVerified: true, phoneVerified: true };
	const setPassword = vi.fn(() => of({ ...methods, identities: [] }));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			LoginMethods,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: PLATFORM_ID, useValue: 'browser' },
			{
				provide: StorefrontAuthGateway,
				useValue: { loginMethods: () => of({ ...methods, identities: [] }), setPassword },
			},
		],
	});
	TestBed.overrideComponent(LoginMethods, {
		remove: { imports: [SocialSignIn] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	TestBed.inject(NgbConfig).animation = false;
	const fixture = TestBed.createComponent(LoginMethods);
	await fixture.whenStable();
	fixture.detectChanges();
	const drawn = () => {
		fixture.detectChanges();
		TestBed.inject(ApplicationRef).tick();
	};
	fixture.componentInstance.begin({ kind: 'password' });
	drawn();
	const box = (id: string) => document.querySelector(`ngb-modal-window #${id}`) as HTMLInputElement;
	const typed = (id: string, text: string) => {
		box(id).value = text;
		box(id).dispatchEvent(new Event('input'));
		drawn();
	};
	const confirm = async () => {
		await fixture.componentInstance.confirm();
		drawn();
	};
	const under = () =>
		[...(box('new_password').parentElement as HTMLElement).querySelectorAll('small, .invalid-feedback')].map(
			(line) => [line.textContent?.trim(), line.id === box('new_password').getAttribute('aria-describedby')],
		);
	return { page: fixture.componentInstance, setPassword, box, typed, confirm, under };
}

afterEach(() => TestBed.inject(NgbModal).dismissAll());

describe.each(['en', 'bn'] as const)('a password of more than 256 characters, in %s', (lang) => {
	it('as the new one: its line stands in place of the shortest length, and nothing is sent until it is short enough', async () => {
		const { setPassword, box, typed, confirm, under } = await opened(lang);
		expect(under()).toEqual([[SAID[lang].least, false]]);
		typed('current_password', 'the one in use');
		typed('new_password', `${LONGEST}x`);
		typed('confirm_password', `${LONGEST}x`);
		await confirm();
		expect(under()).toEqual([[SAID[lang].long, true]]);
		expect(box('new_password').value).toHaveLength(257);
		expect(setPassword).not.toHaveBeenCalled();
		typed('new_password', LONGEST);
		typed('confirm_password', LONGEST);
		expect(under()).toEqual([[SAID[lang].least, false]]);
		await confirm();
		expect(setPassword).toHaveBeenCalledWith({ newPassword: LONGEST, password: 'the one in use' });
	});

	it('as the current one: it is simply wrong, and is not sent', async () => {
		const { page, setPassword, typed, confirm } = await opened(lang);
		typed('current_password', `${LONGEST}x`);
		typed('new_password', 'twelve chars');
		typed('confirm_password', 'twelve chars');
		await confirm();
		expect(page.refusal()).toBe('step_up_required');
		expect(document.querySelector('ngb-modal-window')?.textContent).toContain(SAID[lang].wrong);
		expect(setPassword).not.toHaveBeenCalled();
		typed('current_password', LONGEST);
		await confirm();
		expect(setPassword).toHaveBeenCalledWith({ newPassword: 'twelve chars', password: LONGEST });
	});
});

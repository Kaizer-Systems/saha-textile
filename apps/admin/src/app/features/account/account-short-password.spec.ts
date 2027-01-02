import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { Account } from './account';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

/** Account › Security › Password drawn: a new password the form holds back for its length says so under its box. */

const SAID = {
	en: 'Password must be at least 12 characters.',
	bn: 'পাসওয়ার্ডে অন্তত 12টি অক্ষর থাকতে হবে।',
};
const SAID_LONG = { en: 'Use at most 256 characters.', bn: 'সর্বোচ্চ 256টি অক্ষর দিন।' };
const SAID_WRONG = { en: 'Current password is incorrect', bn: 'বর্তমান পাসওয়ার্ডটি ঠিক নয়' };
const LONGEST = 'x'.repeat(256);

function draw(lang: 'en' | 'bn') {
	const gateway = {
		changePassword: vi.fn(() => of(undefined)),
		setPin: vi.fn(() => of(undefined)),
		removePin: vi.fn(() => of(undefined)),
		securitySettings: () => of({ hasPin: true, preferredLoginMethod: 'password' }),
		listSessions: () => of([]),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Account,
			TranslocoTestingModule.forRoot({
				langs: { en, bn },
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([{ path: '**', children: [] }]),
			{ provide: AdminAuthGateway, useValue: gateway },
			{ provide: AuthStore, useValue: { user: signal(null), email: signal('a@b.co'), clear: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(Account);
	const page = fixture.componentInstance;
	page.active = 'security';
	page.securityView.set('password');
	fixture.detectChanges();
	const drawn = fixture.nativeElement as HTMLElement;
	const box = drawn.querySelector('input[name="password"]') as HTMLInputElement;
	const linesOf = (name: string) => {
		const at = drawn.querySelector(`input[name="${name}"]`) as HTMLInputElement;
		return [...(at.parentElement as HTMLElement).querySelectorAll('.invalid-feedback')].map((line) => [
			line.textContent?.trim(),
			line.id === at.getAttribute('aria-describedby'),
		]);
	};
	const typed = (name: string, text: string) => {
		const field = drawn.querySelector(`input[name="${name}"]`) as HTMLInputElement;
		field.value = text;
		field.dispatchEvent(new Event('input'));
	};
	const save = () => {
		(drawn.querySelector('#password_btn') as HTMLButtonElement).click();
		fixture.detectChanges();
	};
	return { ...gateway, fixture, page, drawn, box, linesOf, lines: () => linesOf('password'), typed, save };
}

describe.each(['en', 'bn'] as const)('a new password that is too short, in %s', (lang) => {
	it('says so when Save is pressed, sends nothing, and stops saying so at twelve characters', () => {
		const { changePassword, fixture, box, lines, typed, save } = draw(lang);
		typed('current_password', 'the one in use');
		typed('password', 'eleven char');
		typed('password_confirmation', 'eleven char');
		fixture.detectChanges();
		expect(lines()).toEqual([]);
		save();
		expect(lines()).toEqual([[SAID[lang], true]]);
		expect(changePassword).not.toHaveBeenCalled();
		typed('password', 'twelve chars');
		fixture.detectChanges();
		expect(lines()).toEqual([]);
		expect(box.hasAttribute('aria-describedby')).toBe(false);
		typed('password', '');
		fixture.detectChanges();
		expect(lines()).toHaveLength(1);
		expect(lines()[0]?.[0]).not.toBe(SAID[lang]);
	});
});

describe.each(['en', 'bn'] as const)('a password of more than 256 characters, in %s', (lang) => {
	it('as the new one: says so under its box, keeps what was typed and sends nothing until it is short enough', () => {
		const { changePassword, fixture, box, lines, linesOf, typed, save } = draw(lang);
		typed('current_password', 'the one in use');
		typed('password', `${LONGEST}x`);
		typed('password_confirmation', `${LONGEST}x`);
		save();
		expect(lines()).toEqual([[SAID_LONG[lang], true]]);
		expect(linesOf('current_password')).toEqual([]);
		expect(box.value).toHaveLength(257);
		expect(changePassword).not.toHaveBeenCalled();
		typed('password', LONGEST);
		typed('password_confirmation', LONGEST);
		fixture.detectChanges();
		expect(lines()).toEqual([]);
		expect(box.hasAttribute('aria-describedby')).toBe(false);
		save();
		expect(changePassword).toHaveBeenCalledWith({ currentPassword: 'the one in use', newPassword: LONGEST });
	});

	it('as the current one: it is simply wrong, whether for a new password, a PIN or taking the PIN away', () => {
		const { changePassword, setPin, removePin, fixture, page, linesOf, typed, save } = draw(lang);
		typed('current_password', `${LONGEST}x`);
		typed('password', 'twelve chars');
		typed('password_confirmation', 'twelve chars');
		save();
		expect(linesOf('current_password').map(([text]) => text)).toEqual([SAID_WRONG[lang]]);
		expect(changePassword).not.toHaveBeenCalled();
		page.pin.set('274916');
		page.confirmPin.set('274916');
		for (const press of [() => page.savePin(), () => page.removePin()]) {
			page.securityError.set(null);
			page.securityForm.setValue({ current_password: `${LONGEST}x` });
			press();
			expect(page.securityError()).toBe(SAID_WRONG[lang]);
		}
		expect([setPin, removePin].map((call) => call.mock.calls.length)).toEqual([0, 0]);
		page.securityForm.setValue({ current_password: LONGEST });
		page.savePin();
		expect(setPin).toHaveBeenCalledWith(expect.objectContaining({ currentPassword: LONGEST }));
		page.securityForm.setValue({ current_password: LONGEST });
		page.removePin();
		expect(removePin).toHaveBeenCalledWith(LONGEST);
		fixture.destroy();
	});
});

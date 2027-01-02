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

/** Account › Security › Password drawn: a new password the form holds back for being short says so under its box. */

const SAID = {
	en: 'Password must be at least 12 characters.',
	bn: 'পাসওয়ার্ডে অন্তত 12টি অক্ষর থাকতে হবে।',
};

describe.each(['en', 'bn'] as const)('a new password that is too short, in %s', (lang) => {
	it('says so when Save is pressed, sends nothing, and stops saying so at twelve characters', () => {
		const changePassword = vi.fn(() => of(undefined));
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
				provideRouter([]),
				{
					provide: AdminAuthGateway,
					useValue: { changePassword, securitySettings: () => of(null), listSessions: () => of([]) },
				},
				{ provide: AuthStore, useValue: { user: signal(null), email: signal('a@b.co'), clear: vi.fn() } },
				{ provide: NotificationService, useValue: {} },
			],
		});
		const fixture = TestBed.createComponent(Account);
		const page = fixture.componentInstance;
		page.active = 'security';
		page.securityView.set('password');
		fixture.detectChanges();
		const drawn = fixture.nativeElement as HTMLElement;
		const box = drawn.querySelector('input[name="password"]') as HTMLInputElement;
		const lines = () =>
			[...(box.parentElement as HTMLElement).querySelectorAll('.invalid-feedback')].map((line) => [
				line.textContent?.trim(),
				line.id === box.getAttribute('aria-describedby'),
			]);
		const typed = (name: string, text: string) => {
			const field = drawn.querySelector(`input[name="${name}"]`) as HTMLInputElement;
			field.value = text;
			field.dispatchEvent(new Event('input'));
		};
		typed('current_password', 'the one in use');
		typed('password', 'eleven char');
		typed('password_confirmation', 'eleven char');
		fixture.detectChanges();
		expect(lines()).toEqual([]);
		(drawn.querySelector('#password_btn') as HTMLButtonElement).click();
		fixture.detectChanges();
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

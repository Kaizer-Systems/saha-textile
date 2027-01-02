import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NEVER, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { AcceptInvite } from './accept-invite/accept-invite';
import { UpdatePassword } from './update-password/update-password';
import bn from '../../../../public/assets/i18n/bn.json';
import en from '../../../../public/assets/i18n/en.json';

const SAID = {
	en: 'Password must be at least 12 characters.',
	bn: 'পাসওয়ার্ডে অন্তত 12টি অক্ষর থাকতে হবে।',
};
const SAID_LONG = { en: 'Use at most 256 characters.', bn: 'সর্বোচ্চ 256টি অক্ষর দিন।' };

describe.each(['en', 'bn'] as const)('a new password of a length the API refuses, in %s', (lang) => {
	it.each([
		['the invitation', AcceptInvite, '#newPassword'],
		['the new-password page', UpdatePassword, '#email'],
	] as const)('%s reads its line out with the box, while the line stands there', async (_page, type, id) => {
		const acceptInvite = vi.fn(() => of({ staffId: 'A-1' }));
		const resetPassword = vi.fn(() => Promise.resolve(false));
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
				provideRouter([{ path: '**', children: [] }]),
				{ provide: AdminAuthGateway, useValue: { acceptInvite } },
				{ provide: AuthStore, useValue: { error: signal(null), pending: signal(false), resetPassword } },
				{ provide: NotificationService, useValue: { alertSubject: NEVER, showSuccess: vi.fn() } },
				{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => 'tok' } } } },
			],
		});
		const fixture = TestBed.createComponent(type as Type<AcceptInvite | UpdatePassword>);
		fixture.detectChanges();
		const page = fixture.nativeElement as HTMLElement;
		const box = page.querySelector(id) as HTMLInputElement;
		const typed = (text: string) => {
			box.value = text;
			box.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		};
		typed('eleven char');
		expect(box.hasAttribute('aria-describedby')).toBe(false);
		box.dispatchEvent(new Event('blur'));
		fixture.detectChanges();
		expect(page.querySelector(`#${box.getAttribute('aria-describedby')}`)?.textContent?.trim()).toBe(SAID[lang]);
		typed('twelve chars');
		expect(box.hasAttribute('aria-describedby')).toBe(false);
		expect(page.querySelector('#new_password_short')).toBeNull();
		// More than the API takes: said the same way, kept as typed, and nothing is sent until it is short enough.
		const longest = 'x'.repeat(256);
		const sent = () => acceptInvite.mock.calls.length + resetPassword.mock.calls.length;
		const pressed = async (text: string) => {
			fixture.componentInstance.form.setValue({ newPassword: text, confirmPassword: text });
			await fixture.componentInstance.submit();
			fixture.detectChanges();
		};
		await pressed(`${longest}x`);
		const line = page.querySelector(`#${box.getAttribute('aria-describedby')}`);
		expect([line?.textContent?.trim(), line?.className]).toEqual([SAID_LONG[lang], 'invalid-feedback d-block']);
		expect([box.value.length, sent()]).toEqual([257, 0]);
		await pressed(longest);
		expect(box.hasAttribute('aria-describedby')).toBe(false);
		expect([page.querySelector('#new_password_long'), sent()]).toEqual([null, 1]);
	});
});

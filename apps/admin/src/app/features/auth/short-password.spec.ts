import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NEVER } from 'rxjs';
import { describe, expect, it } from 'vitest';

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

describe.each(['en', 'bn'] as const)('a new password that is too short, in %s', (lang) => {
	it.each([
		['the invitation', AcceptInvite, '#newPassword'],
		['the new-password page', UpdatePassword, '#email'],
	] as const)('%s reads its line out with the box, while the line stands there', (_page, type, id) => {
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
				{ provide: AdminAuthGateway, useValue: {} },
				{ provide: AuthStore, useValue: { error: signal(null), pending: signal(false) } },
				{ provide: NotificationService, useValue: { alertSubject: NEVER } },
				{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => 'tok' } } } },
			],
		});
		const fixture = TestBed.createComponent(type as Type<unknown>);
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
	});
});

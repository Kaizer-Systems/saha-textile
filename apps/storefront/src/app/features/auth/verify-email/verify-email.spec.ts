import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { VerifyEmail } from './verify-email';

const render = async (outcome: unknown, token: string | null = 'tok', platform = 'browser') => {
	const store = { verifyEmail: vi.fn(async () => outcome) };
	const router = { navigateByUrl: vi.fn(async () => true) };
	const notifications = { showError: vi.fn(), showSuccess: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: AuthStore, useValue: store },
			{ provide: Router, useValue: router },
			{ provide: NotificationService, useValue: notifications },
			{ provide: PLATFORM_ID, useValue: platform },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => token } } } },
			{ provide: TranslocoService, useValue: { translate: (key: string) => `t:${key}` } },
		],
	});
	TestBed.createComponent(VerifyEmail);
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { store, router, notifications };
};

describe('the "verify your email" link page', () => {
	it('sends nothing from the server render', async () => {
		const { store, router } = await render({ signedIn: true }, 'tok', 'server');
		expect(store.verifyEmail).not.toHaveBeenCalled();
		expect(router.navigateByUrl).not.toHaveBeenCalled();
	});

	it('confirms the address and goes home with the success toast (signed in or not)', async () => {
		const signedIn = await render({ signedIn: true });
		expect(signedIn.store.verifyEmail).toHaveBeenCalledWith('tok');
		expect(signedIn.notifications.showSuccess).toHaveBeenCalledWith('t:email_confirmed');
		expect(signedIn.router.navigateByUrl).toHaveBeenCalledWith('/');
		const waiting = await render({ signedIn: false });
		expect(waiting.notifications.showSuccess).toHaveBeenCalledWith('t:email_confirmed');
	});

	it('goes home with the toast saying why a link did nothing', async () => {
		const used = await render({ refusal: 'link_used' });
		expect(used.notifications.showError).toHaveBeenCalledWith('t:link_used');
		expect(used.router.navigateByUrl).toHaveBeenCalledWith('/');
		const other = await render({ refusal: 'rate_limited' });
		expect(other.notifications.showError).toHaveBeenCalledWith('t:something_went_wrong_please_try_again');
	});

	it('says a link with no token is not valid, without asking', async () => {
		const { store, notifications } = await render({ signedIn: true }, null);
		expect(store.verifyEmail).not.toHaveBeenCalled();
		expect(notifications.showError).toHaveBeenCalledWith('t:link_invalid');
	});
});

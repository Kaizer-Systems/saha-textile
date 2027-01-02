import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';

import { NEWSLETTER_WORDS_DATE } from './consent-words';
import { NewsletterSignup } from './newsletter-signup';
import { OffersGateway } from './offers.gateway';

const refused = (code: string) => throwError(() => ({ error: { error: { code: 'bad_request', issues: [{ code }] } } }));

const setup = (
	signedIn: boolean,
	answer: () => unknown = () => of({ status: signedIn ? 'subscribed' : 'check_email' }),
) => {
	const subscribe = vi.fn((_body: unknown) => answer());
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: OffersGateway, useValue: { subscribe } },
			{ provide: AuthStore, useValue: { isAuthenticated: signal(signedIn), email: signal('riya@example.test') } },
			{ provide: TranslocoService, useValue: { getActiveLang: () => 'bn' } },
		],
	});
	return { signup: TestBed.inject(NewsletterSignup), subscribe };
};

describe('NewsletterSignup: the newsletter box and popup', () => {
	it('sends a guest’s typed address and says "Check your email", whatever the address', async () => {
		const { signup, subscribe } = setup(false);
		await expect(signup.join('  guest@example.test ', 'newsletter_box')).resolves.toEqual({
			key: 'ofr_check_email',
			params: { email: 'guest@example.test' },
			joined: true,
		});
		expect(subscribe.mock.lastCall?.[0]).toMatchObject({ email: 'guest@example.test', locale: 'bn' });
	});

	it('names the words the person saw: the place and its version, or the published box staff wrote', async () => {
		const { signup, subscribe } = setup(false);
		await signup.join('guest@example.test', 'newsletter_box');
		expect(subscribe.mock.lastCall?.[0]).toEqual({
			email: 'guest@example.test',
			place: 'newsletter_box',
			wording: { date: NEWSLETTER_WORDS_DATE.newsletter_box },
			locale: 'bn',
			requestKey: expect.any(String),
		});
		await signup.join('guest@example.test', 'newsletter_popup');
		expect(subscribe.mock.lastCall?.[0]).toMatchObject({
			place: 'newsletter_popup',
			wording: { date: NEWSLETTER_WORDS_DATE.newsletter_popup },
		});
		const section = { revisionId: 'rev_1', sectionId: 'news' };
		await signup.join('guest@example.test', 'newsletter_box', section);
		expect(subscribe.mock.lastCall?.[0]).toMatchObject({ place: 'newsletter_box', section });
		expect(subscribe.mock.lastCall?.[0]).not.toHaveProperty('wording');
	});

	it('sends nothing for a guest who typed nothing', async () => {
		const { signup, subscribe } = setup(false);
		await expect(signup.join('   ', 'newsletter_box')).resolves.toBeNull();
		expect(subscribe).not.toHaveBeenCalled();
	});

	it('signed in, uses the account’s own email: on at once', async () => {
		const { signup, subscribe } = setup(true);
		await expect(signup.join('', 'newsletter_popup')).resolves.toEqual({
			key: 'ofr_subscribed',
			params: { email: 'riya@example.test' },
			joined: true,
		});
		expect(subscribe.mock.lastCall?.[0]).not.toHaveProperty('email');
	});

	it.each([
		['newsletter_no_email', 'ofr_newsletter_no_email'],
		['offers_address_changed', 'something_went_wrong_please_try_again'],
		['rate_limited', 'ofr_try_later'],
		['validation_failed', 'invalid_email'],
		['offers_no_address', 'something_went_wrong_please_try_again'],
	])('says a refusal (%s) in the page’s words', async (code, key) => {
		const { signup } = setup(false, () => refused(code));
		await expect(signup.join('guest@example.test', 'newsletter_box')).resolves.toEqual({ key, joined: false });
	});
});

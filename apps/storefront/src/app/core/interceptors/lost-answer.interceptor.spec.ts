import {
	HTTP_INTERCEPTORS,
	HttpClient,
	HttpErrorResponse,
	provideHttpClient,
	withInterceptorsFromDi,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import type { ClassProvider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { lostCodeOf } from '@saha-textile/http-transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StorefrontAuthGateway } from '@core/auth/auth-gateway';
import { HttpStorefrontAuthGateway } from '@core/auth/http-auth.gateway';
import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { ReviewPhotoUploadService } from '@core/media/review-photo-upload.service';
import { ContactChangeService } from '@data-access/services/contact-change.service';
import { ContactMessageService } from '@data-access/services/contact-message.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ReviewService } from '@data-access/services/review.service';
import { LOST_SENTENCES } from '@shared/util/lost-calls.testing';
import { refusedCall, spoken } from '@shared/util/shop-refusals.testing';

import { appConfig } from '../../app.config';

import type { Observable } from 'rxjs';

@Component({ template: '' })
class PageComponent {}

type Sent = ReturnType<HttpTestingController['expectOne']>;

const ADDRESSES = `${runtimeConfig.apiUrl}/storefront/account/addresses`;
const ONE = `${ADDRESSES}/adr_1`;
const TYPED = { label: 'Home', revision: 3 };

/** The shop with the app's own interceptors in their order, and what its one toast says. */
function shop(lang: 'en' | 'bn' = 'en') {
	const notices: string[] = [];
	TestBed.configureTestingModule({
		providers: [
			provideRouter([
				{ path: 'account', component: PageComponent },
				{ path: 'cart', component: PageComponent },
			]),
			provideHttpClient(withInterceptorsFromDi()),
			provideHttpClientTesting(),
			...appConfig.providers.filter(
				(one): one is ClassProvider => (one as ClassProvider).provide === HTTP_INTERCEPTORS,
			),
			{ provide: StorefrontAuthGateway, useClass: HttpStorefrontAuthGateway },
			{ provide: NotificationService, useValue: { showError: (words: string) => void notices.push(words) } },
			{ provide: TranslocoService, useValue: spoken(lang) },
		],
	});
	const [http, api] = [TestBed.inject(HttpClient), TestBed.inject(HttpTestingController)];
	/** Sends a call and gives the error its page is handed; `answer` is what comes back of it. */
	const call = (method: string, url: string, body: unknown, answer: (sent: Sent) => void) => {
		let error: HttpErrorResponse | null = null;
		http.request(method, url, { body }).subscribe({ error: (one: HttpErrorResponse) => (error = one) });
		// A provider the interceptors miss comes as the call's error: said as it is, not as "no such request".
		if (error) throw error as unknown as Error;
		answer(api.expectOne((sent) => sent.method === method && sent.url === url));
		return error as HttpErrorResponse | null;
	};
	return { http, api, call, notices, router: TestBed.inject(Router) };
}

const cut = (sent: Sent) => sent.error(new TypeError('Failed to fetch') as never);
const stale = (sent: Sent) => sent.flush(refusedCall('stale_revision').error, { status: 409, statusText: 'Conflict' });

describe('a call of the shop that gets no answer', () => {
	beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
	afterEach(() => {
		window.dispatchEvent(new Event('pageshow'));
		vi.restoreAllMocks();
	});

	it.each([
		['en', 'POST', ADDRESSES, 'no_answer_once'],
		['bn', 'POST', ADDRESSES, 'no_answer_once'],
		['en', 'PUT', ONE, 'no_answer_save'],
		['bn', 'PUT', ONE, 'no_answer_save'],
		['en', 'GET', ADDRESSES, 'no_answer_again'],
		['bn', 'GET', ADDRESSES, 'no_answer_again'],
	] as const)('is said in %s words: %s %s', (lang, method, url, code) => {
		const { call, notices } = shop(lang);
		expect(lostCodeOf(call(method, url, TYPED, cut))).toBe(code);
		expect(notices).toEqual([LOST_SENTENCES[code][lang]]);
	});

	it('stays the error it was for whoever acts on it, a proxy’s page too', () => {
		const { call } = shop();
		const error = call('GET', ADDRESSES, null, cut);
		expect(error).toBeInstanceOf(HttpErrorResponse);
		expect(error).toMatchObject({ status: 0, url: ADDRESSES });
		expect(error?.error).toBeInstanceOf(TypeError);
		const gateway = call('GET', ONE, null, (sent) =>
			sent.flush('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }),
		);
		expect([gateway?.status, lostCodeOf(gateway)]).toEqual([502, 'no_answer_again']);
	});

	it('says nothing of a call the page ended, or that ended because the shopper left', () => {
		const { http, call, notices } = shop();
		http.get(ADDRESSES)
			.subscribe({ error: () => undefined })
			.unsubscribe();
		window.dispatchEvent(new Event('pagehide'));
		const left = call('PUT', ONE, TYPED, cut);
		expect([lostCodeOf(left), left?.status]).toEqual([null, 0]);
		expect(notices).toEqual([]);
	});

	it('remembers a lost save over a copy until the address answers or another page opens', async () => {
		const { call, router } = shop();
		await router.navigateByUrl('/account');
		call('PUT', ONE, TYPED, cut);
		call('PUT', ONE, TYPED, (sent) => sent.flush({ id: 'adr_1' }));
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBeNull();
		call('PUT', ONE, TYPED, cut);
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBe('changed_after_no_answer');
		call('PUT', ONE, TYPED, cut);
		await router.navigateByUrl('/cart');
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBeNull();
	});
});

describe('a call whose page says itself that no answer came', () => {
	beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
	afterEach(() => vi.restoreAllMocks());

	const auth = () => TestBed.inject(StorefrontAuthGateway);
	const contact = () => TestBed.inject(ContactChangeService);
	const typed = {} as never;
	const calls: [string, () => Observable<unknown> | Promise<unknown>][] = [
		['sign-in with a password', () => auth().loginWithPassword(typed)],
		['sign-in code asked for', () => auth().requestLoginOtp('a', 'login')],
		['sign-in code typed', () => auth().verifyLoginOtp(typed)],
		['the token read after a sign-in', () => auth().ensureCsrfToken()],
		['reset link asked for', () => auth().requestPasswordReset('a')],
		['new password', () => auth().resetPassword(typed)],
		['sign-up begun', () => auth().startSignup(typed)],
		['sign-up’s email or phone changed', () => auth().updateSignupField('email', 'a')],
		['sign-up code asked for', () => auth().requestSignupOtp('email')],
		['sign-up code typed', () => auth().verifySignupOtp('email', '1')],
		['sign-up finished', () => auth().finaliseSignup(typed)],
		['sign-in from a sign-up', () => auth().signInFromSignup('email')],
		['activation link opened', () => auth().readActivation('t')],
		['account activated', () => auth().activateAccount(typed)],
		['email link opened', () => auth().verifyEmail('t')],
		['Google or Facebook made ready', () => auth().startOAuth('google')],
		['Google', () => auth().verifyGoogle(typed)],
		['Facebook', () => auth().verifyFacebook(typed)],
		['sign-in methods read', () => auth().loginMethods()],
		['proof code asked for', () => auth().requestStepUp('sms')],
		['sign-in method connected', () => auth().connectIdentity(typed)],
		['password set', () => auth().setPassword(typed)],
		['sign-in method removed', () => auth().disconnectIdentity(typed)],
		['open contact change read', () => contact().pending()],
		['email changed', () => contact().startEmailChange('a', typed)],
		['phone changed', () => contact().startPhoneChange('1', typed)],
		['contact code sent again', () => contact().resend()],
		['contact code typed', () => contact().confirm('1')],
		['contact message', () => TestBed.inject(ContactMessageService).send(typed)],
		['review sent', () => TestBed.inject(ReviewPhotoUploadService).submit(typed)],
		['review changed', () => TestBed.inject(ReviewService).update('r1', typed)],
		['payment checked', () => TestBed.inject(CheckoutGateway).confirm('a1', typed)],
		['payment from the wallet', () => TestBed.inject(CheckoutGateway).payWithWallet('t', typed)],
	];

	/** Presses it, and gives the error the page is handed once `answer` is what came back. */
	const press = (ask: () => Observable<unknown> | Promise<unknown>, answer: (sent: Sent) => void) => {
		const { api, notices } = shop();
		const handed = new Promise<HttpErrorResponse>((done) => {
			const asked = ask();
			if (asked instanceof Promise) asked.catch(done);
			else asked.subscribe({ error: done });
		});
		answer(api.expectOne(() => true));
		return handed.then((error) => ({ error, notices }));
	};

	it.each(calls)('has no notice beside it: %s', async (_name, ask) => {
		const { error, notices } = await press(ask, cut);
		expect(lostCodeOf(error)).toMatch(/^no_answer_/);
		expect(notices).toEqual([]);
	});

	it.each(calls)('keeps the notice of any other failure: %s', async (_name, ask) => {
		const fault = { error: { code: 'internal', message: 'Internal server error', issues: [] } };
		const { error, notices } = await press(ask, (sent) =>
			sent.flush(fault, { status: 500, statusText: 'Internal Server Error' }),
		);
		expect(lostCodeOf(error)).toBeNull();
		expect(notices).toHaveLength(1);
	});
});

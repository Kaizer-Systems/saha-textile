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

import { refusedStep, said } from '@core/accounts/refused-screen.testing';
import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { HttpAdminAuthGateway } from '@core/auth/http-auth.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { NotificationService } from '@data-access/services/notification.service';
import { LOST_SENTENCES } from '@shared/util/lost-answer.testing';

import { appConfig } from '../../app.config';

@Component({ template: '' })
class PageComponent {}

const SUPPLIERS = `${runtimeConfig.apiUrl}/admin/suppliers`;
const ONE = `${SUPPLIERS}/sup_1`;
const TYPED = { legalName: 'Shantipur Looms', revision: 3 };

/** The admin with the app's own interceptors in their order, and what its one toast says. */
function admin(lang: 'en' | 'bn' = 'en') {
	const notices: string[] = [];
	TestBed.configureTestingModule({
		providers: [
			provideRouter([
				{ path: 'suppliers', component: PageComponent },
				{ path: 'supplier', component: PageComponent },
			]),
			provideHttpClient(withInterceptorsFromDi()),
			provideHttpClientTesting(),
			...appConfig.providers.filter(
				(one): one is ClassProvider => (one as ClassProvider).provide === HTTP_INTERCEPTORS,
			),
			{ provide: AdminAuthGateway, useClass: HttpAdminAuthGateway },
			{ provide: NotificationService, useValue: { showError: (words: string) => void notices.push(words) } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
					getActiveLang: () => lang,
				},
			},
		],
	});
	const [http, api] = [TestBed.inject(HttpClient), TestBed.inject(HttpTestingController)];
	/** Sends a call and gives the error its page is handed; `answer` is what comes back of it. */
	const call = (
		method: string,
		url: string,
		body: unknown,
		answer: (sent: ReturnType<HttpTestingController['expectOne']>) => void,
	): HttpErrorResponse | null => {
		let error: HttpErrorResponse | null = null;
		http.request(method, url, { body }).subscribe({ error: (one: HttpErrorResponse) => (error = one) });
		// A provider the interceptors miss comes as the call's error: said as it is, not as "no such request".
		if (error) throw error as unknown as Error;
		answer(api.expectOne({ method, url }));
		return error;
	};
	return { http, api, call, notices, router: TestBed.inject(Router) };
}

type Sent = ReturnType<HttpTestingController['expectOne']>;
const cut = (sent: Sent) => sent.error(new TypeError('Failed to fetch') as never);
const stale = (sent: Sent) => sent.flush(refusedStep('stale_revision').error, { status: 409, statusText: 'Conflict' });

describe('a call that gets no answer', () => {
	beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));
	afterEach(() => {
		window.dispatchEvent(new Event('pageshow'));
		vi.restoreAllMocks();
	});

	it.each([
		['en', 'POST', SUPPLIERS, 'no_answer_once'],
		['bn', 'POST', SUPPLIERS, 'no_answer_once'],
		['en', 'PUT', ONE, 'no_answer_save'],
		['bn', 'PUT', ONE, 'no_answer_save'],
		['en', 'POST', `${runtimeConfig.apiUrl}/admin/events/evt_1/test-message`, 'no_answer_sent'],
		['bn', 'POST', `${runtimeConfig.apiUrl}/admin/events/evt_1/test-message`, 'no_answer_sent'],
		['en', 'GET', SUPPLIERS, 'no_answer_again'],
		['bn', 'GET', SUPPLIERS, 'no_answer_again'],
	] as const)('is said in %s words: %s %s', (lang, method, url, code) => {
		const { call, notices } = admin(lang);
		const error = call(method, url, TYPED, cut);
		expect(lostCodeOf(error)).toBe(code);
		expect(notices).toEqual([LOST_SENTENCES[code][lang]]);
	});

	it('stays the error it was for whoever acts on it', () => {
		const error = admin().call('GET', SUPPLIERS, null, cut);
		expect(error).toBeInstanceOf(HttpErrorResponse);
		expect(error).toMatchObject({ status: 0, url: SUPPLIERS });
		expect(error?.error).toBeInstanceOf(TypeError);
	});

	it('is the same for a proxy’s page, not for a refusal of ours that came as text', async () => {
		const { http, api, notices } = admin();
		http.get(SUPPLIERS, { responseType: 'text' }).subscribe({ error: () => undefined });
		api.expectOne(SUPPLIERS).flush('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' });
		http.get(SUPPLIERS, { responseType: 'text' }).subscribe({ error: () => undefined });
		api.expectOne(SUPPLIERS).flush(JSON.stringify(refusedStep('search_unavailable', {}, 'Search is off.').error), {
			status: 503,
			statusText: 'Service Unavailable',
		});
		await vi.waitFor(() => expect(notices).toEqual(['No answer came. Try again.', 'Search is off.']));
	});

	it('says nothing of a call the page ended, or that ended because the person left', () => {
		const { http, call, notices } = admin();
		const ended = call('GET', SUPPLIERS, null, (sent) =>
			sent.error(Object.assign(new Error('aborted'), { name: 'AbortError' }) as never),
		);
		http.get(SUPPLIERS)
			.subscribe({ error: () => undefined })
			.unsubscribe();
		window.dispatchEvent(new Event('pagehide'));
		const left = call('PUT', ONE, TYPED, cut);
		expect([lostCodeOf(ended), lostCodeOf(left), left?.status]).toEqual([null, null, 0]);
		expect(notices).toEqual([]);
	});

	it.each(['en', 'bn'] as const)('a save pressed again and refused says it may be its own, in %s', (lang) => {
		const { call, notices } = admin(lang);
		call('PUT', ONE, TYPED, cut);
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBe('changed_after_no_answer');
		expect(notices).toEqual([LOST_SENTENCES.no_answer_save[lang], LOST_SENTENCES.changed_after_no_answer[lang]]);
		// The next time it is somebody else's again.
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBeNull();
	});

	it('forgets a lost save once the address answers, and on another page', async () => {
		const { call, router } = admin();
		await router.navigateByUrl('/supplier?tab=bank');
		call('PUT', ONE, TYPED, cut);
		call('PUT', ONE, TYPED, (sent) => sent.flush({ id: 'sup_1' }));
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBeNull();

		call('PUT', ONE, TYPED, cut);
		await router.navigateByUrl('/supplier?tab=days');
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBe('changed_after_no_answer');
		call('PUT', ONE, TYPED, cut);
		await router.navigateByUrl('/suppliers');
		expect(lostCodeOf(call('PUT', ONE, TYPED, stale))).toBeNull();
	});
});

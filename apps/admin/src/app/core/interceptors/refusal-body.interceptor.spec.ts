import {
	HTTP_INTERCEPTORS,
	HttpClient,
	HttpErrorResponse,
	HttpRequest,
	provideHttpClient,
	withInterceptorsFromDi,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import type { ClassProvider } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiIssueParams, apiIssues } from '@core/purchasing/purchasing-format';
import { ErrorService } from '@data-access/services/error.service';
import { LoggingService } from '@data-access/services/logging.service';
import { NotificationService } from '@data-access/services/notification.service';

import { GlobalErrorHandlerInterceptor } from './global-error-handler.interceptor';
import { RefusalBodyInterceptor } from './refusal-body.interceptor';
import { appConfig } from '../../app.config';

/** What the API answers when Form 16 can't be made yet. */
const NOT_READY = JSON.stringify({
	error: {
		statusCode: 409,
		message: 'form16_not_ready',
		issues: [
			{ path: ['request'], code: 'form16_not_ready', message: 'form16_not_ready', params: { year: '2026-27' } },
		],
	},
});
const showError = vi.fn();

/** The error a page is given when the API answers `status` with this body, in the app's own order of interceptors. */
async function refused(
	responseType: 'blob' | 'text' | 'json',
	body: Blob | string | object | null,
	status = 409,
): Promise<HttpErrorResponse> {
	const http = TestBed.inject(HttpClient);
	const answer = firstValueFrom(http.get('/form16', { responseType: responseType as 'json' })).then(
		() => {
			throw new Error('It was not refused.');
		},
		(error: HttpErrorResponse) => error,
	);
	TestBed.inject(HttpTestingController).expectOne('/form16').flush(body, { status, statusText: 'Refused' });
	return answer;
}

describe('a refusal that came as a file', () => {
	beforeEach(() => {
		showError.mockReset();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: HTTP_INTERCEPTORS, useClass: GlobalErrorHandlerInterceptor, multi: true },
				{ provide: HTTP_INTERCEPTORS, useClass: RefusalBodyInterceptor, multi: true },
				{
					provide: ErrorService,
					useValue: { getClientErrorMessage: (e: unknown) => apiIssues(e)[0]?.message ?? 'no reason' },
				},
				{ provide: LoggingService, useValue: { logError: vi.fn() } },
				{ provide: NotificationService, useValue: { showError } },
			],
		});
	});

	it('gives the page its reason, as every other refusal does', async () => {
		const error = await refused('blob', new Blob([NOT_READY], { type: 'application/json' }));
		expect(apiIssues(error)[0]?.code).toBe('form16_not_ready');
		expect(apiIssueParams(error)).toEqual({ year: '2026-27' });
		expect([error.status, error.statusText, error.url]).toEqual([409, 'Refused', '/form16']);
		expect(showError.mock.calls).toEqual([['form16_not_ready']]);
	});

	it('stands nearest the API in the app, so everyone above it is given the reason', () => {
		const order = appConfig.providers.flatMap((one) =>
			'provide' in one && one.provide === HTTP_INTERCEPTORS ? [(one as ClassProvider).useClass] : [],
		);
		expect(order.at(-1)).toBe(RefusalBodyInterceptor);
	});

	it('reads one whose answer names no address', async () => {
		const answer = new HttpErrorResponse({ status: 409, error: NOT_READY });
		const read = firstValueFrom(
			new RefusalBodyInterceptor().intercept(new HttpRequest('GET', '/form16'), {
				handle: () => throwError(() => answer),
			}),
		).catch((error: unknown) => error);
		expect(((await read) as HttpErrorResponse).url).toBeNull();
		expect(apiIssues(await read)[0]?.code).toBe('form16_not_ready');
	});

	it('reads one that came as plain text the same way', async () => {
		expect(apiIssues(await refused('text', NOT_READY))[0]?.code).toBe('form16_not_ready');
	});

	it('leaves an answer that holds no refusal, and one already read, as they came', async () => {
		const page = new Blob(['<html>Bad gateway</html>'], { type: 'text/html' });
		expect((await refused('blob', page, 502)).error).toBe(page);
		expect((await refused('text', '"too busy"', 503)).error).toBe('"too busy"');
		const read = { message: 'form16_not_ready' };
		expect((await refused('json', read)).error).toBe(read);
		expect((await refused('blob', null, 500)).error).toBeNull();
	});
});

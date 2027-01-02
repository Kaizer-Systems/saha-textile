import {
	HTTP_INTERCEPTORS,
	HttpClient,
	HttpContext,
	HttpErrorResponse,
	HttpRequest,
	provideHttpClient,
	withInterceptorsFromDi,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, map, of, throwError, timer } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { TURNS_WAITED, everyItem } from '@core/lists/every-row';
import { LoaderStore } from '@core/state/loader.store';
import { ErrorService } from '@data-access/services/error.service';
import { LoggingService } from '@data-access/services/logging.service';
import { NotificationService } from '@data-access/services/notification.service';

import { GlobalErrorHandlerInterceptor } from './global-error-handler.interceptor';
import { LoaderInterceptor, NO_PAGE_COVER } from './loader.interceptor';
import { CSRF_REPLAY, QUIET_ERRORS, callInTurn, isCalledInTurn } from './request-flags';

const request = new HttpRequest('GET', '/x');
const handler = (result: unknown) => ({ handle: () => result }) as never;

describe('GlobalErrorHandlerInterceptor', () => {
	const run = (error: HttpErrorResponse, sent = request) => {
		const notifier = { showError: vi.fn() };
		const logger = { logError: vi.fn() };
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				GlobalErrorHandlerInterceptor,
				{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'Readable' } },
				{ provide: LoggingService, useValue: logger },
				{ provide: NotificationService, useValue: notifier },
			],
		});
		const stream = TestBed.inject(GlobalErrorHandlerInterceptor).intercept(sent, handler(throwError(() => error)));
		return { stream, notifier, logger };
	};

	it('leaves a 401 to the auth interceptor', async () => {
		const { stream, notifier } = run(new HttpErrorResponse({ status: 401 }));
		await expect(firstValueFrom(stream)).rejects.toMatchObject({ status: 401 });
		expect(notifier.showError).not.toHaveBeenCalled();
		vi.restoreAllMocks();
	});

	it('leaves a request that explains its own failure in the page alone (the Inbox reads)', async () => {
		const quiet = new HttpRequest('GET', '/x', { context: new HttpContext().set(QUIET_ERRORS, true) });
		const { stream, notifier } = run(new HttpErrorResponse({ status: 502 }), quiet);
		await expect(firstValueFrom(stream)).rejects.toMatchObject({ status: 502 });
		expect(notifier.showError).not.toHaveBeenCalled();
		vi.restoreAllMocks();
	});

	it('says that no answer came, and nothing of a call the page ended or that ended because the person left', async () => {
		const ended = run(new HttpErrorResponse({ status: 0 }));
		await expect(firstValueFrom(ended.stream)).rejects.toMatchObject({ status: 0 });
		expect(ended.notifier.showError).not.toHaveBeenCalled();
		const lost = run(Object.assign(new HttpErrorResponse({ status: 0 }), { lostCode: 'no_answer_save' }));
		await expect(firstValueFrom(lost.stream)).rejects.toMatchObject({ status: 0, lostCode: 'no_answer_save' });
		expect(lost.notifier.showError).toHaveBeenCalledWith('Readable');
		vi.restoreAllMocks();
	});

	it('leaves a refused CSRF token to the auth interceptor, and speaks for the replay', async () => {
		const refused = () =>
			new HttpErrorResponse({
				status: 403,
				error: { error: { code: 'forbidden', message: 'x', issues: [], reason: 'csrf_rejected' } },
			});
		const first = run(refused());
		await expect(firstValueFrom(first.stream)).rejects.toMatchObject({ status: 403 });
		expect(first.notifier.showError).not.toHaveBeenCalled();

		const replay = new HttpRequest('POST', '/x', null, { context: new HttpContext().set(CSRF_REPLAY, true) });
		const again = run(refused(), replay);
		await expect(firstValueFrom(again.stream)).rejects.toMatchObject({ status: 403 });
		expect(again.notifier.showError).toHaveBeenCalledWith('Readable');

		// A plain 403 (no access) is still shown.
		const plain = run(new HttpErrorResponse({ status: 403, error: { error: { code: 'forbidden', issues: [] } } }));
		await expect(firstValueFrom(plain.stream)).rejects.toMatchObject({ status: 403 });
		expect(plain.notifier.showError).toHaveBeenCalledWith('Readable');
		vi.restoreAllMocks();
	});

	it('shows and logs anything else', async () => {
		const { stream, notifier, logger } = run(new HttpErrorResponse({ status: 500 }));
		await expect(firstValueFrom(stream)).rejects.toMatchObject({ status: 500 });
		expect(notifier.showError).toHaveBeenCalledWith('Readable');
		expect(logger.logError).toHaveBeenCalledWith('Readable');
		vi.restoreAllMocks();
	});

	/** A list read through the app's own `HttpClient` and this interceptor, as an export reads it. */
	const listRead = (reading?: { waits: true }) => {
		const notifier = { showError: vi.fn() };
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideHttpClient(withInterceptorsFromDi()),
				provideHttpClientTesting(),
				{ provide: HTTP_INTERCEPTORS, useClass: GlobalErrorHandlerInterceptor, multi: true },
				{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'Readable' } },
				{ provide: LoggingService, useValue: { logError: vi.fn() } },
				{ provide: NotificationService, useValue: notifier },
			],
		});
		const client = TestBed.inject(HttpClient);
		const http = TestBed.inject(HttpTestingController);
		const done = everyItem(
			(page) => client.get<{ items: { id: string }[]; total: number }>('/list', { params: { page } }),
			reading,
		).catch((error: HttpErrorResponse) => error.status);
		const next = () => vi.waitFor(() => http.expectOne((sent) => sent.url === '/list'));
		const refuse = async (status: number) =>
			(await next()).flush(null, { status, statusText: 'Refused', headers: { 'retry-after': '0' } });
		return { done, next, refuse, notifier };
	};

	it('says nothing of too many calls while an export’s reader waits to call again', async () => {
		const { done, next, refuse, notifier } = listRead({ waits: true });
		await refuse(429);
		(await next()).flush({ items: [{ id: 'a' }], total: 1 });
		expect(await done).toEqual([{ id: 'a' }]);
		expect(notifier.showError).not.toHaveBeenCalled();
		vi.restoreAllMocks();
	});

	it('says it once when waiting didn’t help, and at once on a screen that doesn’t wait', async () => {
		const reading = listRead({ waits: true });
		for (let turn = 0; turn <= TURNS_WAITED; turn += 1) {
			expect(reading.notifier.showError).not.toHaveBeenCalled();
			await reading.refuse(429);
		}
		expect(await reading.done).toBe(429);
		expect(reading.notifier.showError).toHaveBeenCalledOnce();

		const screen = listRead();
		await screen.refuse(429);
		expect(await screen.done).toBe(429);
		expect(screen.notifier.showError).toHaveBeenCalledOnce();
		vi.restoreAllMocks();
	});

	it('shows every other failure of such a reading', async () => {
		const { done, refuse, notifier } = listRead({ waits: true });
		await refuse(500);
		expect(await done).toBe(500);
		expect(notifier.showError).toHaveBeenCalledOnce();
		vi.restoreAllMocks();
	});

	it('holds that mark for the call alone, also when making it fails', () => {
		expect([isCalledInTurn(), callInTurn(isCalledInTurn), isCalledInTurn()]).toEqual([false, true, false]);
		const making = () => {
			throw new Error('no address');
		};
		expect(() => callInTurn(making)).toThrow('no address');
		expect(isCalledInTurn()).toBe(false);
	});
});

describe('LoaderInterceptor', () => {
	/** `slow` answers after the loader's tick, as a real request does; otherwise the answer comes at once. */
	const run = async (method: 'GET' | 'POST', slow = false, context = new HttpContext()) => {
		const store = {
			showLoader: vi.fn(),
			showButtonSpinner: vi.fn(),
			hideLoader: vi.fn(),
			hideButtonSpinner: vi.fn(),
		};
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [LoaderInterceptor, { provide: LoaderStore, useValue: store }] });
		await firstValueFrom(
			TestBed.inject(LoaderInterceptor).intercept(
				method === 'GET'
					? new HttpRequest('GET', '/x', { context })
					: new HttpRequest('POST', '/x', null, { context }),
				handler(slow ? timer(0).pipe(map(() => ({ type: 0 }))) : of({ type: 0 })),
			),
		);
		await Promise.resolve();
		return store;
	};

	it('shows the page loader for a read, and the spinner for a write, then hides them', async () => {
		const read = await run('GET', true);
		expect(read.showLoader).toHaveBeenCalledWith(true);
		expect(read.showButtonSpinner).toHaveBeenCalledWith(false);
		expect(read.hideLoader).toHaveBeenCalledOnce();
		expect(read.hideButtonSpinner).toHaveBeenCalledOnce();
		const write = await run('POST', true);
		expect(write.showLoader).toHaveBeenCalledWith(false);
		expect(write.showButtonSpinner).toHaveBeenCalledWith(true);
	});

	it('never covers the page for a request marked to show its own progress (the Inbox, the minute checks)', async () => {
		const marked = new HttpContext().set(NO_PAGE_COVER, true);
		for (const method of ['GET', 'POST'] as const) {
			const store = await run(method, true, marked);
			expect(store.showLoader).not.toHaveBeenCalled();
			expect(store.showButtonSpinner).not.toHaveBeenCalled();
			expect(store.hideLoader).not.toHaveBeenCalled();
		}
	});

	it('never shows the loader for a request that ended before it could appear (answered at once or cancelled)', async () => {
		const quick = await run('GET');
		expect(quick.showLoader).not.toHaveBeenCalled();
		expect(quick.hideLoader).not.toHaveBeenCalled();
	});
});

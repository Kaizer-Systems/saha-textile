import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { TranslocoService } from '@jsverse/transloco';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BACKGROUND_REQUEST } from '@core/interceptors/background-request';
import { AuthStore } from '@core/state/auth.store';

import { KeptStockAlerts } from './kept-stock-alerts';
import { readNotifyIntents, rememberNotifyIntent } from './notify-intent';

const GONE = { error: { code: 'not_found', message: 'Variant not found', issues: [{ code: 'variant_not_found' }] } };
const fails = (status: number, error: unknown = null) => throwError(() => new HttpErrorResponse({ status, error }));
const waiting = () => readNotifyIntents(sessionStorage).map(({ slug, by }) => [slug, by]);

const setup = (platform = 'browser') => {
	const user = signal<{ id: string } | null>(null);
	const events = new Subject<unknown>();
	const router = { events, url: '/product/red' };
	const post = vi.fn((..._asked: unknown[]) => of<unknown>({ ok: true }));
	const toastr = { success: vi.fn(), error: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: PLATFORM_ID, useValue: platform },
			{ provide: AuthStore, useValue: { user } },
			{ provide: Router, useValue: router },
			{ provide: HttpClient, useValue: { post } },
			{ provide: ToastrService, useValue: toastr },
			{ provide: TranslocoService, useValue: { translate: (key: string) => `[${key}]` } },
		],
	});
	TestBed.inject(KeptStockAlerts);
	/** Until what was asked has been answered. */
	const settle = async () => {
		TestBed.tick();
		for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
	};
	const go = async (url: string) => {
		router.url = url;
		events.next(new NavigationEnd(1, url, url));
		await settle();
	};
	const signIn = async (id: string) => {
		router.url = '/auth/login';
		user.set({ id });
		await settle();
		await go('/account/dashboard');
	};
	const asked = () => post.mock.calls.map(([url]) => String(url).split('/products/')[1]);
	return { user, events, router, post, toastr, settle, go, signIn, asked };
};

afterEach(() => sessionStorage.clear());

describe('KeptStockAlerts', () => {
	it('sends what a guest asked on the first page after the sign-in, and says that it is saved', async () => {
		const { post, toastr, signIn, go, asked, user, settle, router } = setup();
		rememberNotifyIntent(sessionStorage, 'red saree', 'SKU-1');
		await go('/auth/login');
		expect(post).not.toHaveBeenCalled();
		router.url = '/auth/login';
		user.set({ id: 'cus_1' });
		await settle();
		expect(post).not.toHaveBeenCalled();

		await signIn('cus_1');
		expect(asked()).toEqual(['red%20saree/stock-alerts']);
		const [, body, options] = post.mock.calls[0] as [
			string,
			object,
			{ context: { get: (key: unknown) => unknown } },
		];
		expect(body).toEqual({ variantSku: 'SKU-1' });
		expect(options).toMatchObject({ withCredentials: true });
		expect(options.context.get(BACKGROUND_REQUEST)).toBe(true);
		expect(toastr.success.mock.calls).toEqual([['[stock_alert_saved]']]);
		expect(sessionStorage.getItem('st_notify_intent')).toBeNull();
		await go('/collections');
		expect(post).toHaveBeenCalledOnce();
	});

	it('sends it when the page opens already signed in, and not at the start of a navigation', async () => {
		const { post, user, events, settle } = setup();
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		events.next(new NavigationStart(1, '/cart'));
		await settle();
		expect(post).not.toHaveBeenCalled();
		user.set({ id: 'cus_1' });
		await settle();
		expect(post).toHaveBeenCalledOnce();
	});

	it('keeps it until the shop has answered, and sends it again at the next page', async () => {
		const { post, toastr, signIn, go } = setup();
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		post.mockReturnValueOnce(fails(0)).mockReturnValueOnce(fails(503)).mockReturnValueOnce(fails(429));
		await signIn('cus_1');
		expect(waiting()).toEqual([['red', 'cus_1']]);
		await go('/collections');
		await go('/cart');
		expect(waiting()).toEqual([['red', 'cus_1']]);
		// An outage is said once.
		expect(toastr.error.mock.calls).toEqual([['[something_went_wrong_please_try_again]']]);
		expect(toastr.success).not.toHaveBeenCalled();

		await go('/');
		expect(post).toHaveBeenCalledTimes(4);
		expect(waiting()).toEqual([]);
		expect(toastr.success).toHaveBeenCalledOnce();
	});

	it('sends it once while an answer is awaited, however many pages are opened', async () => {
		const { post, signIn, go } = setup();
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		post.mockReturnValue(NEVER);
		await signIn('cus_1');
		await go('/collections');
		await go('/cart');
		expect(post).toHaveBeenCalledOnce();
		expect(waiting()).toEqual([['red', 'cus_1']]);
	});

	it('says why it was refused and lets it go, and still sends the others', async () => {
		const { post, toastr, signIn, asked } = setup();
		rememberNotifyIntent(sessionStorage, 'gone', 'SKU-1');
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-2');
		rememberNotifyIntent(sessionStorage, 'blue', 'SKU-3');
		post.mockReturnValueOnce(fails(404, GONE));
		await signIn('cus_1');
		expect(asked()).toEqual(['gone/stock-alerts', 'red/stock-alerts', 'blue/stock-alerts']);
		expect(toastr.error.mock.calls).toEqual([['[refused_variant_not_found]']]);
		expect(toastr.success).toHaveBeenCalledOnce();
		expect(waiting()).toEqual([]);
	});

	it('waits quietly for the same person when their session ends meanwhile', async () => {
		const { post, toastr, user, signIn, go, asked } = setup();
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		rememberNotifyIntent(sessionStorage, 'blue', 'SKU-3');
		post.mockImplementationOnce(() => {
			user.set(null);
			return fails(401);
		});
		await signIn('cus_1');
		await go('/');
		expect(asked()).toEqual(['red/stock-alerts']);
		expect(toastr.error).not.toHaveBeenCalled();
		expect(waiting()).toEqual([
			['blue', null],
			['red', 'cus_1'],
		]);
		await signIn('cus_1');
		expect(asked()).toEqual(['red/stock-alerts', 'blue/stock-alerts', 'red/stock-alerts']);
		expect(waiting()).toEqual([]);
	});

	it('is never sent for somebody else', async () => {
		const { post, signIn, asked } = setup();
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		post.mockReturnValueOnce(fails(0));
		await signIn('cus_1');
		await signIn('cus_2');
		expect(asked()).toEqual(['red/stock-alerts']);
		expect(waiting()).toEqual([]);
	});

	it('does nothing on the server', async () => {
		const { post, signIn } = setup('server');
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		await signIn('cus_1');
		expect(post).not.toHaveBeenCalled();
	});
});

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, ConsoleApi } from './console-api';
import { ConsoleSession } from './session';

const TRY = 'The console API did not answer. Try again.';
const LOOK = 'The console API did not answer. See whether it went through before you try again.';

/** A call the console never answered says so in plain words, never in the browser's ("Failed to fetch"). */
describe('a call the console did not answer', () => {
	const fetched = vi.fn<() => Promise<Response>>();
	let api: ConsoleApi;

	beforeEach(() => {
		vi.stubGlobal('fetch', fetched);
		TestBed.configureTestingModule({
			providers: [provideRouter([{ path: '**', children: [] }]), provideTanStackQuery(new QueryClient())],
		});
		api = TestBed.inject(ConsoleApi);
		TestBed.inject(ConsoleSession).set('token-1');
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		fetched.mockReset();
		sessionStorage.clear();
	});

	const said = async (press: () => Promise<unknown>) => {
		const error = await press().then(
			() => null,
			(one: unknown) => one,
		);
		expect(error).toBeInstanceOf(ApiError);
		return [(error as ApiError).message, (error as ApiError).status];
	};
	const html = (status: number) => new Response('<html>Bad gateway</html>', { status });
	/** An answer that is cut off while it is read. */
	const cutOff = () => {
		const cut = () => Promise.reject(new TypeError('network error'));
		return { ok: true, status: 200, json: cut, blob: cut } as unknown as Response;
	};

	it.each([
		['the network is gone', () => Promise.reject(new TypeError('Failed to fetch')), 0],
		['it took too long', () => Promise.reject(new DOMException('signal timed out', 'TimeoutError')), 0],
		['the gateway says so', () => Promise.resolve(html(502)), 502],
		['the tunnel says so', () => Promise.resolve(html(530)), 530],
		['the answer is cut off on its way', () => Promise.resolve(cutOff()), 0],
	] as const)('when %s', async (_why, answer, status) => {
		fetched.mockImplementation(answer);
		expect(await said(() => api.health())).toEqual([TRY, status]);
		expect(await said(() => api.codeRaw('p', 'r', 'main', 'a.png'))).toEqual([TRY, status]);
		// A sign-in changes nothing that would have to be looked up; a change may have gone through.
		expect(await said(() => api.unlock({ account: 'a', pin: '123456' } as never))).toEqual([TRY, status]);
		expect(await said(() => api.removeAccount('acc_1', '123456'))).toEqual([LOOK, status]);
	});

	it('takes a page that isn’t the console’s for no answer', async () => {
		fetched.mockImplementation(() => Promise.resolve(html(200)));
		expect(await said(() => api.health())).toEqual([TRY, 0]);
	});

	it('keeps the console’s own words, whatever their status, and names a refusal without any', async () => {
		const answering = (body: string, status: number) =>
			fetched.mockImplementation(() => Promise.resolve(new Response(body, { status })));
		answering('{"message":"Cloudflare did not answer."}', 502);
		expect(await said(() => api.health())).toEqual(['Cloudflare did not answer.', 502]);
		expect(await said(() => api.codeRaw('p', 'r', 'main', 'a.png'))).toEqual(['Cloudflare did not answer.', 502]);
		answering('', 500);
		expect(await said(() => api.health())).toEqual(['/api/health answered 500', 500]);
		// A file's route writes its reason as plain text; any other page without words is named with its status.
		answering('This file is not in main.', 404);
		expect(await said(() => api.codeRaw('p', 'r', 'main', 'a.png'))).toEqual(['This file is not in main.', 404]);
		expect(await said(() => api.health())).toEqual(['/api/health answered 404', 404]);
		answering('{"error":"Not found"}', 404);
		expect(await said(() => api.health())).toEqual(['/api/health answered 404', 404]);
		answering('null', 404);
		expect(await said(() => api.health())).toEqual(['/api/health answered 404', 404]);
		// A refusal that is cut off while it is read.
		const broken = { ok: false, status: 500, text: () => Promise.reject(new TypeError('network error')) };
		fetched.mockImplementation(() => Promise.resolve(broken as unknown as Response));
		expect(await said(() => api.health())).toEqual(['/api/health answered 500', 500]);
	});
});

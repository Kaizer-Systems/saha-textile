import { describe, expect, it, vi } from 'vitest';

import { JOBS_PAUSED_SECONDS, shopJobsPaused } from './jobs-paused.js';

/** A made-up server environment; its key is a name only, and every answer is local. */
const staging = {
	name: 'staging',
	label: 'Staging',
	cloudId: 'do1',
	domains: ['staging.example.com', 'api-staging.example.com'],
};
const keys = (value: string | null = 'example-ops-key') => ({ get: vi.fn(() => value) });
const answer = (status: number, body: unknown) =>
	vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

describe('the shop admin’s jobs-paused notice, from the console', () => {
	it('puts the notice up for a bounded time with the environment’s operations key', async () => {
		const http = answer(200, { pausedUntil: '2026-12-07T10:05:00.000Z', secondsLeft: 300 });
		const key = keys();
		const got = await shopJobsPaused(staging, key, 300, http as never);
		expect(got).toMatchObject({ state: 'ok', data: { pausedUntil: '2026-12-07T10:05:00.000Z', secondsLeft: 300 } });
		expect(key.get).toHaveBeenCalledWith('CONSOLE_OPS_TOKEN_STAGING');
		const [url, init] = http.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://api-staging.example.com/ops/jobs-paused');
		expect(init.method).toBe('PUT');
		expect(init.body).toBe('{"seconds":300}');
		expect(init.headers).toEqual({
			authorization: 'Bearer example-ops-key',
			'user-agent': 'release-console',
			'content-type': 'application/json',
		});
	});

	it('takes it down with no body', async () => {
		const http = answer(200, { pausedUntil: null, secondsLeft: 0 });
		const got = await shopJobsPaused(staging, keys(), null, http as never);
		expect(got).toMatchObject({ state: 'ok', data: { pausedUntil: null, secondsLeft: 0 } });
		const [, init] = http.mock.calls[0] as unknown as [string, RequestInit];
		expect(init.method).toBe('DELETE');
		expect(init.body).toBeUndefined();
		expect(init.headers).toEqual({ authorization: 'Bearer example-ops-key', 'user-agent': 'release-console' });
	});

	it('refuses a length the shop API would refuse, before asking it', async () => {
		const http = answer(200, {});
		for (const seconds of [JOBS_PAUSED_SECONDS.min - 1, JOBS_PAUSED_SECONDS.max + 1, 12.5])
			expect(await shopJobsPaused(staging, keys(), seconds, http as never)).toEqual({
				state: 'error',
				message: 'The notice lasts 10 to 3600 whole seconds.',
			});
		expect(http).not.toHaveBeenCalled();
	});

	it('says why it cannot reach the notice: this computer, no key name, no key, no api domain', async () => {
		const http = answer(200, {});
		expect(await shopJobsPaused({ ...staging, cloudId: null }, keys(), 60, http as never)).toEqual({
			state: 'not-connected',
			message: 'Staging runs on this computer, where no move runs.',
		});
		expect(await shopJobsPaused({ ...staging, name: 'qa', label: 'QA' }, keys(), 60, http as never)).toEqual({
			state: 'not-connected',
			message: 'QA has no operations key name.',
		});
		expect(await shopJobsPaused(staging, keys(null), 60, http as never)).toMatchObject({
			state: 'not-connected',
			message: expect.stringContaining('Add CONSOLE_OPS_TOKEN_STAGING in Infisical'),
		});
		expect(
			await shopJobsPaused({ ...staging, domains: ['staging.example.com'] }, keys(), 60, http as never),
		).toEqual({ state: 'not-connected', message: 'Staging names no api… domain.' });
		expect(http).not.toHaveBeenCalled();
	});

	it('reports what the shop API answered when it is not the notice', async () => {
		expect(await shopJobsPaused(staging, keys(), 60, answer(404, {}) as never)).toEqual({
			state: 'not-connected',
			message:
				'api-staging.example.com answered 404 to /ops/jobs-paused: neither OPS_CONSOLE_TOKEN nor OPS_TOKEN is set there, or its API is older than the notice.',
		});
		expect(await shopJobsPaused(staging, keys(), 60, answer(401, {}) as never)).toEqual({
			state: 'error',
			message: 'api-staging.example.com answered 401 to /ops/jobs-paused.',
		});
		expect(await shopJobsPaused(staging, keys(), 60, answer(200, 'not json') as never)).toEqual({
			state: 'error',
			message: 'api-staging.example.com answered /ops/jobs-paused in an unknown shape.',
		});
		expect(await shopJobsPaused(staging, keys(), 60, answer(200, { pausedUntil: 'soon' }) as never)).toEqual({
			state: 'error',
			message: 'api-staging.example.com answered /ops/jobs-paused in an unknown shape.',
		});
	});

	it('reports a shop API that does not answer at all', async () => {
		const down = vi.fn(async () => {
			throw new Error('connect ECONNREFUSED');
		});
		expect(await shopJobsPaused(staging, keys(), 60, down as never)).toEqual({
			state: 'error',
			message: 'api-staging.example.com did not answer: connect ECONNREFUSED',
		});
		const odd = vi.fn(async () => {
			throw 'aborted';
		});
		expect(await shopJobsPaused(staging, keys(), null, odd as never)).toEqual({
			state: 'error',
			message: 'api-staging.example.com did not answer.',
		});
	});

	it('reaches the real fetch when none is given', async () => {
		const real = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(JSON.stringify({ pausedUntil: null, secondsLeft: 0 }), { status: 200 }));
		expect((await shopJobsPaused(staging, keys(), null)).state).toBe('ok');
		expect(real).toHaveBeenCalledOnce();
		real.mockRestore();
	});
});

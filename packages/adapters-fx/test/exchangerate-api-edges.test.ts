import { afterEach, describe, expect, it, vi } from 'vitest';

import { ExchangeRateApiFxAdapter } from '../src/index';

const answer = (status: number, body: unknown) =>
	vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));

afterEach(() => {
	vi.useRealTimers();
});

describe('ExchangeRate-API edge cases', () => {
	it.each([
		['a negative rate', { USD: -0.0113 }],
		['a rate sent as text', { USD: '0.0113' }],
		['a missing rate value', { USD: null }],
	])('refuses a table holding %s, so a broken price never reaches the shop', async (_label, rates) => {
		const fx = new ExchangeRateApiFxAdapter({ fetch: answer(200, { result: 'success', base_code: 'INR', rates }) });
		await expect(fx.getAllRatesFromINR()).rejects.toThrow('ExchangeRate-API sent no rates');
	});

	it('refuses a 200 answer whose body is not JSON', async () => {
		const http: typeof fetch = async () => new Response('<html>maintenance</html>', { status: 200 });
		await expect(new ExchangeRateApiFxAdapter({ fetch: http }).getAllRatesFromINR()).rejects.toThrow(
			/^ExchangeRate-API sent no rates$/,
		);
	});

	it('names only the status when the error body has no error type', async () => {
		const fx = new ExchangeRateApiFxAdapter({ fetch: answer(500, { result: 'error' }) });
		await expect(fx.getAllRatesFromINR()).rejects.toThrow(/^ExchangeRate-API answered 500$/);
	});

	it('prefers the keyed table when an answer carries both tables', async () => {
		const fx = new ExchangeRateApiFxAdapter({
			fetch: answer(200, {
				result: 'success',
				base_code: 'INR',
				conversion_rates: { USD: 0.0113 },
				rates: { USD: 0.5 },
			}),
		});
		await expect(fx.getRateFromINR('USD')).resolves.toBe(0.0113);
	});

	it.each([
		['an empty key', ''],
		['a null key', null],
	])('reads the open endpoint with %s', async (_label, apiKey) => {
		const http = answer(200, { result: 'success', base_code: 'INR', rates: { USD: 0.0113 } });
		const fx = new ExchangeRateApiFxAdapter({ apiKey, fetch: http });
		expect(fx.usesKey).toBe(false);
		await fx.getAllRatesFromINR();
		expect(String(http.mock.calls[0]?.[0])).toBe('https://open.er-api.com/v6/latest/INR');
	});

	it('never puts the key in the error it raises', async () => {
		const secretish = 'test-key-not-real-123';
		const fx = new ExchangeRateApiFxAdapter({
			apiKey: secretish,
			fetch: answer(403, { result: 'error', 'error-type': 'invalid-key' }),
		});
		const error = await fx.getAllRatesFromINR().then(
			() => null,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).not.toContain(secretish);
	});

	it('names the currency as asked when a non-empty table lacks it', async () => {
		const fx = new ExchangeRateApiFxAdapter({
			fetch: answer(200, { result: 'success', base_code: 'INR', rates: { USD: 0.0113 } }),
		});
		await expect(fx.getRateFromINR('eur')).rejects.toThrow('ExchangeRate-API has no rate for eur');
	});

	it('fetches afresh on every call (no hidden cache between daily runs)', async () => {
		const http = answer(200, { result: 'success', base_code: 'INR', rates: { USD: 0.0113 } });
		const fx = new ExchangeRateApiFxAdapter({ fetch: http });
		await fx.getRateFromINR('USD');
		await fx.getRateFromINR('USD');
		expect(http).toHaveBeenCalledTimes(2);
	});

	it('waits the default 15 seconds before giving up', async () => {
		vi.useFakeTimers();
		let aborted = false;
		const http: typeof fetch = async (_input, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener(
					'abort',
					() => {
						aborted = true;
						reject(init.signal?.reason);
					},
					{ once: true },
				);
			});
		const fx = new ExchangeRateApiFxAdapter({ fetch: http });
		const assertion = expect(fx.getAllRatesFromINR()).rejects.toThrow('did not answer in time');
		await vi.advanceTimersByTimeAsync(14_999);
		expect(aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await assertion;
		expect(aborted).toBe(true);
	});

	it('clears its timer once the answer arrives, on success and on failure', async () => {
		vi.useFakeTimers();
		const ok = new ExchangeRateApiFxAdapter({
			fetch: answer(200, { result: 'success', base_code: 'INR', rates: { USD: 0.0113 } }),
		});
		await ok.getAllRatesFromINR();
		expect(vi.getTimerCount()).toBe(0);
		const refused = new ExchangeRateApiFxAdapter({ fetch: answer(503, { result: 'error' }) });
		await expect(refused.getAllRatesFromINR()).rejects.toThrow('answered 503');
		expect(vi.getTimerCount()).toBe(0);
	});

	it('keeps the abort as the cause of the timeout error', async () => {
		const abort = new Error('aborted');
		abort.name = 'AbortError';
		const fx = new ExchangeRateApiFxAdapter({ fetch: () => Promise.reject(abort) });
		const error = await fx.getAllRatesFromINR().then(
			() => null,
			(reason: unknown) => reason,
		);
		expect((error as Error).message).toBe('ExchangeRate-API did not answer in time');
		expect((error as Error).cause).toBe(abort);
	});
});

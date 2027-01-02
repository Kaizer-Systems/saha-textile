import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../src/config/app-config';
import { PAYMENT_REQUEST_PORTS } from '../src/infra/tokens';
import { ANSWER_WITHIN_MS, demoOrdersProblems, injectApi, runDemoOrders } from '../src/sandbox/demo-orders-tool';
import { PayPalTestRequests } from '../src/sandbox/paypal-test-requests';

const h = vi.hoisted(() => ({
	setUp: vi.fn(async () => undefined),
	load: vi.fn(async () => undefined),
	run: vi.fn(async (): Promise<unknown> => ({
		placed: 2,
		outcomes: { delivered: 2 },
		failures: [{ n: 3, step: 'create', status: 409, message: 'refused' }],
	})),
	made: [] as unknown[][],
}));

vi.mock('../src/sandbox/demo-orders-run', () => ({
	DemoOrdersRun: class {
		constructor(...args: unknown[]) {
			h.made.push(args);
		}
		setUp = h.setUp;
		load = h.load;
		run = h.run;
	},
}));

const base = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) };
const sandboxConfig = (overrides: Record<string, string | undefined> = {}) =>
	loadConfig({
		...base,
		SANDBOX_MODE: 'true',
		SANDBOX_SNAPSHOT_FILE: '/srv/sandbox/demo.json.gz',
		MONGODB_DB_NAME: 'saha_textile_sandbox',
		PAYPAL_CLIENT_ID: 'test-client',
		PAYPAL_CLIENT_SECRET: 'test-secret',
		PAYPAL_ENV: 'sandbox',
		...overrides,
	} as NodeJS.ProcessEnv);
/** A once-only key: a UUID in double quotes. */
const ONCE_KEY = expect.stringMatching(/^"[0-9a-f-]{36}"$/) as string;
const options = (overrides: object = {}) => ({
	orders: 600,
	seed: 7,
	postalPlaces: null as string | null,
	snapshot: null as string | null,
	today: new Date('2026-12-03T10:00:00.000Z'),
	...overrides,
});

const typedStock = { take: async () => [], giveBack: async () => undefined };

afterEach(() => {
	vi.useRealTimers();
	h.made.length = 0;
});

describe('the in-process admin API', () => {
	it('keeps the sign-in cookies, sends the CSRF token on writes, and reads JSON, words or nothing', async () => {
		const answers = [
			{ statusCode: 200, body: '{"csrfToken":"tok"}', cookies: [{ name: 'st_admin', value: 's1' }] },
			{
				statusCode: 200,
				body: '{"ok":true}',
				cookies: [
					{ name: 'st_admin', value: '' },
					{ name: 'st_csrf', value: 'c' },
				],
			},
			{ statusCode: 500, body: 'plain words', cookies: [] },
			{ statusCode: 204, body: '', cookies: [] },
		];
		const inject = vi.fn(async (_sent: Record<string, unknown>) => answers.shift() as never);
		const api = injectApi({ inject });
		await api.signIn();
		expect(inject).toHaveBeenLastCalledWith({
			method: 'POST',
			url: '/sandbox/sign-in-as',
			headers: { 'idempotency-key': ONCE_KEY },
			payload: { role: 'administrator' },
		});
		expect(await api.call('POST', '/admin/x', { a: 1 })).toEqual({ status: 200, json: { ok: true } });
		expect(inject).toHaveBeenLastCalledWith({
			method: 'POST',
			url: '/admin/x',
			headers: { cookie: 'st_admin=s1', 'x-csrf-token': 'tok', 'idempotency-key': ONCE_KEY },
			payload: { a: 1 },
		});
		const keys = inject.mock.calls.map(([sent]) => (sent.headers as Record<string, string>)['idempotency-key']);
		expect(new Set(keys).size).toBe(2);
		expect(await api.call('GET', '/admin/y')).toEqual({ status: 500, json: 'plain words' });
		expect(inject).toHaveBeenLastCalledWith({ method: 'GET', url: '/admin/y', headers: { cookie: 'st_csrf=c' } });
		expect(await api.call('POST', '/admin/z')).toEqual({ status: 204, json: null });
	});

	it('says when the demo Administrator cannot sign in, and gives up on a route that never answers', async () => {
		await expect(
			injectApi({ inject: async () => ({ statusCode: 404, body: '', cookies: [] }) }).signIn(),
		).rejects.toThrow('Could not sign in as the demo Administrator (404).');
		const silent = injectApi({ inject: () => new Promise(() => undefined) }, 5);
		await expect(silent.call('GET', '/admin/slow')).rejects.toThrow('GET /admin/slow gave no answer in 0.005 s');
		expect(ANSWER_WITHIN_MS).toBe(60_000);
	});
});

describe('the demo orders tool', () => {
	it('runs only on a sandbox, after the window, with PayPal’s test keys and a sensible count', () => {
		expect(
			demoOrdersProblems(options(), { config: sandboxConfig(), databaseName: 'saha_textile_sandbox' }),
		).toEqual([]);
		expect(
			demoOrdersProblems(options({ orders: 0, today: new Date('2026-11-30T10:00:00.000Z') }), {
				config: loadConfig({ ...base, MONGODB_DB_NAME: 'saha_textile_local' } as NodeJS.ProcessEnv),
				databaseName: 'saha_textile_local',
			}),
		).toEqual([
			'Run it with the sandbox’s settings: SANDBOX_MODE=true.',
			'Refused: saha_textile_local is not a sandbox database (its name must end in _sandbox).',
			'The demo orders run to 2026-11-30; run this after that day.',
			'PayPal’s test keys must be set (PAYPAL_ENV=sandbox): foreign demo orders are paid in its test mode.',
			'--orders must be 1 or more.',
		]);
	});

	it('refuses before it builds anything', async () => {
		const createApp = vi.fn();
		await expect(
			runDemoOrders(options(), {
				config: sandboxConfig(),
				databaseName: 'saha_textile_local',
				clock: { set: vi.fn(), real: vi.fn(), restore: vi.fn() },
				typedStock,
				createApp,
				loadPostalPlaces: vi.fn(),
				writeSnapshot: vi.fn(),
				say: vi.fn(),
			}),
		).rejects.toThrow('is not a sandbox database');
		expect(createApp).not.toHaveBeenCalled();
	});

	function app() {
		const quiet = { stop: vi.fn(async () => undefined) };
		const ports = new Map<string, unknown>();
		const inject = vi.fn(async (request: { url: string }) =>
			request.url === '/sandbox/sign-in-as'
				? { statusCode: 200, body: '{"csrfToken":"tok"}', cookies: [] }
				: { statusCode: 200, body: '{"orders":2,"rows":3}', cookies: [] },
		);
		return {
			quiet,
			ports,
			instance: {
				init: vi.fn(async () => undefined),
				close: vi.fn(async () => undefined),
				inject,
				get: vi.fn((token: unknown) => (token === PAYMENT_REQUEST_PORTS ? ports : quiet)),
			},
		};
	}

	it('replays the orders with PayPal in test mode and nothing running on its own, then the places, Insights and copy', async () => {
		const { instance, quiet, ports } = app();
		const clock = { set: vi.fn(), real: vi.fn(), restore: vi.fn() };
		const said: string[] = [];
		const config = sandboxConfig();
		const createApp = vi.fn(async () => instance as never);
		const loadPostalPlaces = vi.fn(async () => 'Loaded 9 postal places.');
		const writeSnapshot = vi.fn(async () => 'Saved the copy.');
		const result = await runDemoOrders(
			options({ orders: 3, postalPlaces: '/geo/places.gz', snapshot: '/tmp/demo.json.gz' }),
			{
				config,
				databaseName: 'saha_textile_sandbox',
				clock,
				typedStock,
				createApp,
				loadPostalPlaces,
				writeSnapshot,
				say: (line) => said.push(line),
			},
		);
		expect(createApp).toHaveBeenCalledWith({ ...config, rateLimitMax: 1_000_000 });
		// Every background job runs from the timed-job registry, which stops as a whole.
		expect(quiet.stop).toHaveBeenCalledTimes(1);
		expect(ports.get('paypal')).toBeInstanceOf(PayPalTestRequests);
		expect(h.made[0]?.slice(1, 3)).toEqual([clock, 7]);
		expect(h.made[0]?.[4]).toBe(typedStock);
		expect(h.run).toHaveBeenCalledWith(expect.any(Array));
		expect((h.run.mock.calls[0] as unknown as [unknown[]])[0]).toHaveLength(3);
		expect(result).toMatchObject({ placed: 2 });
		expect(loadPostalPlaces).toHaveBeenCalledWith('/geo/places.gz', expect.arrayContaining(['IN']));
		expect(writeSnapshot).toHaveBeenCalledWith('/tmp/demo.json.gz');
		expect(said).toEqual([
			'Placed 2 orders: {"delivered":2}; 1 stopped.',
			'  order 3, create: refused',
			'Loaded 9 postal places.',
			'Insights rebuilt (200): {"orders":2,"rows":3}',
			'Saved the copy.',
		]);
		expect(clock.real).toHaveBeenCalledTimes(2);
		expect(instance.close).toHaveBeenCalled();

		said.length = 0;
		await runDemoOrders(options({ orders: 1 }), {
			config,
			databaseName: 'saha_textile_sandbox',
			clock,
			typedStock,
			createApp: async () => app().instance as never,
			loadPostalPlaces,
			writeSnapshot,
			say: (line) => said.push(line),
		});
		expect(loadPostalPlaces).toHaveBeenCalledTimes(1);
		expect(writeSnapshot).toHaveBeenCalledTimes(1);
		expect(said.at(-1)).toBe('Insights rebuilt (200): {"orders":2,"rows":3}');
	});

	it('closes the app and puts the real time back even when a step of the tool fails', async () => {
		const { instance } = app();
		h.load.mockRejectedValueOnce(new Error('no products'));
		const clock = { set: vi.fn(), real: vi.fn(), restore: vi.fn() };
		await expect(
			runDemoOrders(options(), {
				config: sandboxConfig(),
				databaseName: 'saha_textile_sandbox',
				clock,
				typedStock,
				createApp: async () => instance as never,
				loadPostalPlaces: vi.fn(),
				writeSnapshot: vi.fn(),
				say: vi.fn(),
			}),
		).rejects.toThrow('no products');
		expect(clock.real).toHaveBeenCalled();
		expect(instance.close).toHaveBeenCalled();
	});
});

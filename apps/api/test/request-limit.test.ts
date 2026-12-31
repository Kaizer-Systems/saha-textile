import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

import rateLimit from '@fastify/rate-limit';
import { HttpException } from '@nestjs/common';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	REQUEST_LIMIT_NAMESPACE,
	attachRequestLimitStore,
	requestLimitOptions,
	requestLimitStore,
} from '../src/common/request-limit';
import { loadConfig } from '../src/config/app-config';
import { RedisCounterStore } from '../src/infra/cluster/shared-limit';

/**
 * The general request limit (N-06): one count in Redis shared by every API copy, and a Redis outage lets requests
 * through uncounted. The shared count is checked against a real Redis when `RUN_REDIS_IT=1` (the local Redis asks
 * for `REDIS_PASSWORD`; database 15 is the tests' own).
 */
const config = (env: Record<string, string> = {}) =>
	loadConfig({
		JWT_ACCESS_SECRET: 'a'.repeat(32),
		JWT_REFRESH_SECRET: 'b'.repeat(32),
		CSRF_SECRET: 'c'.repeat(32),
		...env,
	});

const stores: Array<ReturnType<typeof requestLimitStore>> = [];
const apps: FastifyInstance[] = [];

afterEach(async () => {
	await Promise.all(apps.splice(0).map((app) => app.close()));
	stores.splice(0).forEach((store) => store.disconnect());
	vi.restoreAllMocks();
});

/** One API copy: its own Fastify and its own Redis client, counting in the shared store. */
async function copy(settings: ReturnType<typeof config>) {
	const store = requestLimitStore(settings, { warn: () => undefined } as never);
	stores.push(store);
	const app = Fastify();
	apps.push(app);
	attachRequestLimitStore(app, store);
	await app.register(rateLimit, { ...requestLimitOptions(settings), redis: store });
	app.post('/auth/storefront/login/password', async () => ({ ok: true }));
	app.get('/catalog/home', async () => ({ ok: true }));
	await app.ready();
	return { app, store };
}

/**
 * A Redis that answers until it is frozen, then keeps its connections open and says nothing, as one on a server whose
 * every process is paused does.
 */
async function redisThatFreezes() {
	const state = { frozen: false, counted: 0 };
	const sockets = new Set<Socket>();
	const server: Server = createServer((socket) => {
		sockets.add(socket);
		socket.on('error', () => undefined);
		socket.on('data', (data) => {
			if (state.frozen) return;
			// One reply for each command sent; the count script's reply is the count and the window's time left.
			for (const command of data.toString().split(/^(?=\*\d+\r\n)/m)) {
				const count = /^\$(4|7)\r\n(EVAL|EVALSHA)\r$/im.test(command);
				if (count) state.counted += 1;
				socket.write(count ? '*2\r\n:1\r\n:60000\r\n' : '+OK\r\n');
			}
		});
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return {
		port: (server.address() as AddressInfo).port,
		freeze: () => void (state.frozen = true),
		/** Answers again; the connections it was silent on are gone. */
		thaw: () => {
			state.frozen = false;
			sockets.forEach((socket) => socket.destroy());
			sockets.clear();
		},
		counted: () => state.counted,
		close: () => {
			sockets.forEach((socket) => socket.destroy());
			return new Promise<void>((done) => server.close(() => done()));
		},
	};
}

describe('the general request limit', () => {
	it('lets a request through within a second when Redis is frozen: connected, and silent', async () => {
		const redis = await redisThatFreezes();
		try {
			const { app, store } = await copy(config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: String(redis.port) }));
			const post = () => app.inject({ method: 'POST', url: '/auth/storefront/login/password' });
			await vi.waitFor(() => expect(store.status).toBe('ready'), { timeout: 3_000 });
			expect((await post()).headers['x-ratelimit-remaining']).toBe('99');
			redis.freeze();
			const started = performance.now();
			const answer = await post();
			expect(answer.statusCode).toBe(200);
			expect(performance.now() - started).toBeLessThan(1_000);
		} finally {
			await redis.close();
		}
	}, 5_000);

	it.each(['general', 'shared'])(
		'never counts later what it gave up on while Redis was silent (the %s limit)',
		async (limit) => {
			const redis = await redisThatFreezes();
			const settings = config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: String(redis.port) });
			const counter = limit === 'shared' ? RedisCounterStore.connect(settings.redis) : null;
			try {
				counter?.open();
				const general = counter ? null : await copy(settings);
				const take = async () =>
					counter
						? (await counter.hit('ops:203.0.113.9', 60_000)).count
						: Number(
								(await general?.app.inject({ method: 'POST', url: '/auth/storefront/login/password' }))
									?.headers['x-ratelimit-remaining'],
							);
				await vi.waitFor(async () => expect(await take()).toBe(counter ? 1 : 99), { timeout: 3_000 });
				redis.freeze();
				await Promise.all([1, 2, 3].map(() => take().catch(() => undefined)));
				const before = redis.counted();
				redis.thaw();
				// The next count that is answered is the only one Redis hears of.
				await vi.waitFor(async () => expect(await take()).toBe(counter ? 1 : 99), { timeout: 3_000 });
				expect(redis.counted() - before).toBe(1);
			} finally {
				await counter?.close();
				await redis.close();
			}
		},
		10_000,
	);

	it('counts in Redis under the shared prefix, lets requests through when Redis fails, and keeps its rules', () => {
		const settings = config({ RATE_LIMIT_MAX: '7', RATE_LIMIT_WINDOW: '30 seconds' });
		const store = requestLimitStore(settings, { warn: () => undefined } as never);
		stores.push(store);
		// Nothing connects until the first count.
		expect(store.status).toBe('wait');
		expect(store.options).toMatchObject({
			enableOfflineQueue: false,
			maxRetriesPerRequest: 1,
			lazyConnect: true,
			connectionName: 'saha-textile-rate-limit',
		});
		const options = requestLimitOptions(settings);
		expect(options).toMatchObject({
			max: 7,
			timeWindow: '30 seconds',
			nameSpace: REQUEST_LIMIT_NAMESPACE,
			skipOnError: true,
		});
		expect(REQUEST_LIMIT_NAMESPACE).toBe('saha-textile:rate-limit:');
		const call = <T>(fn: unknown, input: unknown) => (fn as (input: unknown) => T)(input);
		expect(call(options.allowList, { method: 'GET', url: '/catalog/home' })).toBe(true);
		expect(call(options.allowList, { method: 'POST', url: '/auth/storefront/login/password' })).toBe(false);
		expect(call(options.allowList, { method: 'GET', url: '/health/ready', headers: {} })).toBe(false);
		expect(call(options.keyGenerator, { headers: {}, ip: '203.0.113.9' })).toBe('203.0.113.9');
		expect(call(options.errorResponseBuilder, {})).toBeInstanceOf(HttpException);
	});

	it('lets the shop’s page server draw 60 pages in a minute from its one address, and counts what lies beside its reads', async () => {
		const app = Fastify();
		apps.push(app);
		await app.register(rateLimit, requestLimitOptions(config({ RATE_LIMIT_MAX: '100' })));
		const reads = ['/storefront/brand', '/currency', '/catalog/categories/menu', '/catalog/products/x/view'];
		for (const path of [...reads, '/geo/countries']) app.get(path, async () => ({ ok: true }));
		await app.ready();
		const ask = async (url: string) =>
			(await app.inject({ method: 'GET', url, remoteAddress: '172.30.0.9' })).statusCode;
		const answers = new Set<number>();
		for (let page = 0; page < 60; page += 1) for (const url of reads) answers.add(await ask(url));
		expect([...answers]).toEqual([200]);
		// None of it used the address's share: another read still has all of it, and no more.
		for (let call = 0; call < 100; call += 1) expect(await ask('/geo/countries')).toBe(200);
		expect(await ask('/geo/countries')).toBe(429);
		expect(await ask('/storefront/brand')).toBe(200);
	});

	describe('the servers’ own calls', () => {
		const KEY = 'k'.repeat(64);
		const CONSOLE_KEY = 'c'.repeat(64);
		const LIMIT = 5;
		const edge = {
			'x-forwarded-proto': 'https',
			'x-forwarded-for': '203.0.113.9',
			'cf-connecting-ip': '203.0.113.9',
		};
		/** One API copy behind the edge, at five calls a minute. */
		const behindTheEdge = async (env: Record<string, string> = {}) => {
			const app = Fastify();
			apps.push(app);
			await app.register(
				rateLimit,
				requestLimitOptions(
					config({
						RATE_LIMIT_MAX: String(LIMIT),
						TRUST_PROXY: 'true',
						CLIENT_IP_HEADER: 'cf-connecting-ip',
						OPS_TOKEN: KEY,
						OPS_CONSOLE_TOKEN: CONSOLE_KEY,
						...env,
					}),
				),
			);
			for (const path of ['/health/ready', '/health/live', '/ops/jobs', '/opsy'])
				app.get(path, async () => ({ ok: true }));
			await app.ready();
			/** How many of ten calls one after the other were let through. */
			return async (url: string, headers: Record<string, string> = {}, remoteAddress = '172.30.0.254') => {
				let through = 0;
				for (let i = 0; i < 10; i++)
					if ((await app.inject({ method: 'GET', url, headers, remoteAddress })).statusCode === 200)
						through += 1;
				return through;
			};
		};

		it('leave the general limit: the private readiness check, and the operations address with one of its keys', async () => {
			const letThrough = await behindTheEdge();
			expect(await letThrough('/health/ready')).toBe(10);
			expect(await letThrough('/ops/jobs', { authorization: `Bearer ${KEY}` })).toBe(10);
			expect(await letThrough('/ops/jobs?hours=1', { ...edge, authorization: `Bearer ${CONSOLE_KEY}` })).toBe(10);
			// None of them used the address's share: its other calls still have all of it, and no more.
			expect(await letThrough('/health/live')).toBe(LIMIT);
		});

		it('are nobody else’s: a visitor’s readiness check, a wrong key and a typed server name count as before', async () => {
			const letThrough = await behindTheEdge();
			expect(await letThrough('/health/ready', edge)).toBe(LIMIT);
			const visitor = (address: string) => ({ ...edge, 'cf-connecting-ip': address });
			expect(await letThrough('/ops/jobs', { ...visitor('203.0.113.10'), 'x-ops-server': 'web-1' })).toBe(LIMIT);
			expect(
				await letThrough('/ops/jobs', { ...visitor('203.0.113.11'), authorization: `Bearer ${KEY.slice(1)}` }),
			).toBe(LIMIT);
			// The key opens nothing outside the operations address, and another spelling is another address.
			expect(await letThrough('/opsy', { ...visitor('203.0.113.12'), authorization: `Bearer ${KEY}` })).toBe(
				LIMIT,
			);
			expect(await letThrough('/health/ready?x=1')).toBe(LIMIT);
		});

		it('are counted while no proxy is trusted, when nothing tells a private call from a visitor’s', async () => {
			const letThrough = await behindTheEdge({ TRUST_PROXY: 'false' });
			expect(await letThrough('/health/ready')).toBe(LIMIT);
		});
	});

	it('says once a minute that Redis is unreachable, never on every reconnect', () => {
		let now = 1_000_000;
		const warn = vi.fn();
		const store = requestLimitStore(config(), { warn } as never, () => now);
		stores.push(store);
		store.emit('error', new Error('connect ECONNREFUSED'));
		now += 30_000;
		store.emit('error', new Error('connect ECONNREFUSED'));
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toBe(
			"The request limit's Redis is unreachable; requests are let through uncounted (Error).",
		);
		now += 30_001;
		store.emit('error', new Error('connect ECONNREFUSED'));
		expect(warn).toHaveBeenCalledTimes(2);
	});

	it('uses the Nest logger and the real clock by default', () => {
		const store = requestLimitStore(config());
		stores.push(store);
		expect(store.listenerCount('error')).toBe(1);
	});

	it('opens the connection when the server is ready without waiting on it, and closes it with the server', async () => {
		const store = { connect: vi.fn(async () => Promise.reject(new Error('refused'))), disconnect: vi.fn() };
		const app = Fastify();
		attachRequestLimitStore(app, store as never);
		await app.ready();
		expect(store.connect).toHaveBeenCalledTimes(1);
		await app.close();
		expect(store.disconnect).toHaveBeenCalledTimes(1);
	});

	it('lets every request through while Redis cannot be reached', async () => {
		// Nothing listens on port 1: each count fails at once and the limiter skips it.
		const { app, store } = await copy(config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: '1', RATE_LIMIT_MAX: '1' }));
		// The server's start opened the connection, which Redis refused.
		expect(store.status).not.toBe('wait');
		for (let index = 0; index < 4; index += 1) {
			const answer = await app.inject({ method: 'POST', url: '/auth/storefront/login/password' });
			expect(answer.statusCode).toBe(200);
		}
	});
});

describe.runIf(process.env.RUN_REDIS_IT === '1')('the general request limit on a real Redis', () => {
	it('is one limit across two API copies, and leaves public reads alone', async () => {
		const settings = config({
			REDIS_HOST: process.env.REDIS_HOST ?? '127.0.0.1',
			REDIS_PORT: process.env.REDIS_PORT ?? '6379',
			...(process.env.REDIS_PASSWORD ? { REDIS_PASSWORD: process.env.REDIS_PASSWORD } : {}),
			REDIS_DB: '15',
			RATE_LIMIT_MAX: '3',
		});
		const cleanup = requestLimitStore(settings);
		stores.push(cleanup);
		await cleanup.connect();
		const leftOver = await cleanup.keys(`${REQUEST_LIMIT_NAMESPACE}*`);
		if (leftOver.length) await cleanup.del(...leftOver);
		const one = await copy(settings);
		const two = await copy(settings);
		// Each copy's start opened its connection.
		await Promise.all(
			[one.store, two.store].map((store) =>
				store.status === 'ready' ? undefined : new Promise((resolve) => store.once('ready', resolve)),
			),
		);
		const [first, second] = [one.app, two.app];
		const login = (app: FastifyInstance) =>
			app.inject({ method: 'POST', url: '/auth/storefront/login/password', remoteAddress: '198.51.100.7' });
		const answers = [];
		for (const app of [first, second, first, second]) answers.push((await login(app)).statusCode);
		expect(answers).toEqual([200, 200, 200, 429]);
		expect((await first.inject({ method: 'GET', url: '/catalog/home' })).statusCode).toBe(200);
		await cleanup.del(...(await cleanup.keys(`${REQUEST_LIMIT_NAMESPACE}*`)));
	});
});

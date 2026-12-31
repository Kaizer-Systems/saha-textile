import { HttpException } from '@nestjs/common';
import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module';
import { SessionRefusal } from '../src/auth/session-refusal';
import { SessionService } from '../src/auth/session.service';
import { buildAdapter, createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config/app-config';
import { ConfigModule } from '../src/config/config.module';
import { MeilisearchSearch } from '../src/search/meilisearch-search';
import { PersistenceModule } from '../src/infra/persistence.module';
import { UnavailablePaymentGateway } from '../src/infra/unavailable-payment-gateway.adapter';
import { UnconfiguredStorageAdapter } from '../src/infra/unconfigured-storage.adapter';
import {
	SEARCH_PORT,
	STORAGE_PORT,
	NOTIFICATION_PORT,
	MEDIA_JOB_QUEUE,
	CDN_PURGE,
	YOUTUBE_PORT,
	INR_PAYMENT_GATEWAY,
} from '../src/infra/tokens';

const { app, registered, hooks, cors, connect, disconnect } = vi.hoisted(() => {
	const registered: Array<[unknown, Record<string, (...args: never[]) => unknown>]> = [];
	const hooks: Array<[string, (...args: unknown[]) => void]> = [];
	const cors: Array<Record<string, unknown>> = [];
	const app = {
		getHttpAdapter: () => ({
			getInstance: () => ({
				addHook: (name: string, hook: (...args: unknown[]) => void) => hooks.push([name, hook]),
			}),
		}),
		register: async (plugin: unknown, options: Record<string, (...args: never[]) => unknown>) => {
			registered.push([plugin, options]);
		},
		enableCors: (options: Record<string, unknown>) => void cors.push(options),
		useLogger: () => {},
		useGlobalFilters: () => {},
		enableShutdownHooks: () => {},
		// The drain state the readiness hook reads (infra/cluster/draining.ts).
		get: () => ({ isDraining: () => false }),
	};
	return { app, registered, hooks, cors, connect: { fn: async () => {} }, disconnect: { fn: async () => {} } };
});

vi.mock('@nestjs/core', async (original) => ({
	...(await original<typeof import('@nestjs/core')>()),
	NestFactory: { create: async () => app },
}));
vi.mock('@nestjs/swagger', async (original) => {
	const real = await original<typeof import('@nestjs/swagger')>();
	return { ...real, SwaggerModule: { ...real.SwaggerModule, createDocument: () => ({}), setup: () => {} } };
});
vi.mock('@saha-textile/adapters-db-mongo', async (original) => ({
	...(await original<typeof import('@saha-textile/adapters-db-mongo')>()),
	connectMongo: () => connect.fn(),
	disconnectMongo: () => disconnect.fn(),
}));

const config = loadConfig({
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
	CSRF_SECRET: 'c'.repeat(32),
});

const factoryFor = (token: unknown) => {
	const providers = Reflect.getMetadata('providers', PersistenceModule) as Array<{
		provide: unknown;
		useFactory: (...args: never[]) => unknown;
	}>;
	const provider = providers.find((entry) => entry.provide === token);
	return provider?.useFactory as (...args: unknown[]) => unknown;
};

describe('module composition', () => {
	it('builds the root module for a config', () => {
		const root = AppModule.forRoot(config);
		expect(root.module).toBe(AppModule);
		expect(root.imports?.length).toBeGreaterThan(5);
		expect(ConfigModule.forRoot(config).module).toBe(ConfigModule);
	});
});

describe('persistence providers', () => {
	it('loads search hits from Mongo, skipping what is gone', async () => {
		const products = { findById: vi.fn(async (id: string) => (id === 'p1' ? { id } : null)) };
		const search = factoryFor(SEARCH_PORT)(products, config) as MeilisearchSearch;
		expect(search).toBeInstanceOf(MeilisearchSearch);
		const load = (search as unknown as { loadProducts: (ids: string[]) => Promise<unknown[]> }).loadProducts;
		expect(await load(['p1', 'gone'])).toEqual([{ id: 'p1' }]);
	});

	it('uses real storage only with full credentials', () => {
		const storage = factoryFor(STORAGE_PORT);
		const spaces = {
			key: 'k',
			secret: 's',
			bucket: 'b',
			region: 'r',
			endpoint: 'https://e.test',
			cdnUrl: undefined,
		};
		expect(storage({ spaces: { ...spaces, key: '' } })).toBeInstanceOf(UnconfiguredStorageAdapter);
		expect(storage({ spaces: { ...spaces, secret: '' } })).toBeInstanceOf(UnconfiguredStorageAdapter);
		expect(storage({ spaces: { ...spaces, bucket: '' } })).toBeInstanceOf(UnconfiguredStorageAdapter);
		expect(storage({ spaces })).not.toBeInstanceOf(UnconfiguredStorageAdapter);
	});

	it('builds the rest from config', () => {
		expect(factoryFor(NOTIFICATION_PORT)(config, {}, {}, {}, {})).toBeDefined();
		expect(factoryFor(MEDIA_JOB_QUEUE)(config)).toBeDefined();
		const purge = factoryFor(CDN_PURGE);
		expect(purge({ media: {} })).toBeDefined();
		expect(purge({ media: { cloudflareZoneId: 'z' } })).toBeDefined();
		expect(purge({ media: { cloudflareZoneId: 'z', cloudflarePurgeToken: 't' } })).toBeDefined();
		const youtube = factoryFor(YOUTUBE_PORT);
		expect(youtube({ media: {} })).toBeDefined();
		expect(youtube({ media: { youtubeApiKey: 'y' } })).toBeDefined();
		expect(factoryFor(INR_PAYMENT_GATEWAY)(config)).toBeInstanceOf(UnavailablePaymentGateway);
	});

	it('connects on boot, survives a failure, and skips for a docs build', async () => {
		const module = new PersistenceModule();
		const before = process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD;
		delete process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD;
		connect.fn = vi.fn(async () => {});
		disconnect.fn = vi.fn(async () => {});
		await module.onApplicationBootstrap();
		expect(connect.fn).toHaveBeenCalledTimes(1);
		connect.fn = vi.fn(async () => {
			throw new Error('no mongo');
		});
		await expect(module.onApplicationBootstrap()).resolves.toBeUndefined();
		await module.onApplicationShutdown();
		expect(disconnect.fn).toHaveBeenCalledTimes(1);
		process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD = '1';
		await module.onApplicationBootstrap();
		await module.onApplicationShutdown();
		expect(disconnect.fn).toHaveBeenCalledTimes(1);
		if (before === undefined) delete process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD;
		else process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD = before;
	});
});

// The first start builds the whole application; it is slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

describe('createApp', () => {
	beforeEach(() => {
		registered.length = 0;
		hooks.length = 0;
	});

	it('wires the limiter so public reads pass and a limit answers 429', async () => {
		await createApp(config);
		const limiter = registered.find(([, options]) => options?.['allowList'])?.[1] as Record<
			string,
			(input?: unknown) => unknown
		>;
		expect(limiter['allowList']?.({ method: 'GET', url: '/catalog/home' })).toBe(true);
		expect(limiter['allowList']?.({ method: 'POST', url: '/auth/storefront/login/password' })).toBe(false);
		expect(limiter['keyGenerator']?.({ headers: {}, ip: '1.2.3.4' })).toBe('1.2.3.4');
		expect(limiter['errorResponseBuilder']?.()).toBeInstanceOf(HttpException);
		// One count in Redis for every API copy (N-06), skipped while Redis is away; nothing connects until the server is ready.
		const store = limiter['redis'] as unknown as { status: string; disconnect(): void };
		expect(limiter['skipOnError']).toBe(true);
		expect(store.status).toBe('wait');
		store.disconnect();
	});

	it('lets the browser of another origin read the request id and what the request limit says', async () => {
		await createApp(config);
		expect(cors.at(-1)).toMatchObject({
			credentials: true,
			exposedHeaders: ['x-request-id', ...Object.values(REQUEST_LIMIT_HEADERS)],
		});
	});

	it('echoes the request id on every reply, and keeps every reply out of search engines', async () => {
		await createApp(config);
		const reply = { header: vi.fn() };
		const done = vi.fn();
		for (const [name, hook] of hooks) if (name === 'onSend') hook({ id: 'r1' }, reply, 'body', done);
		expect(reply.header).toHaveBeenCalledWith(expect.any(String), 'r1');
		expect(reply.header).toHaveBeenCalledWith('X-Robots-Tag', 'noindex, nofollow');
		expect(done).toHaveBeenCalledTimes(1);
	});

	it('reads a large request only from somebody signed in to the admin', async () => {
		hooks.length = 0;
		await createApp(config);
		const sessions = {
			resolveLiveSessionFromRequest: vi.fn(async ({ cookieAudience, cookies }: Record<string, unknown>) =>
				cookieAudience === 'admin' && cookies ? { id: 'ses_1' } : null,
			),
		};
		const get = vi.spyOn(app, 'get').mockReturnValue(sessions as never);
		const route = { config: { bodyLimit: 5_000 }, handler: vi.fn() } as unknown as {
			bodyLimit?: number;
			preParsing(request: unknown, reply: unknown): Promise<void>;
		};
		for (const [name, hook] of hooks) if (name === 'onRoute') hook(route);
		expect(route.bodyLimit).toBe(5_000);
		const asked = (cookies?: object) =>
			route.preParsing(
				{ headers: { 'content-length': '2000' }, server: { initialConfig: { bodyLimit: 1_000 } }, cookies },
				{ raw: { once: vi.fn() } },
			);
		await expect(asked()).rejects.toBeInstanceOf(SessionRefusal);
		await expect(asked({ st_admin_access: 'a' })).resolves.toBeUndefined();
		expect(get).toHaveBeenCalledWith(SessionService);
		get.mockRestore();
	});
});

describe('buildAdapter', () => {
	it('builds with and without TLS, and logs quietly in tests', () => {
		expect(buildAdapter(config)).toBeDefined();
		expect(() => buildAdapter({ ...config, tls: { certFile: '/nope', keyFile: '/nope' } } as never)).toThrow();
		expect(buildAdapter({ ...config, nodeEnv: 'test' } as never)).toBeDefined();
		expect(buildAdapter({ ...config, tls: { certFile: 'only-cert' } } as never)).toBeDefined();
	});
});

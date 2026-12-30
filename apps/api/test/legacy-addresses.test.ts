import 'reflect-metadata';

import { MongoSeoRedirectRepository } from '@saha-textile/adapters-db-mongo';
import { lastValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { catalogEtag, CatalogEtagInterceptor, etagMatches } from '../src/catalog/catalog-etag.interceptor';
import { LEGACY_LISTS_MAX_AGE_MS, LegacyAddressesService } from '../src/catalog/legacy-addresses.service';
import { LEGACY_REDIRECTS_TOPIC, signalledRedirects } from '../src/catalog/legacy-redirects-signal';
import { PersistenceModule } from '../src/infra/persistence.module';
import { SEO_REDIRECT_REPOSITORY } from '../src/infra/tokens';

afterEach(() => vi.useRealTimers());

const lists = () => {
	const catalog = {
		listRedirects: vi.fn(async () => [
			{ sourcePath: '/saved', statusCode: 301 as const, targetPath: '/x', entityId: 'p1', entityType: 'product' },
		]),
	};
	const publicCatalog = {
		retiredCollectionRows: vi.fn(async () => [
			{ sourcePath: '/saved', statusCode: 410 as const },
			{ sourcePath: '/auto', statusCode: 410 as const },
		]),
		livePaths: vi.fn(async () => ({ products: ['silk'], collections: ['sarees'] })),
	};
	return { catalog, publicCatalog };
};

describe('the old-address lists the shop reads (A-06)', () => {
	it('merges saved rows before retired categories’ rows, the saved one winning, and shows only public fields', async () => {
		const { catalog, publicCatalog } = lists();
		const service = new LegacyAddressesService(catalog as never, publicCatalog as never);
		expect(await service.redirects()).toEqual([
			{ sourcePath: '/saved', statusCode: 301, targetPath: '/x' },
			{ sourcePath: '/auto', statusCode: 410 },
		]);
		expect(await service.livePaths()).toEqual({ products: ['silk'], collections: ['sarees'] });
	});

	it('builds each list once per copy within its maximum age, however many shop copies ask', async () => {
		vi.useFakeTimers();
		const { catalog, publicCatalog } = lists();
		const service = new LegacyAddressesService(catalog as never, publicCatalog as never);
		const first = await service.livePaths();
		await service.livePaths();
		await service.redirects();
		await service.redirects();
		expect(publicCatalog.livePaths).toHaveBeenCalledOnce();
		expect(catalog.listRedirects).toHaveBeenCalledOnce();
		// The same object until it is rebuilt, so its tag is worked out once.
		expect(await service.livePaths()).toBe(first);
		vi.advanceTimersByTime(LEGACY_LISTS_MAX_AGE_MS);
		await service.livePaths();
		expect(publicCatalog.livePaths).toHaveBeenCalledTimes(2);
	});

	it('keeps both lists in change-signalled caches, the redirect list on its own topic', () => {
		const { catalog, publicCatalog } = lists();
		const signals = { cache: vi.fn(() => ({ get: vi.fn(), invalidate: vi.fn() })) };
		new LegacyAddressesService(catalog as never, publicCatalog as never, signals as never);
		expect(signals.cache).toHaveBeenCalledWith([LEGACY_REDIRECTS_TOPIC], expect.any(Function), {
			maxAgeMs: LEGACY_LISTS_MAX_AGE_MS,
		});
		expect(signals.cache).toHaveBeenCalledWith([], expect.any(Function), { maxAgeMs: LEGACY_LISTS_MAX_AGE_MS });
	});
});

describe('the redirect store that signals its writes', () => {
	const inner = () => ({
		list: vi.fn(async () => []),
		findBySource: vi.fn(async () => null),
		save: vi.fn(async (row: unknown) => row),
		remove: vi.fn(async () => undefined),
	});

	it('raises the redirect list’s topic after each save and removal, inside or outside a transaction', async () => {
		const store = inner();
		const signals = { bump: vi.fn(async () => undefined) };
		const signalled = signalledRedirects(store as never, signals);
		const row = { id: 'r1', sourcePath: '/a', statusCode: 410 as const };
		const context = { session: 's' } as never;
		expect(await signalled.save(row as never, context)).toBe(row);
		expect(store.save).toHaveBeenCalledWith(row, context);
		await signalled.remove('/a', context);
		expect(store.remove).toHaveBeenCalledWith('/a', context);
		expect(signals.bump.mock.calls).toEqual([[LEGACY_REDIRECTS_TOPIC], [LEGACY_REDIRECTS_TOPIC]]);
		// Reads pass straight through, in the step that asks, and signal nothing.
		await signalled.list(context);
		await signalled.findBySource('/a', context);
		expect([store.list.mock.calls, store.findBySource.mock.calls]).toEqual([[[context]], [['/a', context]]]);
		expect(signals.bump).toHaveBeenCalledTimes(2);
	});

	it('signals nothing when a write fails', async () => {
		const store = inner();
		store.save.mockRejectedValueOnce(new Error('down'));
		const signals = { bump: vi.fn(async () => undefined) };
		await expect(signalledRedirects(store as never, signals).save({} as never)).rejects.toThrow('down');
		expect(signals.bump).not.toHaveBeenCalled();
	});

	it('is the plain store where there are no change signals (the worker, scripts)', () => {
		const store = inner();
		expect(signalledRedirects(store as never, null)).toBe(store);
	});

	it('is what the persistence module binds for every redirect writer', () => {
		const providers = Reflect.getMetadata('providers', PersistenceModule) as Array<{
			provide: unknown;
			useFactory?: (...args: unknown[]) => unknown;
		}>;
		const factory = providers.find((row) => row.provide === SEO_REDIRECT_REPOSITORY)?.useFactory;
		expect(factory?.(undefined)).toBeInstanceOf(MongoSeoRedirectRepository);
		const signalled = factory?.({ bump: vi.fn() }) as object;
		expect(signalled).not.toBeInstanceOf(MongoSeoRedirectRepository);
		expect(Object.keys(signalled)).toEqual(['list', 'findBySource', 'save', 'remove']);
	});
});

describe('catalogue tags', () => {
	const tag = catalogEtag({ a: 1 });

	it('match a listed, weakened or wildcard tag, and nothing else', () => {
		expect(etagMatches(tag, tag)).toBe(true);
		expect(etagMatches(`W/${tag}`, tag)).toBe(true);
		expect(etagMatches(`"other", W/${tag}`, tag)).toBe(true);
		expect(etagMatches('*', tag)).toBe(true);
		expect(etagMatches('"other"', tag)).toBe(false);
		expect(etagMatches(undefined, tag)).toBe(false);
		expect(etagMatches('', tag)).toBe(false);
	});

	const run = (body: unknown, ifNoneMatch?: string) => {
		const reply = { header: vi.fn(), status: vi.fn() };
		const context = {
			switchToHttp: () => ({
				getResponse: () => reply,
				getRequest: () => ({ headers: { 'if-none-match': ifNoneMatch } }),
			}),
		};
		const result = lastValueFrom(
			new CatalogEtagInterceptor().intercept(context as never, { handle: () => of(body) } as never),
		);
		return { reply, result };
	};

	it('answer 304 to the tag a compressing proxy weakened', async () => {
		const { reply, result } = run({ a: 1 }, `W/${tag}`);
		await result;
		expect(reply.status).toHaveBeenCalledWith(304);
	});

	it('tag the same kept list the same way every time, and a body that is not an object as well', async () => {
		const kept = { products: ['silk'] };
		const first = run(kept);
		await first.result;
		const second = run(kept);
		await second.result;
		expect(second.reply.header).toHaveBeenCalledWith('etag', first.reply.header.mock.calls[0]?.[1]);
		const plain = run('text');
		await plain.result;
		expect(plain.reply.header).toHaveBeenCalledWith('etag', catalogEtag('text'));
		const nothing = run(null);
		await nothing.result;
		expect(nothing.reply.header).toHaveBeenCalledWith('etag', catalogEtag(null));
	});
});

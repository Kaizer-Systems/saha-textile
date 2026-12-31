import { Product, ProductVariant } from '@saha-textile/contracts';
import { SearchUnavailableError, type ListingFilters, type ListingQuery } from '@saha-textile/core-domain';
import { firstValueFrom, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogLocaleInterceptor, catalogLocale, localized, withCatalogLocale } from '../src/catalog/catalog-locale';
import { ResilientListing } from '../src/catalog/resilient-listing';
import { idOrder, listingDocument } from '../src/search/listing-document';
import { MeilisearchListing } from '../src/search/meilisearch-listing';
import { MeilisearchSearch, noProductsLoaded } from '../src/search/meilisearch-search';

const filters = (over: Partial<ListingFilters> = {}): ListingFilters => ({
	priceRanges: [],
	minRating: null,
	categoryIds: [],
	attributes: new Map(),
	...over,
});
const query = (over: Partial<ListingQuery> = {}): ListingQuery => ({
	filters: filters(),
	page: 1,
	pageSize: 24,
	locale: 'en',
	...over,
});

describe('catalog locale', () => {
	const run = (asked: unknown) => {
		const interceptor = new CatalogLocaleInterceptor();
		const context = { switchToHttp: () => ({ getRequest: () => ({ query: { locale: asked } }) }) };
		return firstValueFrom(interceptor.intercept(context as never, { handle: () => of(catalogLocale()) }));
	};

	it('reads ?locale= and refuses anything that is not a language', async () => {
		await expect(run('bn')).resolves.toBe('bn');
		await expect(run('../etc')).resolves.toBe('en');
		await expect(run(undefined)).resolves.toBe('en');
		const noQuery = { switchToHttp: () => ({ getRequest: () => ({}) }) };
		await expect(
			firstValueFrom(
				new CatalogLocaleInterceptor().intercept(noQuery as never, { handle: () => of(catalogLocale()) }),
			),
		).resolves.toBe('en');
	});

	it('falls back to English, then to nothing', () => {
		expect(withCatalogLocale('bn', () => localized({ en: 'Red', bn: 'লাল' }))).toBe('লাল');
		expect(withCatalogLocale('bn', () => localized({ en: 'Red' }))).toBe('Red');
		expect(withCatalogLocale('bn', () => localized({ en: 'Red', bn: '' }))).toBe('Red');
		expect(localized({})).toBe('');
	});
});

describe('ResilientListing', () => {
	const answer = (total: number) => ({ productIds: [], total, facets: [] });
	const build = (primary: () => Promise<ReturnType<typeof answer>>) => {
		const fallback = { page: vi.fn(async () => answer(9)) };
		return { listing: new ResilientListing({ page: primary }, fallback), fallback };
	};

	it('uses search when it answers', async () => {
		const { listing, fallback } = build(async () => answer(3));
		expect((await listing.page(query())).total).toBe(3);
		expect(fallback.page).not.toHaveBeenCalled();
	});

	it('keeps an honest empty result for ticked filters', async () => {
		const { listing, fallback } = build(async () => answer(0));
		const ticked = [
			filters({ priceRanges: [{ min: 1, max: 2 }] }),
			filters({ minRating: 4 }),
			filters({ categoryIds: ['c'] }),
			filters({ attributes: new Map([['color', new Set(['red'])]]) }),
		];
		for (const value of ticked) expect((await listing.page(query({ filters: value }))).total).toBe(0);
		expect(fallback.page).not.toHaveBeenCalled();
	});

	it('asks Mongo when an unfiltered listing is empty, since the index may not be filled', async () => {
		const { listing } = build(async () => answer(0));
		expect((await listing.page(query())).total).toBe(9);
	});

	it('falls back when search is down, and lets real faults through', async () => {
		const down = build(async () => {
			throw new SearchUnavailableError('down');
		});
		expect((await down.listing.page(query())).total).toBe(9);
		const fault = build(async () => {
			throw new Error('bug');
		});
		await expect(fault.listing.page(query())).rejects.toThrow('bug');
	});
});

const product = (over: Record<string, unknown> = {}) =>
	Product.parse({
		id: 'prd_12',
		type: 'simple',
		sku: 'S',
		title: { en: 'Silk Saree', bn: 'সিল্কের শাড়ি' },
		slug: 'silk-saree',
		categoryIds: ['cat_1'],
		basePriceINR: 1000,
		optionGroups: [
			{
				attributeCode: 'fabric',
				label: { en: 'Fabric', bn: 'কাপড়' },
				semanticRole: 'filter_only',
				displayStyle: 'rectangle',
				requiredSelection: false,
				terms: [{ code: 'silk', label: { en: 'Silk', bn: 'সিল্ক' } }],
			},
			{
				attributeCode: 'color',
				label: { en: 'Color' },
				semanticRole: 'variation_axis',
				displayStyle: 'rectangle',
				requiredSelection: true,
				terms: [{ code: 'red', label: { en: 'Red' } }],
			},
			{
				attributeCode: 'blouse',
				label: { en: 'Blouse' },
				semanticRole: 'named_add_on',
				displayStyle: 'rectangle',
				requiredSelection: false,
				defaultTermCode: 'none',
				terms: [{ code: 'none', label: { en: 'None' }, isBase: true }],
			},
		],
		...over,
	});

describe('listingDocument', () => {
	it('carries what filters and sorting need, in every language', () => {
		const doc = listingDocument({ product: product(), variants: [] }, ['en', 'bn']);
		expect(doc).toMatchObject({
			id: 'prd_12',
			idOrder: 'prd_000000000012',
			createdOrder: '',
			terms: ['fabric:silk', 'color:red'],
			filterCodes: ['fabric'],
			titleOrder: { en: 'silk saree', bn: 'সিল্কের শাড়ি' },
		});
		expect(doc.facts).toContain('সিল্ক');
		const named = listingDocument({ product: product(), variants: [], categoryNames: ['Budget Range'] }, ['en']);
		expect(named.facts).toContain('Budget Range');
		expect(JSON.parse(doc.facetValues[0] as string)).toMatchObject({
			code: 'fabric',
			term: 'silk',
			group: { bn: 'কাপড়' },
			label: { bn: 'সিল্ক' },
		});
	});

	it('sorts an untranslated title by its English', () => {
		const doc = listingDocument(
			{ product: product({ title: { en: 'Plain' }, createdAt: '2026-01-01T00:00:00.000Z' }), variants: [] },
			['en', 'bn'],
		);
		expect(doc.titleOrder).toEqual({ en: 'plain', bn: 'plain' });
		expect(doc.createdOrder).toBe('2026-01-01T00:00:00.000Z');
		expect(idOrder('abc')).toBe('abc');
	});
});

const facet = (code: string, term: string, label: Record<string, string>, group: Record<string, string>) =>
	JSON.stringify({ code, term, label, group });
const silk = facet('fabric', 'silk', { en: 'Silk', bn: 'সিল্ক' }, { en: 'Fabric', bn: 'কাপড়' });
const cotton = facet('fabric', 'cotton', { en: 'Cotton' }, { en: 'Fabric' });
const red = facet('color', 'red', { en: 'Red' }, { en: 'Color' });
const addon = facet('hidden', 'x', { en: 'X' }, { en: 'Hidden' });

describe('MeilisearchListing', () => {
	const build = (results: unknown[]) => {
		const multiSearch = vi.fn(async () => results);
		return { listing: new MeilisearchListing({ index: 'products', multiSearch } as never), multiSearch };
	};
	const sent = (multiSearch: { mock: { calls: unknown[][] } }) =>
		multiSearch.mock.calls[0]?.[0] as Array<{ filter: string[]; sort?: string[]; page?: number }>;
	const main = { hits: [{ id: 'a' }, {}], totalHits: 7, facetDistribution: { facetValues: { [silk]: 2, [red]: 1 } } };
	const everything = {
		facetDistribution: {
			facetValues: { [silk]: 5, [cotton]: 3, [red]: 4, [addon]: 1 },
			filterCodes: { fabric: 8, color: 2 },
		},
	};

	it('reads one page, keeps every value, and counts by the filters', async () => {
		const { listing, multiSearch } = build([main, everything]);
		const page = await listing.page(query({ categoryId: 'cat_1' }));
		expect(page.productIds).toEqual(['a']);
		expect(page.total).toBe(7);
		expect(page.facets).toEqual([
			{ code: 'color', label: 'Color', terms: [{ code: 'red', label: 'Red', count: 1 }] },
			{
				code: 'fabric',
				label: 'Fabric',
				terms: [
					{ code: 'cotton', label: 'Cotton', count: 0 },
					{ code: 'silk', label: 'Silk', count: 2 },
				],
			},
		]);
		expect(sent(multiSearch)[0]?.filter).toEqual(['categoryIds = "cat_1"']);
		expect(sent(multiSearch)[0]?.sort).toEqual(['createdOrder:desc', 'idOrder:asc']);
	});

	it('shows labels in the asked language, falling back to English, then nothing', async () => {
		const blank = facet('fabric', 'wool', {}, {});
		const { listing } = build([
			main,
			{ facetDistribution: { facetValues: { [silk]: 1, [cotton]: 1, [blank]: 1 }, filterCodes: { fabric: 1 } } },
		]);
		const [fabric] = (await listing.page(query({ locale: 'bn' }))).facets;
		expect(fabric?.label).toBe('কাপড়');
		expect(fabric?.terms.map((term) => term.label)).toEqual(['', 'Cotton', 'সিল্ক']);
	});

	it('builds every filter and gives a ticked facet its own count', async () => {
		const own = { facetDistribution: { facetValues: { [cotton]: 4, [silk]: 2 } } };
		const { listing, multiSearch } = build([main, everything, own]);
		const page = await listing.page(
			query({
				filters: filters({
					priceRanges: [
						{ min: 0, max: 1000 },
						{ min: 20000, max: null },
					],
					minRating: 4,
					categoryIds: ['c1', 'c2'],
					attributes: new Map([['fabric', new Set(['silk', 'cotton'])]]),
				}),
				sort: 'low-high',
				locale: 'en',
			}),
		);
		const [first, , perFacet] = sent(multiSearch);
		expect(first?.filter).toEqual([
			'((maxINR >= 0 AND minINR <= 1000) OR maxINR >= 20000)',
			'rating >= 4',
			'categoryIds IN ["c1", "c2"]',
			'terms IN ["fabric:silk", "fabric:cotton"]',
		]);
		expect(perFacet?.filter).toHaveLength(3);
		expect(first?.sort).toEqual(['minINR:asc', 'idOrder:asc']);
		expect(page.facets.find((row) => row.code === 'fabric')?.terms).toEqual([
			{ code: 'cotton', label: 'Cotton', count: 4 },
			{ code: 'silk', label: 'Silk', count: 2 },
		]);
	});

	it.each([
		['asc', ['idOrder:asc']],
		['desc', ['idOrder:desc']],
		['high-low', ['minINR:desc', 'idOrder:asc']],
		['a-z', ['titleOrder.bn:asc', 'idOrder:asc']],
		['z-a', ['titleOrder.bn:desc', 'idOrder:desc']],
		['discount-high-low', ['percentOff:desc', 'idOrder:asc']],
	] as const)('sorts by %s', async (sort, expected) => {
		const { listing, multiSearch } = build([{}, {}]);
		const page = await listing.page(query({ sort, locale: 'bn' }));
		expect(sent(multiSearch)[0]?.sort).toEqual(expected);
		expect(page).toEqual({ productIds: [], total: 0, facets: [] });
	});

	it('reads answers with no distribution at all', async () => {
		const { listing } = build([{ hits: [{ id: 'a' }] }, { facetDistribution: { filterCodes: { fabric: 1 } } }]);
		expect((await listing.page(query())).facets).toEqual([]);
		const noCounts = build([{}, everything]).listing;
		const page = await noCounts.page(query());
		expect(page.facets[0]?.terms[0]?.count).toBe(0);
	});

	it('merges one term stored under two label spellings', async () => {
		const other = facet('fabric', 'silk', { en: 'Pure Silk' }, { en: 'Fabric' });
		const { listing } = build([
			{ facetDistribution: { facetValues: { [silk]: 2, [other]: 1 } } },
			{ facetDistribution: { facetValues: { [silk]: 2, [other]: 1 }, filterCodes: { fabric: 3 } } },
		]);
		const [fabric] = (await listing.page(query())).facets;
		expect(fabric?.terms).toEqual([{ code: 'silk', label: 'Silk', count: 3 }]);
	});
});

describe('MeilisearchSearch as the listing client', () => {
	const fetcher = vi.fn();
	const reply = (status: number, body?: unknown) =>
		({ ok: status < 400, status, json: async () => body }) as unknown as Response;
	const search = () => new MeilisearchSearch('http://meili.test', 'k', async () => [], 'products', ['en', 'bn']);
	const entry = { product: product(), variants: [] as ProductVariant[] };

	beforeEach(() => {
		fetcher.mockReset();
		vi.stubGlobal('fetch', fetcher);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('runs a multi-search, and takes an empty answer', async () => {
		fetcher.mockResolvedValueOnce(reply(200, { results: [{ a: 1 }] }));
		await expect(search().multiSearch([{ q: '' }])).resolves.toEqual([{ a: 1 }]);
		fetcher.mockResolvedValueOnce(reply(200, {}));
		await expect(search().multiSearch([])).resolves.toEqual([]);
	});

	/** Answers like Meilisearch: every write is a task that has already succeeded, and an index says what it holds. */
	const engine = (overrides: (url: string, method: string) => Response | undefined = () => undefined) => {
		let uid = 0;
		let built = 0;
		fetcher.mockImplementation(async (url: string, init: RequestInit) => {
			const method = init.method ?? 'GET';
			const special = overrides(url, method);
			if (special) return special;
			if (url.includes('/tasks/')) return reply(200, { status: 'succeeded' });
			if (method === 'GET') return reply(200, { results: [], total: built });
			if (url.endsWith('/indexes/products_v1_next/documents'))
				built = method === 'POST' ? built + (JSON.parse(init.body as string) as unknown[]).length : 0;
			uid += 1;
			return reply(202, { taskUid: uid });
		});
	};
	/** Requests of one method, as "<path>", in the order sent. */
	const sent = (method: string) =>
		fetcher.mock.calls
			.filter((call) => call[1].method === method)
			.map((call) => String(call[0]).replace('http://meili.test', ''));

	it('builds from pages read one at a time, and only then puts the new index in the place of the old one', async () => {
		engine();
		const seen: string[] = [];
		async function* pages() {
			seen.push(`first page after ${sent('POST').length} writes`);
			yield [entry, entry];
			seen.push(`second page after ${sent('POST').length} writes`);
			yield [];
			seen.push(`third page after ${sent('POST').length} writes`);
			yield [entry];
		}
		await expect(search().rebuildCopies(pages())).resolves.toEqual(['http://meili.test']);
		// Each page is sent before the next one is read, so only one is ever held.
		expect(seen).toEqual(['first page after 0 writes', 'second page after 1 writes', 'third page after 1 writes']);
		expect(sent('POST')).toEqual([
			'/indexes/products_v1_next/documents',
			'/indexes/products_v1_next/documents',
			'/swap-indexes',
			'/indexes/products_builds/documents?primaryKey=id',
		]);
		// The settings, with the search words of now, once more on the index that has just taken over.
		expect(sent('PATCH')).toEqual([
			'/indexes/products_v1/settings',
			'/indexes/products_v1_next/settings',
			'/indexes/products_v1/settings',
		]);
	});

	it('says the build began before its first page was read, so what is saved from then on is replayed', async () => {
		engine();
		let read = 0;
		async function* pages() {
			await new Promise((done) => setTimeout(done, 15));
			read = Date.now();
			yield [entry];
		}
		await search().rebuildCopies(pages());
		const record = fetcher.mock.calls.find((call) => String(call[0]).includes('/products_builds/documents?'));
		const [{ startedAt }] = JSON.parse(record?.[1].body as string) as [{ startedAt: string }];
		expect(Date.parse(startedAt)).toBeLessThan(read);
	});

	it('leaves the index in use alone when the pages break off or a page was not taken', async () => {
		engine();
		async function* broken() {
			yield [entry];
			throw new Error('MongoDB is away');
		}
		await expect(search().rebuildCopies(broken())).rejects.toThrow('MongoDB is away');
		expect(sent('POST')).toEqual(['/indexes/products_v1_next/documents']);
		fetcher.mockReset();
		engine((url, method) =>
			method === 'GET' && url.includes('_next/documents?fields=id') ? reply(200, { total: 1 }) : undefined,
		);
		await expect(search().replaceIndex([entry, entry])).rejects.toThrow(
			'The new search index holds 1 of 2 products; the one in use stays',
		);
		expect(sent('POST')).toEqual(['/indexes/products_v1_next/documents']);
	});

	it("replaces this version's index in batches, then records the build", async () => {
		engine();
		await search().replaceIndex(Array.from({ length: 501 }, () => entry));
		const posts = fetcher.mock.calls.filter((call) => call[1].method === 'POST');
		expect(posts.map((call) => call[0])).toEqual([
			'http://meili.test/indexes/products_v1_next/documents',
			'http://meili.test/indexes/products_v1_next/documents',
			'http://meili.test/swap-indexes',
			'http://meili.test/indexes/products_builds/documents?primaryKey=id',
		]);
		expect(JSON.parse(posts[2]?.[1].body as string)).toEqual([{ indexes: ['products_v1', 'products_v1_next'] }]);
		expect(JSON.parse(posts[3]?.[1].body as string)).toMatchObject([
			{ id: 'v1', status: 'complete', documents: 501 },
		]);
		const touchedLive = fetcher.mock.calls.filter((call) =>
			String(call[0]).includes('/indexes/products_v1/documents'),
		);
		expect(touchedLive).toEqual([]);
	});

	it('keeps the previous version and removes older ones and half-built copies', async () => {
		engine((url, method) =>
			url.endsWith('/indexes?limit=1000') && method === 'GET'
				? reply(200, {
						results: [
							{ uid: 'products_v1' },
							{ uid: 'products_v0' },
							{ uid: 'products_v-1' },
							{ uid: 'products_v0_next' },
							{ uid: 'products_builds' },
							{ uid: 'other_v0' },
							{},
						],
					})
				: undefined,
		);
		await search().replaceIndex([]);
		const deleted = fetcher.mock.calls.filter((call) => call[1].method === 'DELETE').map((call) => call[0]);
		expect(deleted).toContain('http://meili.test/indexes/products_v0_next');
		expect(deleted).not.toContain('http://meili.test/indexes/products_v0');
		expect(deleted).not.toContain('http://meili.test/indexes/other_v0');
	});

	it('knows whether this version is built', async () => {
		engine((url) => (url.endsWith('/documents/v1') ? reply(200, { status: 'complete' }) : undefined));
		await expect(search().buildState()).resolves.toBe('ready');
		engine((url) => (url.endsWith('/documents/v1') ? reply(200, { status: 'started' }) : undefined));
		await expect(search().buildState()).resolves.toBe('missing');
		engine((url) => (url.endsWith('/indexes/products_v1') ? reply(404) : undefined));
		await expect(search().buildState()).resolves.toBe('missing');
		engine(() => reply(503));
		await expect(search().buildState()).rejects.toBeInstanceOf(SearchUnavailableError);
	});

	it('loads no products for a writer-only client', async () => {
		await expect(noProductsLoaded()).resolves.toEqual([]);
	});

	it('reads and updates its build record', async () => {
		engine((url) =>
			url.endsWith('/documents/v1')
				? reply(200, { startedAt: '2026-11-10T00:00:00Z', caughtUpAt: null })
				: undefined,
		);
		await expect(search().buildRecord()).resolves.toEqual({ startedAt: '2026-11-10T00:00:00Z', caughtUpAt: null });
		engine((url) => (url.endsWith('/documents/v1') ? reply(200, { status: 'complete' }) : undefined));
		await expect(search().buildRecord()).resolves.toBeNull();
		engine((url) => (url.endsWith('/documents/v1') ? reply(404) : undefined));
		await expect(search().buildRecord()).resolves.toBeNull();
		engine(() => reply(503));
		await expect(search().buildRecord()).rejects.toBeInstanceOf(SearchUnavailableError);
		engine();
		await search().recordCatchUp(new Date('2026-11-10T01:00:00Z'));
		const put = fetcher.mock.calls.find((call) => call[1].method === 'PUT');
		expect(put?.[0]).toBe('http://meili.test/indexes/products_builds/documents?primaryKey=id');
		expect(JSON.parse(put?.[1].body as string)).toEqual([{ id: 'v1', caughtUpAt: '2026-11-10T01:00:00.000Z' }]);
	});

	/** An index that holds these documents and gives them as Meilisearch does: by offset, as they stand then. */
	const holding = (held: string[]) =>
		engine((url) => {
			const asked = new URL(url);
			if (!asked.pathname.endsWith('/documents')) return undefined;
			const [offset, limit] = ['offset', 'limit'].map((name) => Number(asked.searchParams.get(name) ?? 0));
			const rows = held.slice(offset, (offset as number) + (limit as number)).map((id) => ({ id }));
			return reply(200, { results: rows, total: held.length });
		});

	it('lists every document id a page at a time, and misses none while those already given leave the index', async () => {
		const all = Array.from({ length: 2_300 }, (_, at) => `p${at}`);
		const held = [...all];
		holding(held);
		const pages: string[][] = [];
		for await (const page of search().indexedIds()) {
			pages.push(page);
			// The check has half of each page removed while the next one is asked for.
			for (const id of page.filter((_, at) => at % 2)) held.splice(held.indexOf(id), 1);
		}
		expect(pages.map((page) => page.length)).toEqual([1_000, 1_000, 300]);
		expect(pages.flat().sort()).toEqual([...all].sort());
		holding([]);
		await expect(search().indexedIds().next()).resolves.toMatchObject({ done: true });
	});

	it('says which of some products the index holds', async () => {
		engine((url) => (url.endsWith('/documents/fetch') ? reply(200, { results: [{ id: 'b' }] }) : undefined));
		await expect(search().indexedAmong(['a', 'b'])).resolves.toEqual(['b']);
		const asked = fetcher.mock.calls.at(-1);
		expect(asked?.[0]).toBe('http://meili.test/indexes/products_v1/documents/fetch');
		// Without a limit Meilisearch gives twenty.
		expect(JSON.parse(asked?.[1].body as string)).toEqual({ ids: ['a', 'b'], fields: ['id'], limit: 2 });
	});

	it('applies changes: writes live products, removes the rest, and waits', async () => {
		engine();
		await search().applyChanges(
			Array.from({ length: 501 }, () => entry),
			['gone'],
		);
		const posts = fetcher.mock.calls.filter((call) => call[1].method === 'POST').map((call) => call[0]);
		expect(posts).toEqual([
			'http://meili.test/indexes/products_v1/documents',
			'http://meili.test/indexes/products_v1/documents',
			'http://meili.test/indexes/products_v1/documents/delete-batch',
		]);
		fetcher.mockClear();
		engine();
		await search().applyChanges([], []);
		const writes = fetcher.mock.calls.filter((call) => String(call[0]).includes('/documents'));
		expect(writes).toEqual([]);
	});

	it('applies settings alone for a release that keeps the version', async () => {
		engine();
		await search().applyCurrentSettings();
		expect(fetcher.mock.calls.map((call) => call[0])[0]).toBe('http://meili.test/indexes/products_v1/settings');
	});

	it('reports the state of the index for the readiness probe', async () => {
		fetcher.mockResolvedValueOnce(reply(200, { uid: 'products_v1' }));
		await expect(search().indexStatus()).resolves.toEqual({ up: true, detail: 'index ready' });
		fetcher.mockResolvedValueOnce(reply(404));
		await expect(search().indexStatus()).resolves.toEqual({ up: false, detail: 'unavailable or index missing' });
		const unset = new MeilisearchSearch(undefined, undefined, async () => [], 'products', ['en']);
		await expect(unset.indexStatus()).resolves.toEqual({ up: false, detail: 'not configured' });
	});

	it('polls a task still running', async () => {
		let polls = 0;
		fetcher.mockImplementation(async (url: string, init: RequestInit) => {
			if (url.includes('/tasks/')) {
				polls += 1;
				if (polls === 1) return reply(200, {});
				return reply(200, { status: polls > 2 ? 'succeeded' : 'processing', indexUid: 'products_v1_next' });
			}
			if ((init.method ?? 'GET') === 'GET')
				return reply(200, { results: [{ uid: polls, progress: { percentage: polls } }], total: 0 });
			return reply(202, { taskUid: 1 });
		});
		await search().replaceIndex([]);
		expect(polls).toBeGreaterThan(2);
		expect(fetcher.mock.calls.some((call) => String(call[0]).includes('indexUids=products_v1_next'))).toBe(true);
	});

	it("fails at once on a failed task, with the engine's reason", async () => {
		fetcher.mockImplementation(async (url: string) =>
			reply(
				200,
				url.includes('/tasks/') ? { status: 'failed', error: { message: 'disk full' } } : { taskUid: 1 },
			),
		);
		await expect(search().replaceIndex([])).rejects.toThrow('task failed: disk full');
		fetcher.mockImplementation(async (url: string) =>
			reply(200, url.includes('/tasks/') ? { status: 'canceled', error: null } : { taskUid: 1 }),
		);
		await expect(search().replaceIndex([])).rejects.toThrow('(task canceled)');
	});

	it('keeps waiting while the engine moves, and stops when it stalls', async () => {
		let now = 1_000_000;
		vi.spyOn(Date, 'now').mockImplementation(() => now);
		vi.spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void) => {
			now += 30_000;
			done();
			return 0;
		}) as never);
		let moves = 0;
		fetcher.mockImplementation(async (url: string, init: RequestInit) => {
			if (url.includes('/tasks/'))
				return reply(200, { status: moves > 5 ? 'succeeded' : 'processing', indexUid: null });
			if (url.includes('/batches')) {
				moves += 1;
				return reply(200, { results: [{ progress: { percentage: moves * 10 } }] });
			}
			if ((init.method ?? 'GET') === 'GET') return reply(200, {});
			return reply(202, { taskUid: 1 });
		});
		// Thirty seconds between polls, but always moving: well past a minute, and still fine.
		await expect(search().applyCurrentSettings()).resolves.toEqual(['http://meili.test']);
		fetcher.mockImplementation(async (url: string, init: RequestInit) => {
			if (url.includes('/tasks/')) return reply(200, { status: 'processing' });
			if ((init.method ?? 'GET') === 'GET') return reply(200, { results: [{ uid: 7, progress: null }] });
			return reply(202, { taskUid: 1 });
		});
		await expect(search().applyCurrentSettings()).rejects.toThrow('no progress for 60 seconds');
		vi.restoreAllMocks();
	});
});

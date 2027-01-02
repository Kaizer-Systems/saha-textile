import { Product } from '@saha-textile/contracts';
import { SearchUnavailableError, type SearchCopyLag } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MeilisearchSearch, SEARCH_COPY_LAG_GRACE_MS, searchCopyName } from '../src/search/meilisearch-search';

/**
 * Several Meilisearch copies (owner pick R2-D a): every write and setting goes to every copy, each copy's answer is
 * counted on its own, and searches ask the copies in step first. The copies are stand-ins answering over `fetch`.
 */

const A = 'http://search-a.test';
const B = 'http://search-b.test';

type CopyMode = 'ready' | 'missing' | 'unbuilt' | 'unrecorded' | 'blank' | 'down' | 'refuses' | 'frozen' | 'fills up';

const reply = (status: number, body: unknown = {}) =>
	new Response(status === 204 ? null : JSON.stringify(body), { status });

/** Each copy's behaviour, and every request each received. */
function copies(modes: Record<string, CopyMode>) {
	const calls: Array<{ copy: string; method: string; path: string; body: unknown }> = [];
	const built: Record<string, number> = {};
	const fetcher = vi.fn(async (url: string, init: RequestInit = {}) => {
		const copy = [A, B].find((host) => url.startsWith(host)) as string;
		const path = url.slice(copy.length);
		const method = init.method ?? 'GET';
		calls.push({ copy, method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
		const mode = modes[copy];
		if (mode === 'down') throw new Error('refused');
		// Takes the request and never answers, as a frozen server does: only the caller's own time limit ends it.
		if (mode === 'frozen')
			return new Promise<Response>((_, fail) => {
				const signal = init.signal as AbortSignal;
				signal.addEventListener('abort', () => fail(signal.reason));
			});
		if (path.startsWith('/tasks/')) return reply(200, { status: 'succeeded' });
		if (mode === 'refuses' && method !== 'GET') return reply(500);
		if (method === 'GET' && path === '/indexes/products_v1')
			return mode === 'missing' ? reply(404) : reply(200, {});
		if (method === 'GET' && path.startsWith('/indexes/products_builds/documents/'))
			return mode === 'unbuilt'
				? reply(200, { status: 'building' })
				: mode === 'unrecorded'
					? reply(404)
					: mode === 'blank'
						? reply(200, {})
						: reply(200, { status: 'complete' });
		if (path === '/indexes/products_v1/search')
			return reply(200, { hits: [{ id: `p-${copy}` }], estimatedTotalHits: 1 });
		if (path === '/multi-search') return reply(200, { results: [{ copy }] });
		if (path.startsWith('/indexes/products_v1/documents?fields=id'))
			return reply(200, { results: [{ id: `p-${copy}` }], total: 1 });
		if (path === '/indexes/products_v1_next/documents' && mode === 'fills up' && method === 'POST')
			return reply(507);
		if (path === '/indexes/products_v1_next/documents')
			built[copy] =
				method === 'POST' ? (built[copy] ?? 0) + (JSON.parse(String(init.body)) as unknown[]).length : 0;
		if (path.startsWith('/indexes/products_v1_next/documents?fields=id'))
			return reply(200, { results: [], total: built[copy] });
		if (path === '/indexes/products_v1/documents/fetch') return reply(200, { results: [{ id: `p-${copy}` }] });
		if (path === '/indexes?limit=1000') return reply(200, { results: [] });
		return reply(202, { taskUid: 1 });
	});
	vi.stubGlobal('fetch', fetcher);
	return { calls, fetcher, modes };
}

const product = (id: string) =>
	Product.parse({ id, type: 'simple', sku: id, title: { en: id }, slug: id, basePriceINR: 100, status: 'live' });
const entry = (id: string) => ({ product: product(id), variants: [], searchTerms: [], showFirst: false });

const make = (lag?: (names: readonly string[]) => Promise<Record<string, SearchCopyLag>>, hosts = [A, `${B}/`]) =>
	new MeilisearchSearch(
		hosts,
		'key',
		async (ids) => ids.map((id) => ({ id, status: 'live' }) as unknown as Product),
		'products',
		['en'],
		undefined,
		lag,
	);

/** The copies that received a write to exactly this path. */
const written = (calls: ReturnType<typeof copies>['calls'], path: string) =>
	calls.filter((call) => call.method !== 'GET' && call.path.split('?')[0] === path).map((call) => call.copy);

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('several Meilisearch copies: writes', () => {
	it('names each copy by its address, once, and knows when none is set', async () => {
		copies({});
		expect(searchCopyName('http://x.test//')).toBe('http://x.test');
		expect(make(undefined, [A, `${A}/`, B, '']).copyNames).toEqual([A, B]);
		const none = make(undefined, []);
		await expect(none.search({ q: 'x' } as never)).rejects.toThrow('Search is not configured');
		await expect(none.copyStates()).rejects.toThrow('Search is not configured');
		await expect(none.buildRecord()).rejects.toThrow('Search is not configured');
		await expect(none.indexProducts([entry('a')])).rejects.toThrow('Search is not configured');
		await expect(make().buildRecord('http://elsewhere.test')).rejects.toThrow(
			'No search copy at http://elsewhere.test',
		);
	});

	it('writes every change and every setting to every copy, and refuses when one copy did not take it', async () => {
		const { calls, modes } = copies({ [A]: 'ready', [B]: 'ready' });
		const search = make();
		await search.indexProducts([entry('a')]);
		expect(written(calls, '/indexes/products_v1/documents')).toEqual([A, B]);
		expect(written(calls, '/indexes/products_v1/settings')).toEqual([A, B]);
		await search.removeProduct('a');
		expect(written(calls, '/indexes/products_v1/documents/a')).toEqual([A, B]);
		await search.updateSynonyms({ puja: ['pujo'] }, [B]);
		expect(written(calls, '/indexes/products_v1/settings/synonyms')).toEqual([B]);
		modes[B] = 'down';
		await expect(search.indexProducts([entry('b')])).rejects.toBeInstanceOf(SearchUnavailableError);
		// Copy A took it all the same: the change waits in the queue for B alone.
		expect(written(calls, '/indexes/products_v1/documents').filter((copy) => copy === A)).toHaveLength(2);
		await expect(search.removeProduct('b')).rejects.toBeInstanceOf(SearchUnavailableError);
		await expect(search.recordCatchUp(new Date(0))).rejects.toBeInstanceOf(SearchUnavailableError);
		await search.indexProducts([]);
	});

	it('answers which copies took a change, and refuses only when none did', async () => {
		const { modes } = copies({ [A]: 'ready', [B]: 'refuses' });
		const search = make();
		await expect(search.applyChanges([entry('a')], ['gone'])).resolves.toEqual([A]);
		await expect(search.applyChanges([], [], [A])).resolves.toEqual([A]);
		modes[A] = 'down';
		await expect(search.applyChanges([entry('a')], [])).rejects.toBeInstanceOf(SearchUnavailableError);
		modes[A] = 'ready';
		await expect(search.applyCurrentSettings()).resolves.toEqual([A]);
	});

	it('rebuilds the copies named, records each build in that copy, and refuses when none was built', async () => {
		const { calls, modes } = copies({ [A]: 'ready', [B]: 'missing' });
		const search = make();
		await expect(search.rebuildCopies([[entry('a')]], [B])).resolves.toEqual([B]);
		expect(written(calls, '/swap-indexes')).toEqual([B]);
		expect(written(calls, '/indexes/products_builds/documents')).toEqual([B]);
		await search.recordCatchUp(new Date(5), [B]);
		expect(calls.at(-2)).toMatchObject({ copy: B, method: 'PUT' });
		await search.replaceIndex([]);
		expect(written(calls, '/swap-indexes')).toEqual([B, A, B]);
		modes[A] = 'down';
		modes[B] = 'down';
		await expect(search.rebuildCopies([], [A, B])).rejects.toBeInstanceOf(SearchUnavailableError);
	});

	it('goes on with the copies that take every page, and leaves the index of the one that does not', async () => {
		const { calls } = copies({ [A]: 'fills up', [B]: 'ready' });
		await expect(make().rebuildCopies([[entry('a')], [entry('b')]])).resolves.toEqual([B]);
		expect(written(calls, '/indexes/products_v1_next/documents').filter((copy) => copy === A)).toHaveLength(2);
		expect(written(calls, '/swap-indexes')).toEqual([B]);
	});

	it('reads each copy on its own: its state, its build record and its document ids', async () => {
		const { modes } = copies({ [A]: 'ready', [B]: 'unbuilt' });
		const search = make();
		expect(await search.copyStates()).toEqual({ [A]: 'ready', [B]: 'missing' });
		await expect(search.buildState()).resolves.toBe('missing');
		modes[B] = 'down';
		expect(await search.copyStates()).toEqual({ [A]: 'ready', [B]: 'down' });
		// A copy that does not answer is left to the worker: the ones that answer decide.
		await expect(search.buildState()).resolves.toBe('ready');
		modes[A] = 'down';
		await expect(search.buildState()).rejects.toBeInstanceOf(SearchUnavailableError);
		modes[A] = 'ready';
		modes[B] = 'ready';
		await expect(search.indexedIds(B).next()).resolves.toMatchObject({ value: [`p-${B}`] });
		expect(await search.indexedAmong(['a'], B)).toEqual([`p-${B}`]);
		expect(await search.buildRecord(B)).toBeNull();
	});

	it('says which copy lacks what when this version is not built there, for the release check', async () => {
		const { modes } = copies({ [A]: 'missing', [B]: 'unbuilt' });
		expect(await make().whyNotBuilt()).toEqual([
			`no index products_v1 on ${A}`,
			`a build record that says building on ${B}`,
		]);
		modes[A] = 'unrecorded';
		modes[B] = 'blank';
		expect(await make().whyNotBuilt()).toEqual([
			`no build record on ${A}`,
			`a build record that says nothing on ${B}`,
		]);
		modes[A] = 'ready';
		modes[B] = 'down';
		expect(await make().whyNotBuilt()).toEqual([]);
		// One copy: no address in the words.
		modes[A] = 'unrecorded';
		expect(await make(undefined, [A]).whyNotBuilt()).toEqual(['no build record']);
	});

	it('tells the readiness probe how many copies answer', async () => {
		const { modes } = copies({ [A]: 'ready', [B]: 'down' });
		const search = make();
		await expect(search.indexStatus()).resolves.toEqual({ up: true, detail: '1 of 2 search copies ready' });
		modes[A] = 'down';
		await expect(search.indexStatus()).resolves.toEqual({ up: false, detail: '0 of 2 search copies ready' });
	});

	it('tells the readiness probe within about a second when a copy’s server is frozen', async () => {
		copies({ [A]: 'ready', [B]: 'frozen' });
		const started = performance.now();
		await expect(make().indexStatus()).resolves.toEqual({ up: true, detail: '1 of 2 search copies ready' });
		// The servers' watchers wait 2 seconds for `/health/ready`: a copy on another server must never use them up.
		expect(performance.now() - started).toBeLessThan(1_500);
	});
});

describe('several Meilisearch copies: searches', () => {
	let now: number;
	beforeEach(() => {
		now = Date.parse('2026-12-16T06:00:00.000Z');
		vi.spyOn(Date, 'now').mockImplementation(() => now);
	});

	const asked = (calls: ReturnType<typeof copies>['calls'], path: string) =>
		calls.filter((call) => call.path === path).map((call) => call.copy);

	it('asks the copy in step with the queue first, in the configured order when both are', async () => {
		const { calls } = copies({ [A]: 'ready', [B]: 'ready' });
		const lag = vi.fn(async () => ({
			[A]: { waiting: 3, oldestWaitingAt: new Date(now - SEARCH_COPY_LAG_GRACE_MS - 1) },
			[B]: { waiting: 0, oldestWaitingAt: null },
		}));
		const search = make(lag);
		expect((await search.search({ q: 'silk' } as never)).items.map((row) => row.id)).toEqual([`p-${B}`]);
		expect(lag).toHaveBeenCalledWith([A, B]);
		expect(asked(calls, '/indexes/products_v1/search')).toEqual([B]);
		// Within the grace a copy counts as in step: the configured order decides.
		const fresh = make(async () => ({ [A]: { waiting: 1, oldestWaitingAt: new Date(now - 1_000) } }));
		expect(await fresh.multiSearch([{ q: 'x' }])).toEqual([{ copy: A }]);
	});

	it('moves to the next copy when one does not answer, and looks at the copies again', async () => {
		const { calls, modes } = copies({ [A]: 'ready', [B]: 'ready' });
		const lag = vi.fn(async () => ({}) as Record<string, SearchCopyLag>);
		const search = make(lag);
		await search.multiSearch([{ q: 'x' }]);
		modes[A] = 'down';
		expect(await search.multiSearch([{ q: 'x' }])).toEqual([{ copy: B }]);
		expect(lag).toHaveBeenCalledTimes(1);
		await search.multiSearch([{ q: 'x' }]);
		// The failure dropped the view: it was read again, now with A last.
		expect(lag).toHaveBeenCalledTimes(2);
		expect(asked(calls, '/multi-search').at(-1)).toBe(B);
		modes[B] = 'down';
		await expect(search.search({ q: 'x' } as never)).rejects.toBeInstanceOf(SearchUnavailableError);
	});

	it('ranks a behind copy by how far behind, then a copy without the index, then one that does not answer', async () => {
		copies({ [A]: 'ready', [B]: 'ready' });
		const three = new MeilisearchSearch(
			[A, B, 'http://search-c.test'],
			'k',
			async () => [],
			'products',
			['en'],
			undefined,
			async () => ({
				[A]: { waiting: 9, oldestWaitingAt: new Date(now - 10 * SEARCH_COPY_LAG_GRACE_MS) },
				[B]: { waiting: 1, oldestWaitingAt: new Date(now - 2 * SEARCH_COPY_LAG_GRACE_MS) },
			}),
		);
		const order = await (three as unknown as { rank(): Promise<string[]> }).rank();
		// Copy C has no stand-in: it does not answer.
		expect(order).toEqual([B, A, 'http://search-c.test']);
		const { modes } = copies({ [A]: 'missing', [B]: 'ready' });
		modes[B] = 'ready';
		const plain = make();
		expect(await (plain as unknown as { rank(): Promise<string[]> }).rank()).toEqual([B, A]);
	});

	it('keeps the configured order when the queue cannot be read, or nothing reads it', async () => {
		copies({ [A]: 'ready', [B]: 'ready' });
		const broken = make(async () => Promise.reject(new Error('mongo down')));
		expect(await broken.multiSearch([{ q: 'x' }])).toEqual([{ copy: A }]);
		expect(await make().multiSearch([{ q: 'x' }])).toEqual([{ copy: A }]);
	});

	it('passes on an error that is not search being unavailable', async () => {
		copies({ [A]: 'ready', [B]: 'ready' });
		const search = make();
		await expect(
			(search as unknown as { read(work: () => Promise<never>): Promise<never> }).read(async () => {
				throw new TypeError('bug');
			}),
		).rejects.toBeInstanceOf(TypeError);
	});
});

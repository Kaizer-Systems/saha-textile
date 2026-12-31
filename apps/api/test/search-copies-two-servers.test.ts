import { connectMongo, disconnectMongo } from '@saha-textile/adapters-db-mongo';
import { Product } from '@saha-textile/contracts';
import type { SearchCopyLag } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MeilisearchSearch } from '../src/search/meilisearch-search';
import { searchIndexStep } from '../src/search/search-release';

/**
 * Two real Meilisearch servers as two copies of the search index (owner pick R2-D a): a build reaches both, a change
 * one copy missed leaves it behind and searches go to the other, a copy that lost its index is rebuilt, and a copy
 * that does not answer is skipped. Needs two Meilisearch servers with the same key, for example:
 *
 *   docker run -d --rm -p 127.0.0.1:7811:7700 -e MEILI_MASTER_KEY=copies-test-key getmeili/meilisearch:v1.16.0
 *   docker run -d --rm -p 127.0.0.1:7812:7700 -e MEILI_MASTER_KEY=copies-test-key getmeili/meilisearch:v1.16.0
 *   RUN_SEARCH_COPIES_IT=1 MEILISEARCH_HOSTS=http://127.0.0.1:7811,http://127.0.0.1:7812 \
 *     MEILISEARCH_API_KEY=copies-test-key pnpm exec vitest run search-copies-two-servers
 *
 * The release step's case also needs MongoDB (`RUN_DB_IT=1`, through `scripts/secrets/test-login.mjs run`), on a
 * database of its own.
 */
const hosts = (process.env['MEILISEARCH_HOSTS'] ?? '').split(',').filter(Boolean);
const key = process.env['MEILISEARCH_API_KEY'];
const [A = '', B = ''] = hosts;
/** Nothing listens here: the copy that does not answer. */
const DOWN = 'http://127.0.0.1:9';
const INDEX = 'products_copies_test';

const product = (id: string, en: string) =>
	Product.parse({
		id,
		type: 'simple',
		sku: id,
		title: { en },
		slug: id.replace('_', '-'),
		basePriceINR: 100,
		status: 'live',
	});
const catalogue = new Map(
	[product('prd_1', 'Banarasi Saree'), product('prd_2', 'Cotton Kurti')].map((row) => [row.id, row]),
);
const entry = (row: Product) => ({ product: row, variants: [], searchTerms: [], showFirst: false });

/** How far behind each copy is, as the queue in MongoDB would say. */
const behind: Record<string, Date | null> = {};
const lag = async (names: readonly string[]): Promise<Record<string, SearchCopyLag>> =>
	Object.fromEntries(
		names.map((name) => [name, { waiting: behind[name] ? 1 : 0, oldestWaitingAt: behind[name] ?? null }]),
	);

const make = (list: readonly string[]) =>
	new MeilisearchSearch(
		list,
		key,
		async (ids) => ids.flatMap((id) => catalogue.get(id) ?? []),
		INDEX,
		['en'],
		undefined,
		lag,
	);
const send = (host: string, path: string, method: string) =>
	fetch(`${host}${path}`, { method, ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}) });
const until = async (host: string, path: string, done: (status: number) => boolean) => {
	for (let tries = 0; tries < 100; tries += 1) {
		if (done((await send(host, path, 'GET')).status)) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`${host}${path} never settled`);
};
const titles = async (search: MeilisearchSearch, q: string) =>
	(await search.search({ q } as never)).items.map((row) => row.title['en']);

/** The catalogue as a rebuild reads it: one product a page. */
async function* pages() {
	for (const row of catalogue.values()) yield [entry(row)];
}
const ids = async (search: MeilisearchSearch, copy: string) => {
	const found: string[] = [];
	for await (const page of search.indexedIds(copy)) found.push(...page);
	return found.sort();
};

describe.skipIf(!process.env['RUN_SEARCH_COPIES_IT'] || hosts.length < 2)('two real Meilisearch copies', () => {
	const search = make([A, B]);

	beforeAll(async () => {
		await search.rebuildCopies(pages());
	}, 60_000);

	afterAll(async () => {
		for (const host of [A, B]) {
			await send(host, `/indexes/${search.index}`, 'DELETE');
			await send(host, `/indexes/${INDEX}_builds`, 'DELETE');
		}
	});

	it('builds the same index on both copies', async () => {
		expect(await search.copyStates()).toEqual({ [A]: 'ready', [B]: 'ready' });
		expect(await ids(search, A)).toEqual(['prd_1', 'prd_2']);
		expect(await ids(search, B)).toEqual(['prd_1', 'prd_2']);
		expect((await search.indexedAmong(['prd_2', 'prd_1', 'prd_9'], B)).sort()).toEqual(['prd_1', 'prd_2']);
		expect(await search.indexStatus()).toEqual({ up: true, detail: '2 of 2 search copies ready' });
	});

	it('searches the copy in step with the latest change', async () => {
		const added = product('prd_3', 'Silk Dupatta');
		catalogue.set(added.id, added);
		// Only A takes the change, so B is behind on it.
		expect(await search.applyChanges([entry(added)], [], [A])).toEqual([A]);
		behind[B] = new Date(Date.now() - 5 * 60_000);
		expect(await make([B, A]).search({ q: 'dupatta' } as never)).toMatchObject({ total: 1 });
		// The other way round: with A behind, a search goes to B, which never saw the dupatta.
		behind[B] = null;
		behind[A] = new Date(Date.now() - 5 * 60_000);
		expect(await titles(make([A, B]), 'dupatta')).toEqual([]);
		behind[A] = null;
	});

	it('rebuilds a copy that lost its index from the catalogue', async () => {
		await send(B, `/indexes/${search.index}`, 'DELETE');
		await until(B, `/indexes/${search.index}`, (status) => status === 404);
		expect(await search.copyStates()).toEqual({ [A]: 'ready', [B]: 'missing' });
		expect(await search.rebuildCopies(pages(), [B])).toEqual([B]);
		expect(await search.copyStates()).toEqual({ [A]: 'ready', [B]: 'ready' });
		expect(await ids(search, B)).toEqual(['prd_1', 'prd_2', 'prd_3']);
	}, 60_000);

	it('skips a copy that does not answer, and says a change did not reach it', async () => {
		const withDown = make([DOWN, A, B]);
		expect(await withDown.copyStates()).toEqual({ [DOWN]: 'down', [A]: 'ready', [B]: 'ready' });
		expect(await titles(withDown, 'kurti')).toEqual(['Cotton Kurti']);
		const renamed = product('prd_2', 'Cotton Kurti Set');
		catalogue.set(renamed.id, renamed);
		expect(await withDown.applyChanges([entry(renamed)], [])).toEqual([A, B]);
		await expect(withDown.indexProducts([entry(renamed)])).rejects.toThrow();
		expect(await titles(make([B]), 'kurti')).toEqual(['Cotton Kurti Set']);
	}, 60_000);
});

describe.skipIf(!process.env['RUN_SEARCH_COPIES_IT'] || hosts.length < 2 || process.env['RUN_DB_IT'] !== '1')(
	'the release step with two real Meilisearch copies',
	() => {
		const RELEASE_INDEX = 'products_release_copies_test';
		const empty = async () => [];

		beforeAll(async () => {
			process.env['MONGODB_DB_NAME'] = 'saha_textile_it_search_copies';
			await connectMongo();
		});

		afterAll(async () => {
			for (const host of [A, B]) {
				await send(host, `/indexes/${RELEASE_INDEX}_v1`, 'DELETE');
				await send(host, `/indexes/${RELEASE_INDEX}_builds`, 'DELETE');
			}
			await disconnectMongo();
		});

		it('builds the copy that lacks this version, keeps the built one, and its check passes', async () => {
			// Copy A already has this version; copy B is a new, empty server (the split-server run's first release).
			await new MeilisearchSearch([A], key, empty, RELEASE_INDEX, ['en']).rebuildCopies([]);
			const search = new MeilisearchSearch([A, B], key, empty, RELEASE_INDEX, ['en']);
			expect(await search.copyStates()).toEqual({ [A]: 'ready', [B]: 'missing' });
			const step = searchIndexStep(search);
			expect(await step.needed()).toMatchObject({ needed: true });
			expect(await step.run()).toBe(
				`Search index ${search.index} is already built on ${A}; settings and search words applied. ` +
					`Indexed 0 live products of 0 into ${search.index} on ${B}; replayed 0 changes saved meanwhile.`,
			);
			expect(await step.check()).toEqual({ ok: true, detail: `${search.index} is built and answering` });
			// With the build record gone from one copy, the check says which copy and what it lacks.
			await send(B, `/indexes/${RELEASE_INDEX}_builds`, 'DELETE');
			await until(B, `/indexes/${RELEASE_INDEX}_builds`, (status) => status === 404);
			expect(await step.check()).toEqual({
				ok: false,
				detail: `${search.index} was not recorded as built: no build record on ${B}`,
			});
		}, 120_000);
	},
);

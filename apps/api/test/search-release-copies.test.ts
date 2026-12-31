import type { SearchOutboxEntry } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	catchUpSearch,
	drainSearchQueue,
	nightlySearchCheck,
	prepareSearchIndex,
	repairSearchCopies,
	SEARCH_COPY_REBUILD_AFTER_MS,
	searchSyncDeps,
} from '../src/search/search-release';

/**
 * The release and the worker with several search copies (owner pick R2-D a): each copy is built, caught up and
 * repaired on its own, the queue records which copies took each change, and a copy that lost its index or stayed
 * behind is rebuilt from MongoDB. MongoDB and the copies are stand-ins here; the real ones are exercised by
 * search-copies-two-servers.test.ts when two Meilisearch servers are running.
 */

const h = vi.hoisted(() => ({
	rows: new Map<string, SearchOutboxEntry>(),
	products: [] as Array<{ id: string; status: string; categoryIds: string[]; optionGroups: unknown[] }>,
	built: [] as number[],
	checks: [] as unknown[],
	settled: [] as string[][],
	/** The products of large asks, not yet rows. */
	lists: [] as string[][],
	sales: async (): Promise<unknown[]> => [],
}));

vi.mock('@saha-textile/adapters-db-mongo', () => {
	const plain = class {};
	return {
		MongoAttributeDefinitionRepository: class {
			listAll = async () => [];
		},
		MongoCategoryRepository: class {
			tree = async () => [];
		},
		MongoLanguageRepository: plain,
		MongoProductRepository: class {
			listAfter = async (id: string) => h.products.filter((row) => row.id > id);
			listStandings = async (which: { ids?: string[]; after?: string }) =>
				h.products.filter((row) => which.ids?.includes(row.id) ?? row.id > (which.after ?? ''));
			findById = async (id: string) => h.products.find((row) => row.id === id) ?? null;
		},
		MongoProductVariantRepository: class {
			listForProducts = async () => [];
		},
		MongoSearchTermRepository: class {
			listLive = async () => [];
		},
		MongoShopEventRepository: class {
			listPublished = async () => h.sales();
		},
		MongoSiteSettingsRepository: class {
			get = async () => null;
		},
		MongoSearchOutboxRepository: class {
			request = async (ids: readonly string[], at: Date) => {
				for (const productId of ids)
					h.rows.set(productId, {
						productId,
						changedAt: at,
						attempts: 0,
						nextAttemptAt: at,
						lastError: null,
						doneAt: null,
						copiesDone: [],
					});
			};
			writeLists = async (now: () => Date) => {
				const ids = h.lists.splice(0).flat();
				if (ids.length) await this.request(ids, now());
				return ids.length;
			};
			due = async (_now: Date, _limit: number, copy?: string) =>
				[...h.rows.values()].filter((row) => !row.doneAt && !(copy && row.copiesDone.includes(copy)));
			changedSince = async (since: Date, _limit: number, after?: string) =>
				after ? [] : [...h.rows.values()].filter((row) => row.changedAt >= since);
			markDone = async (keys: SearchOutboxEntry[], at: Date, copies?: { took: string[]; all: string[] }) => {
				for (const key of keys) {
					const row = h.rows.get(key.productId);
					if (!row) continue;
					row.copiesDone = [...new Set([...row.copiesDone, ...(copies?.took ?? [])])];
					if (!copies || copies.all.every((copy) => row.copiesDone.includes(copy))) row.doneAt = at;
				}
			};
			markFailed = async () => undefined;
			copyLag = async (copies: readonly string[]) =>
				Object.fromEntries(
					copies.map((copy) => {
						const waiting = [...h.rows.values()].filter(
							(row) => !row.doneAt && !row.copiesDone.includes(copy),
						);
						return [copy, { waiting: waiting.length, oldestWaitingAt: waiting[0]?.changedAt ?? null }];
					}),
				);
			markCopyRebuilt = async (copy: string, before: Date) => {
				for (const row of h.rows.values())
					if (!row.doneAt && row.changedAt < before) row.copiesDone = [...new Set([...row.copiesDone, copy])];
			};
			settleCopies = async (all: string[]) => {
				h.settled.push(all);
				return 0;
			};
			recordCheck = async (result: unknown) => void h.checks.push(result);
			lastCheck = async () => null;
		},
		lastBuiltSearchVersion: async () => 1,
		recordSearchVersionBuilt: async (version: number) => void h.built.push(version),
	};
});

const A = 'http://search-a.test';
const B = 'http://search-b.test';
type State = 'ready' | 'missing' | 'down';

/** A search index with two copies, each answering as told. */
function search(states: Record<string, State>, records: Record<string, { startedAt: string } | null> = {}) {
	const names = [A, B];
	const built: unknown[] = [];
	return {
		built,
		index: 'products_v1',
		copies: names.map((name) => ({ name })),
		copyNames: names,
		copyStates: vi.fn(async () => ({ ...states })),
		applyCurrentSettings: vi.fn(async (copies: string[]) => copies),
		updateSynonyms: vi.fn(async (_synonyms: unknown, _copies?: string[]) => undefined),
		// Like the real index: reads every page before it answers.
		rebuildCopies: vi.fn(async (pages: AsyncIterable<unknown[]>, copies: string[]) => {
			for await (const page of pages) built.push(...page);
			return copies;
		}),
		buildRecord: vi.fn(async (copy: string) =>
			copy in records ? records[copy] : { startedAt: new Date(0).toISOString() },
		),
		recordCatchUp: vi.fn(async () => undefined),
		// Like the real index: the copies that took the change, or a refusal when none did.
		applyChanges: vi.fn(async (_entries: unknown[], _removed: string[], copies?: string[]) => {
			const took = (copies ?? names).filter((copy) => states[copy] !== 'down');
			if (!took.length) throw new Error('Search is unavailable');
			return took;
		}),
		indexedIds: vi.fn(async function* (copy?: string) {
			yield copy === B ? ['p1', 'zombie'] : ['p1'];
		}),
		indexedAmong: vi.fn(async (ids: string[], _copy?: string) => ids),
	};
}
type Search = ReturnType<typeof search>;
const as = (fake: Search) => fake as never;

beforeEach(() => {
	h.rows.clear();
	h.products = [{ id: 'p1', status: 'live', categoryIds: [], optionGroups: [] }];
	h.built = [];
	h.checks = [];
	h.settled = [];
	h.sales = async () => [];
	h.lists = [];
});

describe('the search change queue with two copies', () => {
	it('writes nothing while the running sales cannot be read, and leaves the change waiting', async () => {
		h.sales = async () => {
			throw new Error('the database is away');
		};
		const at = new Date();
		h.rows.set('p1', {
			productId: 'p1',
			changedAt: at,
			attempts: 0,
			nextAttemptAt: at,
			lastError: null,
			doneAt: null,
			copiesDone: [],
		});
		const index = search({ [A]: 'ready', [B]: 'ready' });
		await expect(drainSearchQueue(as(index))).resolves.toMatchObject({ indexed: 0, failed: 2 });
		expect(index.applyChanges).not.toHaveBeenCalled();
		expect(h.rows.get('p1')?.doneAt).toBeNull();
	});

	it('tells the queue every copy, and records the copies that took each change', async () => {
		const index = search({ [A]: 'ready', [B]: 'down' });
		const deps = searchSyncDeps(as(index));
		expect(deps.copies).toEqual([A, B]);
		h.rows.set('p1', {
			productId: 'p1',
			changedAt: new Date(),
			attempts: 0,
			nextAttemptAt: new Date(0),
			lastError: null,
			doneAt: null,
			copiesDone: [],
		});
		const result = await drainSearchQueue(as(index));
		expect(result).toMatchObject({ indexed: 1, failed: 1, rebuilt: [] });
		expect(h.settled).toEqual([[A, B]]);
		expect(h.rows.get('p1')).toMatchObject({ copiesDone: [A], doneAt: null });
		expect(index.applyChanges.mock.calls.map((call) => call[2])).toEqual([[A], [B]]);
	});

	it('catches each copy up from its own build record, and records it as having every earlier change', async () => {
		const index = search({ [A]: 'ready', [B]: 'ready' }, { [A]: null });
		await searchSyncDeps(as(index)).outbox.request(['p1'], new Date(Date.now() - 1_000));
		await expect(catchUpSearch(as(index))).resolves.toBe(1);
		expect(index.applyChanges).toHaveBeenCalledWith(expect.any(Array), [], [B]);
		expect(index.recordCatchUp).toHaveBeenCalledWith(expect.any(Date), [B]);
		expect(h.rows.get('p1')?.copiesDone).toEqual([B]);
	});

	it('replays the products of a large ask that still wait in their list', async () => {
		const index = search({ [A]: 'ready', [B]: 'ready' });
		h.lists = [['p1']];
		await expect(catchUpSearch(as(index), [A])).resolves.toBe(1);
		expect(index.applyChanges).toHaveBeenCalledWith([expect.anything()], [], [A]);
		expect(h.lists).toEqual([]);
	});
});

describe('the release with two copies', () => {
	it('applies settings where the version is built, builds it where it is missing, and names a copy that is down', async () => {
		const index = search({ [A]: 'ready', [B]: 'missing' });
		const said = await prepareSearchIndex(as(index), { release: true });
		expect(index.applyCurrentSettings).toHaveBeenCalledWith([A]);
		expect(index.updateSynonyms).toHaveBeenCalledWith(expect.anything(), [A]);
		expect(index.rebuildCopies).toHaveBeenCalledWith(expect.anything(), [B]);
		expect(index.built).toMatchObject([{ product: { id: 'p1' } }]);
		expect(said).toBe(
			`Search index products_v1 is already built on ${A}; settings and search words applied. Indexed 1 live products of 1 into products_v1 on ${B}; replayed 0 changes saved meanwhile.`,
		);
		expect(h.built).toEqual([1]);
		const half = search({ [A]: 'ready', [B]: 'down' });
		expect(await prepareSearchIndex(as(half), { release: true })).toContain(
			`Not answering, caught up by the worker when back: ${B}.`,
		);
		const none = search({ [A]: 'down', [B]: 'down' });
		await expect(prepareSearchIndex(as(none), { release: true })).rejects.toThrow('Search is unavailable');
	});
});

describe('the worker repairing copies', () => {
	it('rebuilds a copy without this version, or one behind too long, and leaves the rest', async () => {
		const index = search({ [A]: 'ready', [B]: 'missing' });
		await expect(repairSearchCopies(as(index))).resolves.toEqual([B]);
		expect(index.rebuildCopies).toHaveBeenCalledWith(expect.anything(), [B]);
		expect(index.recordCatchUp).toHaveBeenCalledWith(expect.any(Date), [B]);
		// Behind, but within the limit: left to the queue.
		const late = new Date(Date.now() - 60_000);
		h.rows.set('p2', {
			productId: 'p2',
			changedAt: late,
			attempts: 3,
			nextAttemptAt: late,
			lastError: 'down',
			doneAt: null,
			copiesDone: [B],
		});
		const behind = search({ [A]: 'ready', [B]: 'ready' });
		await expect(repairSearchCopies(as(behind))).resolves.toEqual([]);
		const now = new Date(late.getTime() + SEARCH_COPY_REBUILD_AFTER_MS + 1);
		await expect(repairSearchCopies(as(behind), now)).resolves.toEqual([A]);
		// A copy that does not answer cannot be rebuilt now.
		await expect(repairSearchCopies(as(search({ [A]: 'down', [B]: 'down' })), now)).resolves.toEqual([]);
	});
});

describe('the nightly check with two copies', () => {
	it('compares the database with each copy that has this version, and refuses when none has', async () => {
		const index = search({ [A]: 'ready', [B]: 'ready' });
		await expect(nightlySearchCheck(as(index))).resolves.toMatchObject({ indexed: 2, extra: 1 });
		expect(index.indexedIds.mock.calls.map((call) => call[0])).toEqual([A, B]);
		expect(index.indexedAmong.mock.calls).toEqual([
			[['p1'], A],
			[['p1'], B],
		]);
		expect(h.checks).toHaveLength(2);
		const none = search({ [A]: 'missing', [B]: 'down' });
		await expect(nightlySearchCheck(as(none))).rejects.toThrow('No search copy has this version built to check');
		expect(none.updateSynonyms).not.toHaveBeenCalled();
	});

	it('sends the search words again as synonyms, to the copies it compared', async () => {
		const index = search({ [A]: 'ready', [B]: 'down' });
		await nightlySearchCheck(as(index));
		expect(index.updateSynonyms.mock.calls).toEqual([[{}, [A]]]);
	});
});

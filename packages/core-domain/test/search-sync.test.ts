import type { Product } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	checkSearchIndex,
	drainSearchOutbox,
	flushSearchChanges,
	replaySearchChanges,
	requestSearchSync,
	searchRetryDelayMs,
	type SearchSyncDeps,
} from '../src/catalog/search-sync';
import { isShownOnShop } from '../src/catalog/product-visibility';
import type { ProductStanding } from '../src/ports/catalog.repository';
import type {
	SearchCheckResult,
	SearchOutboxEntry,
	SearchOutboxRepository,
} from '../src/ports/search-outbox.repository';

/** The queue's rules, in memory: one row per product, done only if unchanged. */
function memoryOutbox() {
	const rows = new Map<string, SearchOutboxEntry>();
	/** Large asks that wait to become rows. */
	const lists: string[][] = [];
	let check: SearchCheckResult | null = null;
	const outbox: SearchOutboxRepository = {
		writeLists: async (now) => {
			const ids = lists.splice(0).flat();
			await outbox.request(ids, now());
			return ids.length;
		},
		request: async (ids, at) => {
			for (const productId of ids)
				rows.set(productId, {
					productId,
					changedAt: at,
					attempts: 0,
					nextAttemptAt: at,
					lastError: null,
					doneAt: null,
					copiesDone: [],
				});
		},
		due: async (now, limit, copy) =>
			[...rows.values()]
				.filter((row) => !row.doneAt && row.nextAttemptAt <= now && !(copy && row.copiesDone.includes(copy)))
				.sort((a, b) => +a.changedAt - +b.changedAt)
				.slice(0, limit),
		changedSince: async (since, limit, after) =>
			[...rows.values()]
				.filter((row) => row.changedAt >= since && (!after || row.productId > after))
				.sort((a, b) => a.productId.localeCompare(b.productId))
				.slice(0, limit),
		markDone: async (keys, at, copies) => {
			for (const key of keys) {
				const row = rows.get(key.productId);
				if (!row || +row.changedAt !== +key.changedAt) continue;
				if (!copies) {
					row.doneAt = at;
					continue;
				}
				row.copiesDone = [...new Set([...row.copiesDone, ...copies.took])];
				if (copies.all.every((copy) => row.copiesDone.includes(copy))) row.doneAt = at;
			}
		},
		copyLag: async (copies) =>
			Object.fromEntries(
				copies.map((copy) => {
					const waiting = [...rows.values()].filter((row) => !row.doneAt && !row.copiesDone.includes(copy));
					const oldest = waiting.map((row) => row.changedAt).sort((a, b) => +a - +b)[0] ?? null;
					return [copy, { waiting: waiting.length, oldestWaitingAt: oldest }];
				}),
			),
		markCopyRebuilt: async (copy, before, all, at) => {
			for (const row of rows.values()) {
				if (row.doneAt || row.changedAt >= before) continue;
				row.copiesDone = [...new Set([...row.copiesDone, copy])];
				if (all.every((name) => row.copiesDone.includes(name))) row.doneAt = at;
			}
		},
		settleCopies: async (all, at) => {
			let settled = 0;
			for (const row of rows.values()) {
				if (row.doneAt || !all.every((name) => row.copiesDone.includes(name))) continue;
				row.doneAt = at;
				settled += 1;
			}
			return settled;
		},
		markFailed: async (keys, error, now) => {
			for (const key of keys) {
				const row = rows.get(key.productId);
				if (!row) continue;
				row.attempts += 1;
				row.lastError = error;
				row.nextAttemptAt = new Date(+now + searchRetryDelayMs(row.attempts));
			}
		},
		stats: async () => ({ waiting: 0, failing: 0, oldestWaitingAt: null }),
		recordCheck: async (result) => {
			check = result;
		},
		lastCheck: async () => check,
	};
	return { outbox, rows, lists, lastCheck: () => check };
}

const product = (id: string, status: Product['status'] = 'live', updatedAt?: string) =>
	({ id, status, updatedAt }) as Product;

/** What the index is told to do: it may name the copies that took the change. */
type Apply = SearchSyncDeps['apply'];

function deps(products: Record<string, Product | null>, apply = vi.fn<Apply>(async () => undefined)) {
	let clock = Date.parse('2026-11-10T00:00:00Z');
	const memory = memoryOutbox();
	const d: SearchSyncDeps = {
		outbox: memory.outbox,
		loadProduct: async (id) => products[id] ?? null,
		apply,
		now: () => new Date((clock += 1000)),
	};
	return { d, apply, ...memory };
}

describe('search sync through the queue', () => {
	it('backs off from 30 seconds to at most 30 minutes', () => {
		expect([0, 1, 2, 3, 10].map(searchRetryDelayMs)).toEqual([30_000, 30_000, 60_000, 120_000, 1_800_000]);
	});

	it('queues, sends at once, indexes live products and removes the rest', async () => {
		const { d, apply, rows } = deps({ a: product('a'), b: product('b', 'draft') });
		await expect(requestSearchSync(d, ['a', 'b', 'gone', 'a'])).resolves.toEqual({
			indexed: 1,
			removed: 2,
			failed: 0,
		});
		expect(apply).toHaveBeenCalledWith([product('a')], ['b', 'gone']);
		expect([...rows.values()].every((row) => row.doneAt)).toBe(true);
		await expect(requestSearchSync(d, [])).resolves.toEqual({ indexed: 0, removed: 0, failed: 0 });
		await expect(flushSearchChanges(d, [])).resolves.toEqual({ indexed: 0, removed: 0, failed: 0 });
	});

	it('keeps a change waiting when search is down, and the worker sends it later', async () => {
		const apply = vi.fn().mockRejectedValueOnce(new Error('search down')).mockResolvedValue(undefined);
		const { d, rows } = deps({ a: product('a') }, apply);
		await expect(requestSearchSync(d, ['a'])).resolves.toEqual({ indexed: 0, removed: 0, failed: 1 });
		expect(rows.get('a')).toMatchObject({ attempts: 1, lastError: 'search down', doneAt: null });
		await expect(drainSearchOutbox(d)).resolves.toEqual({ indexed: 0, removed: 0, failed: 0 });
		rows.get('a')!.nextAttemptAt = new Date(0);
		await expect(drainSearchOutbox(d)).resolves.toEqual({ indexed: 1, removed: 0, failed: 0 });
		expect(rows.get('a')?.doneAt).toBeInstanceOf(Date);
	});

	it('never marks a newer change done by mistake', async () => {
		const { d, rows, outbox } = deps({ a: product('a') });
		await outbox.request(['a'], new Date(5));
		await outbox.markDone([{ productId: 'a', changedAt: new Date(4) }], new Date(6));
		expect(rows.get('a')?.doneAt).toBeNull();
		await expect(flushSearchChanges(d, [{ productId: 'a', changedAt: new Date(5) }])).resolves.toMatchObject({
			indexed: 1,
		});
		expect(rows.get('a')?.doneAt).toBeInstanceOf(Date);
		const failed = await flushSearchChanges({ ...d, apply: async () => Promise.reject('plain') }, [
			{ productId: 'a', changedAt: new Date(5) },
		]);
		expect(failed.failed).toBe(1);
		expect(rows.get('a')?.lastError).toBe('plain');
	});

	describe('a large ask', () => {
		const many = (count: number) => Array.from({ length: count }, (_, at) => `p${at}`);
		const shop = (count: number) => Object.fromEntries(many(count).map((id) => [id, product(id)]));
		const left = (rows: ReadonlyMap<string, SearchOutboxEntry>) =>
			[...rows.values()].filter((row) => !row.doneAt).length;

		it('sends its first few hundred at once, and the worker takes all the rest in one pass', async () => {
			const { d, apply, rows } = deps(shop(650));
			await expect(requestSearchSync(d, many(650))).resolves.toEqual({ indexed: 200, removed: 0, failed: 0 });
			expect([rows.size, left(rows)]).toEqual([650, 450]);
			await expect(drainSearchOutbox(d)).resolves.toEqual({ indexed: 450, removed: 0, failed: 0 });
			expect(apply.mock.calls.map(([live]) => live.length)).toEqual([200, 200, 200, 50]);
			expect(left(rows)).toBe(0);
		});

		it('becomes rows before the pass sends anything', async () => {
			const { d, rows, lists } = deps(shop(3));
			lists.push(['p0', 'p1'], ['p2']);
			await expect(drainSearchOutbox(d)).resolves.toEqual({ indexed: 3, removed: 0, failed: 0 });
			expect([lists.length, rows.size, left(rows)]).toEqual([0, 3, 0]);
		});

		it('leaves what a pass has no time for to the next one', async () => {
			const { d, rows, outbox } = deps(shop(12));
			await outbox.request(many(12), new Date(1));
			// The clock here moves on a second whenever it is read.
			const { indexed } = await drainSearchOutbox(d, 1);
			expect(indexed).toBeGreaterThan(1);
			expect(left(rows)).toBe(12 - indexed);
			expect(indexed).toBeLessThan(12);
			await expect(drainSearchOutbox(d)).resolves.toMatchObject({ indexed: 12 - indexed });
		});

		it('stops at a batch that search refused: the next pass tries again', async () => {
			const apply = vi.fn<Apply>(async () => Promise.reject(new Error('search down')));
			const { d, rows, outbox } = deps(shop(5), apply);
			await outbox.request(many(5), new Date(1));
			await expect(drainSearchOutbox(d, 2)).resolves.toEqual({ indexed: 0, removed: 0, failed: 2 });
			expect(apply).toHaveBeenCalledTimes(1);
			expect(left(rows)).toBe(5);
		});

		it('goes on with the copies that take it while one is down', async () => {
			const apply = vi.fn<Apply>(async (_live, _removed, to) => to?.filter((copy) => copy !== 'search-b'));
			const { d, rows, outbox } = deps(shop(5), apply);
			await outbox.request(many(5), new Date(1));
			await expect(drainSearchOutbox({ ...d, copies: ['search-a', 'search-b'] }, 2)).resolves.toMatchObject({
				failed: 2,
			});
			expect(apply.mock.calls.map((call) => call[2]?.[0])).toEqual([
				'search-a',
				'search-b',
				'search-a',
				'search-a',
			]);
			expect([...rows.values()].every((row) => row.copiesDone.includes('search-a'))).toBe(true);
		});
	});

	it('replays every change since a moment into a new index, page by page', async () => {
		const { d, apply, outbox } = deps({ a: product('a'), b: product('b'), c: product('c', 'draft') });
		await outbox.request(['old'], new Date(1));
		await outbox.request(['a', 'b', 'c'], new Date(10));
		await expect(replaySearchChanges(d, new Date(5), 2)).resolves.toBe(3);
		expect(apply).toHaveBeenNthCalledWith(1, [product('a'), product('b')], []);
		expect(apply).toHaveBeenNthCalledWith(2, [], ['c']);
		await expect(replaySearchChanges(d, new Date(50))).resolves.toBe(0);
		await outbox.request(['d', 'e'], new Date(60));
		await expect(replaySearchChanges(d, new Date(55), 2)).resolves.toBe(2);
	});
});

describe('search sync with several search copies (R2-D a)', () => {
	const copies = ['search-a', 'search-b'];

	it('sends a change to every copy, and records it done only once every copy took it', async () => {
		const apply = vi.fn<Apply>(async (_live, _removed, to) => to?.filter((copy) => copy !== 'search-b'));
		const { d, rows, outbox } = deps({ a: product('a') }, apply);
		const several = { ...d, copies };
		await expect(requestSearchSync(several, ['a'])).resolves.toEqual({ indexed: 1, removed: 0, failed: 1 });
		expect(apply).toHaveBeenCalledWith([product('a')], [], copies);
		expect(rows.get('a')).toMatchObject({
			copiesDone: ['search-a'],
			doneAt: null,
			lastError: 'search copies behind: search-b',
		});
		expect(await outbox.copyLag(copies)).toEqual({
			'search-a': { waiting: 0, oldestWaitingAt: null },
			'search-b': { waiting: 1, oldestWaitingAt: rows.get('a')?.changedAt },
		});
		// The worker gives copy B its change on its own; copy A is not asked again.
		apply.mockImplementation(async (_live, _removed, to) => to);
		rows.get('a')!.nextAttemptAt = new Date(0);
		await expect(drainSearchOutbox(several)).resolves.toEqual({ indexed: 1, removed: 0, failed: 0 });
		expect(apply).toHaveBeenLastCalledWith([product('a')], [], ['search-b']);
		expect(apply).toHaveBeenCalledTimes(2);
		expect(rows.get('a')?.doneAt).toBeInstanceOf(Date);
	});

	it('counts an apply that names no copies as taken by all it was sent to', async () => {
		const { d, rows, outbox } = deps({ a: product('a') });
		await expect(requestSearchSync({ ...d, copies }, ['a'])).resolves.toMatchObject({ failed: 0 });
		expect(rows.get('a')).toMatchObject({ copiesDone: copies });
		// Copies named for one flush alone are every copy there is for that flush.
		await outbox.request(['a'], new Date(1));
		await flushSearchChanges(d, [{ productId: 'a', changedAt: new Date(1) }], ['search-c']);
		expect(rows.get('a')).toMatchObject({ copiesDone: ['search-c'], doneAt: expect.any(Date) });
	});

	it('replays into the named copies only, and stops when one of them did not take it', async () => {
		const apply = vi.fn<Apply>(async (_live, _removed, to) => to);
		const { d, outbox } = deps({ a: product('a') }, apply);
		await outbox.request(['a'], new Date(10));
		await expect(replaySearchChanges(d, new Date(5), 2, ['search-b'])).resolves.toBe(1);
		expect(apply).toHaveBeenCalledWith([product('a')], [], ['search-b']);
		apply.mockResolvedValueOnce([]);
		await expect(replaySearchChanges(d, new Date(5), 2, ['search-b'])).rejects.toThrow(
			'search copies did not take the replay: search-b',
		);
		apply.mockResolvedValueOnce(undefined);
		await expect(replaySearchChanges(d, new Date(5), 2, ['search-b'])).resolves.toBe(1);
	});
});

/** The shop's products and the search index as the nightly check reads them, both a page at a time. */
function twoSides(products: readonly ProductStanding[], indexed: readonly string[]) {
	const inOrder = [...products].sort((a, b) => (a.id < b.id ? -1 : 1));
	const pages: number[] = [];
	return {
		pages,
		products: {
			listStandings: async (which: { ids: readonly string[] } | { after: string; limit: number }) => {
				const rows =
					'ids' in which
						? products.filter((product) => which.ids.includes(product.id))
						: inOrder.filter((product) => product.id > which.after).slice(0, which.limit);
				pages.push(rows.length);
				return rows;
			},
		},
		indexedIds: async function* () {
			for (let at = 0; at < indexed.length; at += 1_000) yield indexed.slice(at, at + 1_000);
		},
		indexedAmong: async (ids: readonly string[]) => ids.filter((id) => indexed.includes(id)),
	};
}

/** How the check worked until 31 Dec 2026, from both sides held whole. */
function heldWhole(products: readonly ProductStanding[], indexedIds: readonly string[], now: Date) {
	const indexed = new Set(indexedIds);
	const live = products.filter((product) => isShownOnShop(product));
	const liveIds = new Set(live.map((product) => product.id));
	const missing = live.filter((product) => !indexed.has(product.id)).map((product) => product.id);
	const extra = [...indexed].filter((id) => !liveIds.has(id));
	const recent = products
		.filter((product) => product.updatedAt && now.getTime() - Date.parse(product.updatedAt) <= 26 * 3_600_000)
		.map((product) => product.id);
	const requested = [...new Set([...missing, ...extra, ...recent])];
	return {
		result: {
			checkedAt: now,
			live: live.length,
			indexed: indexed.size,
			missing: missing.length,
			extra: extra.length,
			recent: recent.length,
			requested: requested.length,
		},
		requested: requested.sort(),
	};
}

describe('the nightly check', () => {
	it('queues missing, extra and recently changed products, and records the run', async () => {
		const { outbox, rows, lastCheck } = memoryOutbox();
		const now = new Date('2026-11-10T03:00:00Z');
		const result = await checkSearchIndex({
			outbox,
			now: () => now,
			...twoSides(
				[
					product('a', 'live', '2026-11-01T00:00:00Z'),
					product('b', 'live', '2026-11-09T20:00:00Z'),
					product('c', 'live'),
					product('d', 'draft', '2026-11-01T00:00:00Z'),
				],
				['a', 'b', 'd', 'zombie'],
			),
		});
		expect(result).toEqual({ checkedAt: now, live: 3, indexed: 4, missing: 1, extra: 2, recent: 1, requested: 4 });
		expect([...rows.keys()].sort()).toEqual(['b', 'c', 'd', 'zombie']);
		expect(lastCheck()).toEqual(result);
	});

	it('sends again what changed since the last check that finished, however many nights search was down', async () => {
		const { outbox, rows } = memoryOutbox();
		const night = (day: number) => new Date(`2026-11-${String(day).padStart(2, '0')}T03:00:00Z`);
		const sides = twoSides(
			[
				product('a', 'live', '2026-11-06T00:30:00Z'),
				product('b', 'live', '2026-11-06T01:30:00Z'),
				product('c', 'live', '2026-11-08T12:00:00Z'),
			],
			['a', 'b', 'c'],
		);
		const checked = async (day: number) => {
			rows.clear();
			await checkSearchIndex({ outbox, now: () => night(day), ...sides });
			return [...rows.keys()].sort();
		};
		expect(await checked(6)).toEqual(['a', 'b', 'c']);
		// The nights of the 7th to the 9th had no check. The two hours before the last one are looked at again.
		expect(await checked(10)).toEqual(['b', 'c']);
		expect(await checked(11)).toEqual([]);
	});

	it('records a clean run without queueing anything', async () => {
		const { outbox, rows } = memoryOutbox();
		const result = await checkSearchIndex({
			outbox,
			now: () => new Date(0),
			...twoSides([product('a', 'live')], ['a']),
		});
		expect(result.requested).toBe(0);
		expect(rows.size).toBe(0);
	});

	it('finds what holding both sides whole finds, a page at a time', async () => {
		const now = new Date('2026-12-31T03:00:00Z');
		const products = Array.from({ length: 2_300 }, (_, at): ProductStanding => ({
			id: `prd_${(at * 7_919) % 100_003}`,
			status: at % 5 === 0 ? 'draft' : 'live',
			showOnShop: at % 13 !== 0,
			...(at % 17 ? { updatedAt: new Date(now.getTime() - (at % 200) * 3_600_000).toISOString() } : {}),
		}));
		// Some live products are missing from the index; some drafts, hidden and deleted ones are still in it.
		const indexed = [
			...products.filter((_, at) => at % 11).map((product) => product.id),
			...Array.from({ length: 40 }, (_, at) => `gone_${at}`),
		];
		const { outbox, rows } = memoryOutbox();
		const sides = twoSides(products, indexed);
		const before = heldWhole(products, indexed, now);
		await expect(checkSearchIndex({ outbox, now: () => now, ...sides })).resolves.toEqual(before.result);
		expect([...rows.keys()].sort()).toEqual(before.requested);
		expect(before.result.missing * before.result.extra * before.result.recent).toBeGreaterThan(0);
		expect(Math.max(...sides.pages)).toBeLessThanOrEqual(1_000);
	});

	it('asks search nothing about a page with no product on the shop', async () => {
		const { outbox } = memoryOutbox();
		const sides = twoSides([product('a', 'draft')], []);
		const indexedAmong = vi.fn(sides.indexedAmong);
		await checkSearchIndex({ outbox, now: () => new Date(0), ...sides, indexedAmong });
		expect(indexedAmong).not.toHaveBeenCalled();
	});
});

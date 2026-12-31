import type { Product } from '@saha-textile/contracts';

import type { ProductRepository, ProductStanding } from '../ports/catalog.repository';
import type {
	SearchCheckResult,
	SearchOutboxEntry,
	SearchOutboxKey,
	SearchOutboxRepository,
} from '../ports/search-outbox.repository';
import { isShownOnShop } from './product-visibility';

/** How many queued changes are taken at a time. */
export const SEARCH_OUTBOX_BATCH = 200;
/**
 * How many products a save sends to search itself, right after it. The rest of a large one (a sale over the whole shop)
 * waits for the worker, so that a copy of the API never builds the entries of thirty thousand products in one go.
 */
export const SEARCH_AT_ONCE = 200;
/**
 * How long one pass of the worker goes on while whole batches are waiting. It runs every 30 seconds: with one batch a
 * pass, a sale over thirty thousand products would take more than an hour to reach search. Shorter than those 30
 * seconds, so that the next pass seldom runs beside it.
 */
const DRAIN_MS = 20_000;
const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 30 * 60_000;
/** Products changed this recently are refreshed again by the nightly check: a day, and an overlap for a late start. */
const CHECK_OVERLAP_MS = 2 * 60 * 60_000;
const RECENT_MS = 24 * 60 * 60_000 + CHECK_OVERLAP_MS;
/** How many products the nightly check compares at once. */
const CHECK_BATCH = 500;

/** 30 s after the first failure, doubling each time, never more than 30 minutes. */
export function searchRetryDelayMs(attempts: number): number {
	return Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1), MAX_RETRY_MS);
}

export interface SearchSyncDeps {
	outbox: SearchOutboxRepository;
	/** The product as staff see it, or null (or undefined) when it no longer exists. */
	loadProduct(productId: string): Promise<Product | null | undefined>;
	/**
	 * Writes live products into search and removes the rest. With `copies` (several search copies), only into those,
	 * answering the copies that took the change; a throw means none did.
	 */
	apply(
		live: readonly Product[],
		removedIds: readonly string[],
		copies?: readonly string[],
	): Promise<readonly string[] | void>;
	/** The search copies by name, when there is more than one; each takes every change on its own. */
	copies?: readonly string[];
	now(): Date;
}

export interface SearchFlushResult {
	indexed: number;
	removed: number;
	/** Changes not taken by every copy they were sent to: they wait in the queue for those copies. */
	failed: number;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function split(deps: Pick<SearchSyncDeps, 'loadProduct'>, keys: readonly Pick<SearchOutboxKey, 'productId'>[]) {
	const live: Product[] = [];
	const removed: string[] = [];
	for (const { productId } of keys) {
		const product = await deps.loadProduct(productId);
		if (product && isShownOnShop(product)) live.push(product);
		else removed.push(productId);
	}
	return { live, removed };
}

/**
 * Sends these queued changes to search. On success they are marked done; on failure they stay
 * in the queue with a later retry time, and the save that caused them is never affected.
 *
 * With several copies (`deps.copies`), the changes go to `copies` (every copy unless named) and the
 * queue records the copies that took them; a change some copy missed waits for that copy alone.
 */
export async function flushSearchChanges(
	deps: SearchSyncDeps,
	entries: readonly SearchOutboxKey[],
	copies: readonly string[] | undefined = deps.copies,
): Promise<SearchFlushResult> {
	if (!entries.length) return { indexed: 0, removed: 0, failed: 0 };
	const { live, removed } = await split(deps, entries);
	let took: readonly string[] | void;
	try {
		took = copies ? await deps.apply(live, removed, copies) : await deps.apply(live, removed);
	} catch (error) {
		await deps.outbox.markFailed(entries, message(error), deps.now());
		return { indexed: 0, removed: 0, failed: entries.length };
	}
	if (!copies) {
		await deps.outbox.markDone(entries, deps.now());
		return { indexed: live.length, removed: removed.length, failed: 0 };
	}
	const taken = took ?? copies;
	await deps.outbox.markDone(entries, deps.now(), { took: taken, all: deps.copies ?? copies });
	const missed = copies.filter((copy) => !taken.includes(copy));
	if (!missed.length) return { indexed: live.length, removed: removed.length, failed: 0 };
	await deps.outbox.markFailed(entries, `search copies behind: ${missed.join(', ')}`, deps.now());
	return { indexed: live.length, removed: removed.length, failed: entries.length };
}

/** Queues these products and tries to send the first of them at once; the rest and what fails wait for the worker. */
export async function requestSearchSync(
	deps: SearchSyncDeps,
	productIds: readonly string[],
): Promise<SearchFlushResult> {
	const ids = [...new Set(productIds)];
	if (!ids.length) return { indexed: 0, removed: 0, failed: 0 };
	const at = deps.now();
	await deps.outbox.request(ids, at);
	return flushSearchChanges(
		deps,
		ids.slice(0, SEARCH_AT_ONCE).map((productId) => ({ productId, changedAt: at })),
	);
}

/**
 * One worker pass over the queue: the lists of large asks become rows first, then the changes go to search a batch at a
 * time, until none is left or the pass has run for `DRAIN_MS`. With several copies, each copy takes the changes it has
 * not taken yet, on its own, so a copy that is down never holds the others back.
 */
export async function drainSearchOutbox(deps: SearchSyncDeps, limit = SEARCH_OUTBOX_BATCH): Promise<SearchFlushResult> {
	const total: SearchFlushResult = { indexed: 0, removed: 0, failed: 0 };
	const until = deps.now().getTime() + DRAIN_MS;
	await deps.outbox.writeLists(deps.now);
	let waiting: ReadonlyArray<string | undefined> = deps.copies ?? [undefined];
	while (waiting.length && deps.now().getTime() < until) {
		const more: Array<string | undefined> = [];
		for (const copy of waiting) {
			const due: SearchOutboxEntry[] = await deps.outbox.due(deps.now(), limit, copy);
			const result = await flushSearchChanges(deps, due, copy === undefined ? undefined : [copy]);
			total.indexed += result.indexed;
			total.removed += result.removed;
			total.failed += result.failed;
			// A whole batch that went in: more may wait. After one that failed the next pass tries again.
			if (due.length === limit && !result.failed) more.push(copy);
		}
		waiting = more;
	}
	return total;
}

/**
 * Replays every change made since `since` into an index, for example one just built for a new
 * search version while the old release kept taking saves. It leaves the queue's own state alone,
 * and throws on failure so a release step can stop.
 */
export async function replaySearchChanges(
	deps: Pick<SearchSyncDeps, 'outbox' | 'loadProduct' | 'apply'>,
	since: Date,
	batch = SEARCH_OUTBOX_BATCH,
	copies?: readonly string[],
): Promise<number> {
	let replayed = 0;
	let after: string | undefined;
	for (;;) {
		const rows = await deps.outbox.changedSince(since, batch, after);
		if (!rows.length) return replayed;
		const { live, removed } = await split(deps, rows);
		if (copies) {
			const took = (await deps.apply(live, removed, copies)) ?? copies;
			const missed = copies.filter((copy) => !took.includes(copy));
			if (missed.length) throw new Error(`search copies did not take the replay: ${missed.join(', ')}`);
		} else await deps.apply(live, removed);
		replayed += rows.length;
		after = rows[rows.length - 1]?.productId;
		if (rows.length < batch) return replayed;
	}
}

export interface SearchCheckDeps {
	outbox: SearchOutboxRepository;
	products: Pick<ProductRepository, 'listStandings'>;
	/**
	 * Every document id in the search index, a page at a time. The pages asked for later must stay whole while documents
	 * of those already given leave the index: this check has them removed.
	 */
	indexedIds(): AsyncIterable<readonly string[]>;
	/** Those of these ids that the search index holds. */
	indexedAmong(ids: readonly string[]): Promise<readonly string[]>;
	now(): Date;
}

/**
 * The nightly safety net: compares the database with the search index, queues every
 * difference, and refreshes products changed since the last check that finished again, at
 * least the last day's: nights without one (search was down) leave nothing out. The worker
 * then repairs them like any other change.
 *
 * Both sides are read a page at a time and neither is ever held whole: first what the index holds and the shop does not,
 * then what the shop holds and the index does not.
 */
export async function checkSearchIndex(deps: SearchCheckDeps): Promise<SearchCheckResult> {
	const now = deps.now();
	const result = { checkedAt: now, live: 0, indexed: 0, missing: 0, extra: 0, recent: 0, requested: 0 };
	const last = await deps.outbox.lastCheck();
	const since = Math.min(now.getTime() - RECENT_MS, (last?.checkedAt ?? now).getTime() - CHECK_OVERLAP_MS);
	const isRecent = ({ updatedAt }: ProductStanding): boolean => !!updatedAt && Date.parse(updatedAt) >= since;
	const request = async (ids: readonly string[]): Promise<void> => {
		// The moment of asking, not of the start: a product saved meanwhile keeps its own later request.
		if (ids.length) await deps.outbox.request(ids, deps.now());
	};

	for await (const ids of deps.indexedIds()) {
		result.indexed += ids.length;
		const found = new Map((await deps.products.listStandings({ ids })).map((product) => [product.id, product]));
		const extra = ids.filter((id) => {
			const product = found.get(id);
			return !product || !isShownOnShop(product);
		});
		await request(extra);
		result.extra += extra.length;
		// One that changed lately is asked for below too, and counted there.
		result.requested += extra.filter((id) => {
			const product = found.get(id);
			return !product || !isRecent(product);
		}).length;
	}

	for (let after = ''; ;) {
		const products = await deps.products.listStandings({ after, limit: CHECK_BATCH });
		const last = products[products.length - 1];
		if (!last) break;
		after = last.id;
		const live = products.filter((product) => isShownOnShop(product)).map((product) => product.id);
		const indexed = new Set(live.length ? await deps.indexedAmong(live) : []);
		const missing = live.filter((id) => !indexed.has(id));
		const recent = products.filter(isRecent).map((product) => product.id);
		const wanted = [...new Set([...missing, ...recent])];
		await request(wanted);
		result.live += live.length;
		result.missing += missing.length;
		result.recent += recent.length;
		result.requested += wanted.length;
	}
	await deps.outbox.recordCheck(result);
	return result;
}

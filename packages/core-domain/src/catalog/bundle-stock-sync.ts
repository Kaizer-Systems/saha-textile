import type { StockMovedQueue } from '../ports/search-outbox.repository';
import { SEARCH_OUTBOX_BATCH } from './search-sync';

export interface BundleStockSyncDeps {
	queue: Pick<StockMovedQueue, 'stockMoved' | 'endStockMoved'>;
	/** Runs once in a pass that has something waiting, before the first set is worked out (today's sale prices). */
	prepare(): Promise<void>;
	/** Every set a stock change of this product reaches, by product id, those filled from a category it left included. */
	setsOf(productId: string, leftCategoryIds: readonly string[]): Promise<readonly string[]>;
	/** Works out one set's stock from its pieces as they are now and saves it. */
	refreshSet(setId: string): Promise<void>;
	/** Queues these sets' search entries. */
	queueSearch(setIds: readonly string[]): Promise<void>;
}

export interface BundleStockSyncResult {
	/** Products whose sets are now right. */
	pieces: number;
	/** Sets worked out again. */
	sets: number;
	/** Products that stay in the queue for the next pass, with why. */
	failed: Array<{ productId: string; error: string }>;
}

/**
 * One worker pass over the products whose stock moved: every set that holds one is worked out again from its pieces and
 * queued for search, then the product's request is ended. A set's stock is a copy of its pieces' stock and follows it by
 * this queue: the request is written in the transaction that moves the stock, so a move is never without one.
 *
 * Any number of passes, on any number of copies, end the same. A request is ended only after its sets are saved, and only
 * while no newer move replaced it, so a pass that stops half-way, or meets a move meanwhile, leaves the product for the
 * next one. A set is worked out once per batch: the batch's requests were read before it, so it counts all their moves. A
 * product whose sets cannot be worked out never holds up the others.
 */
export async function drainStockMoved(
	deps: BundleStockSyncDeps,
	batch = SEARCH_OUTBOX_BATCH,
): Promise<BundleStockSyncResult> {
	const result: BundleStockSyncResult = { pieces: 0, sets: 0, failed: [] };
	let after: string | undefined;
	for (;;) {
		const waiting = await deps.queue.stockMoved(batch, after);
		if (!waiting.length) return result;
		if (after === undefined) await deps.prepare();
		after = waiting[waiting.length - 1]?.productId;
		const done = new Set<string>();
		for (const entry of waiting) {
			try {
				const sets = await deps.setsOf(entry.productId, entry.leftCategoryIds);
				for (const setId of sets) {
					if (done.has(setId)) continue;
					await deps.refreshSet(setId);
					done.add(setId);
				}
				await deps.queueSearch(sets);
				await deps.queue.endStockMoved(entry);
				result.pieces += 1;
			} catch (error) {
				result.failed.push({
					productId: entry.productId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		result.sets += done.size;
	}
}

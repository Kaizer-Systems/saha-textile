import type { TransactionContext } from './transaction-manager.port';

/**
 * The search change queue (outbox). Every product change asks for that product's search entry
 * to be refreshed; the row stays until the search engine has taken the change, so nothing is
 * lost while search is down. One row per product: a newer change replaces an older request.
 *
 * With several search copies (owner pick R2-D a), every copy takes every change: the row records
 * which copies took the change it holds, and it is done only once all of them have.
 */
export interface SearchOutboxEntry {
	productId: string;
	/** When the latest change was asked for. A row is done only if this has not moved since. */
	changedAt: Date;
	attempts: number;
	nextAttemptAt: Date;
	lastError: string | null;
	/** Set once every search copy took the change; kept a while so a new index can replay it. */
	doneAt: Date | null;
	/** The search copies (by name) that took this change; empty with one copy until it is done. */
	copiesDone: readonly string[];
}

/** How far one search copy is behind the queue. */
export interface SearchCopyLag {
	/** Changes this copy has not taken yet, those of large asks still in their lists included. */
	waiting: number;
	/** When the oldest of them was asked for; null when the copy is in step. */
	oldestWaitingAt: Date | null;
}

/** Which copies took a change, and every copy there is, for recording a change taken by some of them. */
export interface SearchCopiesTaken {
	took: readonly string[];
	all: readonly string[];
}

export type SearchOutboxKey = Pick<SearchOutboxEntry, 'productId' | 'changedAt'>;

export interface SearchOutboxStats {
	/** Changes not yet in search, those of large asks still in their lists included. */
	waiting: number;
	/** Of those, how many have failed at least once. */
	failing: number;
	oldestWaitingAt: Date | null;
}

/** One run of the nightly comparison between the database and the search index. */
export interface SearchCheckResult {
	checkedAt: Date;
	/** Live products in the database. */
	live: number;
	/** Documents in the search index. */
	indexed: number;
	/** Live products missing from search. */
	missing: number;
	/** Documents in search for products that are no longer live. */
	extra: number;
	/** Products changed since the last check, at least the last day's, refreshed again as a safety net. */
	recent: number;
	/** Products put back in the queue by this check. */
	requested: number;
}

export interface SearchOutboxRepository {
	/**
	 * Asks for these products' search entries to be refreshed, as of `at`. In the step of a change it is saved with it.
	 *
	 * A small ask writes the products' own rows. A large one (a sale over the whole shop) writes the list of their ids
	 * alone, in rows of its own that nobody else touches, and `writeLists` turns it into the products' rows afterwards:
	 * every order placed writes the rows of its products in its own step, and would otherwise wait for the large step, or
	 * make it start again and again.
	 */
	request(productIds: readonly string[], at: Date): Promise<void>;
	/**
	 * Turns the lists of large asks into the products' rows, outside any step and a part at a time, and takes each list
	 * away once all of its rows are written. Safe to run again after a stop, and on two servers at once. Answers how many
	 * products the lists named.
	 */
	writeLists(now: () => Date): Promise<number>;
	/** Waiting rows whose next attempt is due, oldest change first; with `copy`, only those that copy has not taken. */
	due(now: Date, limit: number, copy?: string): Promise<SearchOutboxEntry[]>;
	/** Rows changed at or after `since`, done or not, ordered by product id after `afterProductId`. */
	changedSince(since: Date, limit: number, afterProductId?: string): Promise<SearchOutboxEntry[]>;
	/**
	 * Marks rows done, but only those whose `changedAt` still matches (a newer change stays waiting). With `copies`,
	 * records which copies took the change and marks a row done only once every copy has.
	 */
	markDone(entries: readonly SearchOutboxKey[], at: Date, copies?: SearchCopiesTaken): Promise<void>;
	/** How far each of these copies is behind: the waiting changes it has not taken. */
	copyLag(copies: readonly string[]): Promise<Record<string, SearchCopyLag>>;
	/**
	 * A copy rebuilt from the database as of `before` has every change asked for before then: it is recorded as
	 * taking them, and rows every copy has now taken are done.
	 */
	markCopyRebuilt(copy: string, before: Date, all: readonly string[], at: Date): Promise<void>;
	/** Marks done the waiting rows every one of these copies has taken (a copy removed from the list no longer counts). */
	settleCopies(all: readonly string[], at: Date): Promise<number>;
	/** Counts a failed attempt and sets when to try again. */
	markFailed(entries: readonly SearchOutboxKey[], error: string, now: Date): Promise<void>;
	stats(): Promise<SearchOutboxStats>;
	recordCheck(result: SearchCheckResult): Promise<void>;
	lastCheck(): Promise<SearchCheckResult | null>;
}

/**
 * A product whose stock moved and whose sets wait to be worked out again; `mark` names its latest move, and
 * `leftCategoryIds` the categories it has left since its sets were last worked out.
 */
export interface StockMovedEntry {
	productId: string;
	mark: string;
	leftCategoryIds: readonly string[];
}

/**
 * The search change queue's second question: which products' stock moved, for the sets (bundles) that hold them. It is
 * kept on the product's own row beside the search request, with a mark of its own, so a save that sends the product to
 * search at once never ends it.
 */
export interface StockMovedQueue {
	/**
	 * These products' stock moved, or their price or status changed what a set can make: their own search entries, and
	 * the stock of every set holding one, are to be refreshed. Written in the transaction of `context` (or the one running), so the move and the request commit or
	 * fail together; outside one, call it right after the stock write.
	 *
	 * `leftCategoryIds`: the categories these products leave with it. The sets filled from them no longer hold the
	 * products, so they are kept on the request and looked up when it is worked, after the leaving is final: a set saved
	 * at the same moment is then found, or read the products as already gone.
	 */
	requestStockMoved(
		productIds: readonly string[],
		at: Date,
		context?: TransactionContext,
		leftCategoryIds?: readonly string[],
	): Promise<void>;
	/** Products whose sets wait, ordered by product id after `afterProductId`. */
	stockMoved(limit: number, afterProductId?: string): Promise<StockMovedEntry[]>;
	/** Ends a request with the left categories it named, unless a newer move replaced it meanwhile: that keeps them all. */
	endStockMoved(entry: StockMovedEntry): Promise<void>;
}

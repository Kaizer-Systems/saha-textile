import type { Product } from '@saha-textile/contracts';
import {
	isShownOnShop,
	SEARCH_STOP_WORDS,
	SearchUnavailableError,
	type Paginated,
	type SearchCopyLag,
	type SearchEntry,
	type SearchPort,
	type SearchQuery,
} from '@saha-textile/core-domain';

import { SignalledValue } from '../infra/cluster/change-signals';
import { listingDocument } from './listing-document';
import { SEARCH_INDEX_VERSION, versionedIndex } from './search-index-version';

/** A hung index must not hold a page open. */
const REQUEST_TIMEOUT_MS = 2000;
/** A rebuild has nobody waiting for it, and one page not taken would end it. */
const BUILD_TIMEOUT_MS = 30_000;
/**
 * A copy's status is read for `/health/ready`, which the servers' watchers and each server's scaler wait 2 seconds for:
 * a copy on a frozen server that used all of them made every healthy server look unwell too.
 */
const STATUS_TIMEOUT_MS = 1000;
/**
 * Indexing runs in the background on Meilisearch. A wait ends on success, on a failed task, or
 * when the engine reports no progress for this long; never on a stopwatch, because a large
 * catalogue legitimately takes minutes.
 */
const STALL_MS = 60_000;
const TASK_POLL_MS = 100;
const TASK_POLL_MAX_MS = 1000;
const BATCH = 500;
/**
 * A copy whose oldest change still waiting is older than this is behind: the worker drains the queue every 30
 * seconds and a save writes at once, so a copy in step never lags longer.
 */
export const SEARCH_COPY_LAG_GRACE_MS = 60_000;
/** How long a copy keeps its view of which copies are in step before it looks again. */
export const SEARCH_COPY_STANDING_MAX_AGE_MS = 15_000;

/** For callers that only write to the index and never turn search hits into products. */
export const noProductsLoaded = async (): Promise<Product[]> => [];

/** A missing index or document. Still "unavailable" to every caller that does not ask. */
class SearchNotFoundError extends SearchUnavailableError {}

/** Whether the index this release reads has been completely built. */
export type SearchBuildState = 'ready' | 'missing';

/** One copy's index: built for this search version, not built, or the copy does not answer. */
export type SearchCopyState = SearchBuildState | 'down';

/** What the index remembers about its own build. */
export interface SearchBuildRecord {
	/** When the build began; changes saved from then on are replayed into it. */
	startedAt: string;
	/** The last replay of queued changes into this index. */
	caughtUpAt: string | null;
}

const PAGE = 1000;

/** The HTTP side of the index, shared by search and listings. */
export interface MeilisearchClient {
	readonly index: string;
	multiSearch<T>(queries: readonly Record<string, unknown>[]): Promise<T[]>;
}

/** How far each copy is behind the search change queue, by copy name. */
export type SearchCopyLagSource = (copies: readonly string[]) => Promise<Record<string, SearchCopyLag>>;

type Task = { taskUid: number };

/** The search copies a change or a setting reached, and those it did not, with why. */
interface CopyOutcome {
	took: string[];
	failed: Array<{ name: string; error: unknown }>;
}

/** A copy's name: its address as configured, without a trailing slash. */
export const searchCopyName = (host: string): string => host.replace(/\/+$/, '');

/** One Meilisearch copy: its address, the key the API uses on it, and what this process last applied to it. */
class MeilisearchCopy {
	/**
	 * The language list this process last applied the index's settings for here; null until it has. Only spares a
	 * repeat of the same settings: applying them again is harmless, and what they carry is read fresh each time.
	 */
	settingsFor: string | null = null;

	constructor(
		readonly name: string,
		private readonly apiKey: string | undefined,
	) {}

	async send<T>(path: string, method: string, body?: unknown, withinMs = REQUEST_TIMEOUT_MS): Promise<T> {
		let response: Response;
		try {
			response = await fetch(`${this.name}${path}`, {
				method,
				headers: {
					'content-type': 'application/json',
					...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(withinMs),
			});
		} catch {
			throw new SearchUnavailableError('Search is unavailable');
		}
		if (response.status === 404) throw new SearchNotFoundError('Not in the search index');
		if (!response.ok) throw new SearchUnavailableError('Search is unavailable');
		if (response.status === 204) return {} as T;
		return (await response.json()) as T;
	}

	/**
	 * Waits for a task by the engine's own progress: finished tasks and the running batch's
	 * percentage. It fails at once on a failed task and after `STALL_MS` without any movement.
	 */
	async waitFor(taskUid: number): Promise<void> {
		let lastMove = Date.now();
		let lastSeen = '';
		let pause = TASK_POLL_MS;
		for (;;) {
			const task = await this.send<{
				status?: string;
				indexUid?: string | null;
				error?: { message?: string } | null;
			}>(`/tasks/${taskUid}`, 'GET');
			if (task.status === 'succeeded') return;
			if (task.status === 'failed' || task.status === 'canceled') {
				const reason = task.error?.message ? `: ${task.error.message}` : '';
				throw new SearchUnavailableError(
					`The search index did not finish updating (task ${task.status}${reason})`,
				);
			}
			const seen = `${task.status ?? ''}|${await this.progress(task.indexUid ?? null)}`;
			if (seen !== lastSeen) {
				lastSeen = seen;
				lastMove = Date.now();
			} else if (Date.now() - lastMove > STALL_MS) {
				throw new SearchUnavailableError(
					'The search index did not finish updating: no progress for 60 seconds',
				);
			}
			await new Promise((done) => setTimeout(done, pause));
			pause = Math.min(TASK_POLL_MAX_MS, pause * 2);
		}
	}

	/** A fingerprint that changes whenever the engine moves: the newest finished task and the running batch's percentage. */
	private async progress(indexUid: string | null): Promise<string> {
		const scope = indexUid ? `&indexUids=${encodeURIComponent(indexUid)}` : '';
		const done = await this.send<{ results?: Array<{ uid?: number }> }>(
			`/tasks?statuses=succeeded,failed,canceled&limit=1${scope}`,
			'GET',
		);
		const running = await this.send<{ results?: Array<{ progress?: { percentage?: number } | null }> }>(
			'/batches?statuses=processing&limit=1',
			'GET',
		);
		return `${done.results?.[0]?.uid ?? ''}|${running.results?.[0]?.progress?.percentage ?? ''}`;
	}
}

/**
 * Meilisearch behind `SearchPort`. Prices shown to a shopper are loaded from Mongo after the ids
 * come back; the index holds what filtering and sorting need. A down index throws
 * `SearchUnavailableError` and never falls through to a Mongo text query.
 *
 * Several copies (owner pick R2-D a, `MEILISEARCH_HOSTS`): each holds the full index. Every write and every setting
 * goes to every copy, and each copy's progress through the search change queue is recorded on its own. Searches and
 * listings ask the copies in step with the latest change first, in the configured order (the layout lists this
 * server's own copy first), then any other copy that answers. A copy that falls behind or loses its index is rebuilt
 * from MongoDB by the worker. With one address everything works exactly as with one copy.
 */
export class MeilisearchSearch implements SearchPort, MeilisearchClient {
	readonly copies: readonly MeilisearchCopy[];
	private readonly locales: () => readonly string[];
	/** The index this code reads: the configured name plus the search version, e.g. `products_v1`. */
	readonly index: string;
	/** Records which versions finished building, so a release can skip a rebuild it does not need. */
	private readonly builds: string;
	/** The copies, best first, looked at again every few seconds; none with a single copy. */
	private readonly standing: SignalledValue<readonly string[]> | null;

	constructor(
		hosts: string | readonly string[] | undefined,
		apiKey: string | undefined,
		private readonly loadProducts: (ids: readonly string[]) => Promise<Product[]>,
		private readonly baseIndex: string,
		/**
		 * The languages each document carries a sortable title for: every added language, drafts
		 * included, so a language the shop switches on later sorts without a rebuild. A function,
		 * because Settings › Languages changes the list while the process runs.
		 */
		locales: readonly string[] | (() => readonly string[]),
		/**
		 * The admin's search words as synonyms, read from MongoDB each time the settings are applied (N-10), so a copy
		 * applying settings for a new language never sends an older list back. The API, the worker and the
		 * search release step all give it; without it, settings are applied without synonyms and the index keeps the
		 * ones it has.
		 */
		private readonly synonymsNow?: () => Promise<Readonly<Record<string, readonly string[]>>>,
		/** How far each copy is behind the queue, from MongoDB; absent where nothing searches (the worker). */
		private readonly lagOf?: SearchCopyLagSource,
	) {
		const list = typeof hosts === 'string' ? [hosts] : (hosts ?? []);
		const names = [...new Set(list.map(searchCopyName).filter(Boolean))];
		this.copies = names.map((name) => new MeilisearchCopy(name, apiKey));
		this.locales = typeof locales === 'function' ? locales : () => locales;
		this.index = versionedIndex(baseIndex);
		this.builds = `${baseIndex}_builds`;
		this.standing =
			this.copies.length > 1 ? new SignalledValue(() => this.rank(), SEARCH_COPY_STANDING_MAX_AGE_MS) : null;
	}

	/** Every copy's name, in the configured order. */
	get copyNames(): string[] {
		return this.copies.map((copy) => copy.name);
	}

	async indexProduct(entry: SearchEntry): Promise<void> {
		await this.indexProducts([entry]);
	}

	/** Writes to every copy; refused unless every copy took it (the change then waits in the queue for the others). */
	async indexProducts(entries: readonly SearchEntry[]): Promise<void> {
		if (!entries.length) return;
		this.everyCopy(
			await this.onCopies(undefined, async (copy) => {
				await this.ensureSettings(copy);
				for (const documents of this.batches(entries))
					await copy.send(`/indexes/${this.index}/documents`, 'POST', documents);
			}),
		);
	}

	/** Query-time only: no document is rewritten, so this is quick at any catalogue size. */
	async updateSynonyms(
		synonyms: Readonly<Record<string, readonly string[]>>,
		copies?: readonly string[],
	): Promise<void> {
		this.everyCopy(
			await this.onCopies(copies, async (copy) => {
				await this.ensureSettings(copy);
				const task = await copy.send<Task>(`/indexes/${this.index}/settings/synonyms`, 'PUT', synonyms);
				await copy.waitFor(task.taskUid);
			}),
		);
	}

	/**
	 * `ready` when every copy that answers has this version's index and its build recorded as complete; a release
	 * whose search version is unchanged then skips the rebuild. `missing` when some copy that answers lacks it.
	 * Refused when no copy answers.
	 */
	async buildState(): Promise<SearchBuildState> {
		const states = Object.values(await this.copyStates());
		if (states.every((state) => state === 'down')) throw new SearchUnavailableError('Search is unavailable');
		return states.includes('missing') ? 'missing' : 'ready';
	}

	/** Each copy's state, by name. */
	async copyStates(): Promise<Record<string, SearchCopyState>> {
		if (!this.copies.length) throw new SearchUnavailableError('Search is not configured');
		const states = await Promise.all(this.copies.map((copy) => this.stateOf(copy)));
		return Object.fromEntries(this.copies.map((copy, index) => [copy.name, states[index] as SearchCopyState]));
	}

	/** Cheap work for a release that keeps the search version: settings only, no documents. Answers the copies done. */
	async applyCurrentSettings(copies?: readonly string[]): Promise<string[]> {
		return this.someCopy(
			await this.onCopies(copies, async (copy) => {
				await this.applySettings(copy, this.index);
				copy.settingsFor = this.locales().join(',');
			}),
		);
	}

	/**
	 * Builds this version's index on each copy named (every copy unless named), beside any copy of it, and swaps them,
	 * so shoppers never see an empty or half-filled list. The products come a page at a time, each product once, and
	 * only the page at hand is held. Applying settings creates an index that does not exist yet, and the swap needs both
	 * to exist. A copy that misses a page, and every copy when the pages break off, keeps the index it had. The build is
	 * recorded as complete only after the swap, and versions older than the previous one are removed: the previous one
	 * stays for a rollback. Answers the copies built; refused when none was.
	 */
	async rebuildCopies(
		pages: AsyncIterable<readonly SearchEntry[]> | Iterable<readonly SearchEntry[]>,
		copies?: readonly string[],
	): Promise<string[]> {
		// Before the first page is read: whatever is saved from now on is replayed, on a page already read or not.
		const startedAt = new Date().toISOString();
		const next = `${this.index}_next`;
		const newest = new Map<string, number>();
		let building = this.someCopy(
			await this.onCopies(copies, async (copy) => {
				await this.applySettings(copy, this.index);
				await this.applySettings(copy, next);
				copy.settingsFor = this.locales().join(',');
				newest.set(copy.name, (await copy.send<Task>(`/indexes/${next}/documents`, 'DELETE')).taskUid);
			}),
		);
		let documents = 0;
		for await (const entries of pages) {
			for (const batch of this.batches(entries)) {
				building = this.someCopy(
					await this.onCopies(building, async (copy) => {
						const path = `/indexes/${next}/documents`;
						newest.set(copy.name, (await copy.send<Task>(path, 'POST', batch, BUILD_TIMEOUT_MS)).taskUid);
					}),
				);
				documents += batch.length;
			}
		}
		return this.someCopy(
			await this.onCopies(building, async (copy) => {
				await copy.waitFor(newest.get(copy.name) as number);
				await this.takeOver(copy, next, { startedAt, documents });
			}),
		);
	}

	/** Builds this version's index on every copy from a list at hand; refused when no copy was built. */
	async replaceIndex(entries: readonly SearchEntry[]): Promise<void> {
		await this.rebuildCopies([entries]);
	}

	/** Puts a copy's finished build in the place of the index in use, and records it. */
	private async takeOver(
		copy: MeilisearchCopy,
		next: string,
		built: { startedAt: string; documents: number },
	): Promise<void> {
		// Meilisearch answers for a page before it writes it, and another build of the same copy would empty this one.
		const held = await this.documentsIn(copy, next);
		if (held !== built.documents)
			throw new SearchUnavailableError(
				`The new search index holds ${held} of ${built.documents} products; the one in use stays`,
			);
		const swap = await copy.send<Task>('/swap-indexes', 'POST', [{ indexes: [this.index, next] }]);
		await copy.waitFor(swap.taskUid);
		// A search word saved during the build went to the index that has just left: MongoDB has it.
		await this.applySettings(copy, this.index);
		const removal = await copy.send<Task>(`/indexes/${next}`, 'DELETE');
		await copy.waitFor(removal.taskUid);
		const record = await copy.send<Task>(`/indexes/${this.builds}/documents?primaryKey=id`, 'POST', [
			{
				id: `v${SEARCH_INDEX_VERSION}`,
				status: 'complete',
				...built,
				caughtUpAt: null,
				builtAt: new Date().toISOString(),
			},
		]);
		await copy.waitFor(record.taskUid);
		await this.removeOldVersions(copy);
	}

	/** How many documents an index of this copy holds. */
	private async documentsIn(copy: MeilisearchCopy, index: string): Promise<number> {
		return (await copy.send<{ total: number }>(`/indexes/${index}/documents?fields=id&limit=1`, 'GET')).total;
	}

	/** A copy's build record for this version (the first copy unless named), or null when never recorded. */
	async buildRecord(copyName?: string): Promise<SearchBuildRecord | null> {
		const copy = this.copyNamed(copyName);
		try {
			const row = await copy.send<{ startedAt?: string; caughtUpAt?: string | null }>(
				`/indexes/${this.builds}/documents/v${SEARCH_INDEX_VERSION}`,
				'GET',
			);
			return row.startedAt ? { startedAt: row.startedAt, caughtUpAt: row.caughtUpAt ?? null } : null;
		} catch (error) {
			if (error instanceof SearchNotFoundError) return null;
			throw error;
		}
	}

	/** Notes that queued changes up to `at` are now in these copies (every copy unless named). */
	async recordCatchUp(at: Date, copies?: readonly string[]): Promise<void> {
		this.everyCopy(
			await this.onCopies(copies, async (copy) => {
				const task = await copy.send<Task>(`/indexes/${this.builds}/documents?primaryKey=id`, 'PUT', [
					{ id: `v${SEARCH_INDEX_VERSION}`, caughtUpAt: at.toISOString() },
				]);
				await copy.waitFor(task.taskUid);
			}),
		);
	}

	/**
	 * Every document id in a copy's index (the first copy unless named), a page at a time, for the nightly comparison
	 * with the database. From the last page to the first: a document removed from a page already given moves none of
	 * those still to come.
	 */
	async *indexedIds(copyName?: string): AsyncGenerator<string[]> {
		const copy = this.copyNamed(copyName);
		for (let end = await this.documentsIn(copy, this.index); end > 0; end -= PAGE) {
			const offset = Math.max(0, end - PAGE);
			const page = await copy.send<{ results: Array<{ id: string }> }>(
				`/indexes/${this.index}/documents?fields=id&limit=${end - offset}&offset=${offset}`,
				'GET',
			);
			yield page.results.map((row) => row.id);
		}
	}

	/** Those of these ids that a copy's index holds (the first copy unless named). */
	async indexedAmong(ids: readonly string[], copyName?: string): Promise<string[]> {
		const found = await this.copyNamed(copyName).send<{ results: Array<{ id: string }> }>(
			`/indexes/${this.index}/documents/fetch`,
			'POST',
			{ ids, fields: ['id'], limit: ids.length },
		);
		return found.results.map((row) => row.id);
	}

	/**
	 * Writes live products and removes the rest in each copy named (every copy unless named), waiting until each has
	 * taken them. Answers the copies that took them; refused when none did.
	 */
	async applyChanges(
		entries: readonly SearchEntry[],
		removedIds: readonly string[],
		copies?: readonly string[],
	): Promise<string[]> {
		return this.someCopy(
			await this.onCopies(copies, async (copy) => {
				await this.ensureSettings(copy);
				let last: number | null = null;
				for (const documents of this.batches(entries))
					last = (await copy.send<Task>(`/indexes/${this.index}/documents`, 'POST', documents)).taskUid;
				if (removedIds.length) {
					last = (await copy.send<Task>(`/indexes/${this.index}/documents/delete-batch`, 'POST', removedIds))
						.taskUid;
				}
				if (last !== null) await copy.waitFor(last);
			}),
		);
	}

	/** Deletes versions older than the previous one, and any half-built copy left by a failed run. */
	private async removeOldVersions(copy: MeilisearchCopy): Promise<void> {
		const listed = await copy.send<{ results?: Array<{ uid?: string }> }>('/indexes?limit=1000', 'GET');
		const pattern = new RegExp(`^${this.baseIndex.replace(/[-]/g, '\\-')}_v(\\d+)(_next)?$`);
		for (const { uid } of listed.results ?? []) {
			const match = uid ? pattern.exec(uid) : null;
			if (!match || !uid) continue;
			const version = Number(match[1]);
			const halfBuilt = !!match[2] && version !== SEARCH_INDEX_VERSION;
			if (version < SEARCH_INDEX_VERSION - 1 || halfBuilt) {
				const task = await copy.send<Task>(`/indexes/${uid}`, 'DELETE');
				await copy.waitFor(task.taskUid);
			}
		}
	}

	/** For the readiness probe. An authenticated read, so it proves the key as well as the address. */
	async indexStatus(): Promise<{ up: boolean; detail: string }> {
		if (!this.copies.length) return { up: false, detail: 'not configured' };
		const answers = await Promise.all(
			this.copies.map((copy) =>
				copy.send(`/indexes/${this.index}`, 'GET', undefined, STATUS_TIMEOUT_MS).then(
					() => true,
					() => false,
				),
			),
		);
		const ready = answers.filter(Boolean).length;
		if (this.copies.length === 1) {
			return ready ? { up: true, detail: 'index ready' } : { up: false, detail: 'unavailable or index missing' };
		}
		return { up: ready > 0, detail: `${ready} of ${this.copies.length} search copies ready` };
	}

	async removeProduct(productId: string): Promise<void> {
		this.everyCopy(
			await this.onCopies(undefined, (copy) =>
				copy.send(`/indexes/${this.index}/documents/${encodeURIComponent(productId)}`, 'DELETE'),
			),
		);
	}

	async multiSearch<T>(queries: readonly Record<string, unknown>[]): Promise<T[]> {
		return this.read(async (copy) => {
			const body = await copy.send<{ results?: T[] }>('/multi-search', 'POST', { queries });
			return body.results ?? [];
		});
	}

	async search(query: SearchQuery): Promise<Paginated<Product>> {
		const page = query.page && query.page > 0 ? query.page : 1;
		const pageSize = query.pageSize && query.pageSize > 0 ? query.pageSize : 24;
		const body = await this.read(async (copy) => {
			// The request sorts by `rankFirst`, which the index refuses until its settings allow it.
			await this.ensureSettings(copy);
			return copy.send<{ hits?: Array<{ id?: string }>; estimatedTotalHits?: number }>(
				`/indexes/${this.index}/search`,
				'POST',
				{
					q: query.q,
					offset: (page - 1) * pageSize,
					limit: pageSize,
					// Storefront settings' "show first" categories lead when the words fit equally.
					sort: ['rankFirst:asc'],
					...(query.categoryId ? { filter: `categoryIds = ${JSON.stringify(query.categoryId)}` } : {}),
				},
			);
		});
		const ids = (body.hits ?? []).map((hit) => hit.id).filter((id): id is string => !!id);
		const found = await this.loadProducts(ids);
		const byId = new Map(found.map((product) => [product.id, product]));
		return {
			items: ids.flatMap((id) => {
				const product = byId.get(id);
				return product && isShownOnShop(product) ? [product] : [];
			}),
			total: body.estimatedTotalHits ?? ids.length,
			page,
			pageSize,
		};
	}

	/**
	 * A read from the best copy that answers: the copies in step first, then the others. A copy that does not answer
	 * is skipped for this read and the view of the copies is looked at again.
	 */
	private async read<T>(work: (copy: MeilisearchCopy) => Promise<T>): Promise<T> {
		let last: unknown = new SearchUnavailableError('Search is not configured');
		for (const copy of await this.order()) {
			try {
				return await work(copy);
			} catch (error) {
				if (!(error instanceof SearchUnavailableError)) throw error;
				last = error;
				this.standing?.invalidate();
			}
		}
		throw last;
	}

	/** The copies to ask, best first; the configured order while the view of them cannot be read. */
	private async order(): Promise<MeilisearchCopy[]> {
		if (!this.standing) return [...this.copies];
		const names = await this.standing.get();
		return names.map((name) => this.copyNamed(name));
	}

	/**
	 * Ranks the copies: built and in step with the queue first, then built but behind (least behind first), then a
	 * copy without this version's index, then one that does not answer; the configured order breaks ties.
	 */
	private async rank(): Promise<string[]> {
		const none: Record<string, SearchCopyLag> = {};
		const lag = await (this.lagOf?.(this.copyNames) ?? Promise.resolve(none)).catch(() => none);
		const now = Date.now();
		const scored = await Promise.all(
			this.copies.map(async (copy, position) => {
				const state = await this.stateOf(copy);
				const since = lag[copy.name]?.oldestWaitingAt;
				const behindMs = since ? Math.max(0, now - since.getTime()) : 0;
				const tier =
					state === 'down' ? 3 : state === 'missing' ? 2 : behindMs > SEARCH_COPY_LAG_GRACE_MS ? 1 : 0;
				return { name: copy.name, tier, behindMs: tier === 1 ? behindMs : 0, position };
			}),
		);
		return scored
			.sort((a, b) => a.tier - b.tier || a.behindMs - b.behindMs || a.position - b.position)
			.map((row) => row.name);
	}

	private async stateOf(copy: MeilisearchCopy): Promise<SearchCopyState> {
		return (await this.inspect(copy)).state;
	}

	/**
	 * What each copy without this version's build lacks, for a release check that has to say where and why: the
	 * index, the build record, or a finished one. Named by copy when there are several.
	 */
	async whyNotBuilt(): Promise<string[]> {
		const found = await Promise.all(this.copies.map((copy) => this.inspect(copy)));
		return found.flatMap(({ state, lacks }, at) =>
			state === 'missing' ? [this.copies.length > 1 ? `${lacks} on ${this.copies[at]?.name}` : lacks] : [],
		);
	}

	private async inspect(copy: MeilisearchCopy): Promise<{ state: SearchCopyState; lacks: string }> {
		let lacks = `no index ${this.index}`;
		try {
			await copy.send(`/indexes/${this.index}`, 'GET');
			lacks = 'no build record';
			const record = await copy.send<{ status?: string }>(
				`/indexes/${this.builds}/documents/v${SEARCH_INDEX_VERSION}`,
				'GET',
			);
			if (record.status === 'complete') return { state: 'ready', lacks: '' };
			return { state: 'missing', lacks: `a build record that says ${record.status ?? 'nothing'}` };
		} catch (error) {
			return { state: error instanceof SearchNotFoundError ? 'missing' : 'down', lacks };
		}
	}

	private copyNamed(name?: string): MeilisearchCopy {
		const copy = name === undefined ? this.copies[0] : this.copies.find((each) => each.name === name);
		if (!copy) throw new SearchUnavailableError(name ? `No search copy at ${name}` : 'Search is not configured');
		return copy;
	}

	/** Runs `work` on each copy named (every copy unless named), at once, and says which took it. */
	private async onCopies(names: readonly string[] | undefined, work: (copy: MeilisearchCopy) => Promise<unknown>) {
		if (!this.copies.length) throw new SearchUnavailableError('Search is not configured');
		const targets = names ? names.map((name) => this.copyNamed(name)) : this.copies;
		const settled = await Promise.allSettled(targets.map((copy) => work(copy)));
		const outcome: CopyOutcome = { took: [], failed: [] };
		settled.forEach((result, index) => {
			const name = (targets[index] as MeilisearchCopy).name;
			if (result.status === 'fulfilled') outcome.took.push(name);
			else outcome.failed.push({ name, error: result.reason });
		});
		return outcome;
	}

	/** Refuses unless every copy took the work, with the first refusal. */
	private everyCopy(outcome: CopyOutcome): void {
		const [first] = outcome.failed;
		if (first) throw first.error;
	}

	/** The copies that took the work; refused (with the first refusal) when none did. */
	private someCopy(outcome: CopyOutcome): string[] {
		const [first] = outcome.failed;
		if (!outcome.took.length && first) throw first.error;
		return outcome.took;
	}

	/** The products' documents, each batch made when it is asked for. */
	private *batches(entries: readonly SearchEntry[]): Generator<Record<string, unknown>[]> {
		for (let start = 0; start < entries.length; start += BATCH)
			yield entries.slice(start, start + BATCH).map((entry) => listingDocument(entry, this.locales()));
	}

	private async ensureSettings(copy: MeilisearchCopy): Promise<void> {
		// Applied again when a language is added or removed, so its sortable title exists.
		if (copy.settingsFor === this.locales().join(',')) return;
		await this.applySettings(copy, this.index);
		copy.settingsFor = this.locales().join(',');
	}

	private async applySettings(copy: MeilisearchCopy, index: string): Promise<void> {
		const synonyms = await this.synonymsNow?.();
		const task = await copy.send<Task>(`/indexes/${index}/settings`, 'PATCH', {
			// Order is rank: the name, then the admin's search words, then the facts, then the description.
			searchableAttributes: ['words', 'searchTerms', 'facts', 'description'],
			// A word in the title beats the same word further down, before closeness is weighed.
			// `sort` sits after typos so a search's "show first" order applies only among equal fits;
			// a listing has no words, so its own sort is untouched.
			rankingRules: ['words', 'typo', 'sort', 'attribute', 'proximity', 'exactness'],
			displayedAttributes: ['id'],
			filterableAttributes: ['categoryIds', 'terms', 'filterCodes', 'facetValues', 'minINR', 'maxINR', 'rating'],
			sortableAttributes: [
				'idOrder',
				'createdOrder',
				'minINR',
				'percentOff',
				'rankFirst',
				...this.locales().map((locale) => `titleOrder.${locale}`),
			],
			// Left out without a store to read them from, so a worker's product save never wipes the admin's list.
			...(synonyms ? { synonyms } : {}),
			stopWords: [...SEARCH_STOP_WORDS],
			// Weave names are short, so a typo in a four-letter word still has to find it.
			typoTolerance: { minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 } },
			searchCutoffMs: 150,
			faceting: { maxValuesPerFacet: 10_000, sortFacetValuesBy: { '*': 'alpha' } },
			pagination: { maxTotalHits: 1_000_000 },
		});
		await copy.waitFor(task.taskUid);
	}
}

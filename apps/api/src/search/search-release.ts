import {
	MongoAttributeDefinitionRepository,
	MongoCategoryRepository,
	MongoLanguageRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSearchOutboxRepository,
	MongoSearchTermRepository,
	MongoShopEventRepository,
	MongoSiteSettingsRepository,
	lastBuiltSearchVersion,
	recordSearchVersionBuilt,
} from '@saha-textile/adapters-db-mongo';
import { StorefrontSearchSettings, type Product } from '@saha-textile/contracts';
import {
	SearchUnavailableError,
	checkSearchIndex,
	drainSearchOutbox,
	isShownOnShop,
	replaySearchChanges,
	searchVocabulary,
	valueSearchWords,
	type ReleaseStep,
	type SearchCheckResult,
	type SearchCopyLag,
	type SearchEntry,
	type SearchFlushResult,
	type SearchSyncDeps,
} from '@saha-textile/core-domain';

import { loadConfig } from '../config/app-config';
import { SaleAwareVariantRepository } from '../events/sale-aware-variant.repository';
import { publishedSales } from '../events/sale-price-book';
import { LanguageStore } from '../languages/language-store';
import { MeilisearchSearch, noProductsLoaded } from './meilisearch-search';
import { storedSynonyms } from './stored-synonyms';
import { SEARCH_INDEX_VERSION } from './search-index-version';

const PAGE_SIZE = 200;
/** Replays start this much before the recorded moment, so a save on the boundary is not missed. */
const REPLAY_MARGIN_MS = 60_000;
/**
 * A copy that answers but has been behind the queue this long keeps failing to take changes: the worker rebuilds it
 * from MongoDB instead of trying the same changes again.
 */
export const SEARCH_COPY_REBUILD_AFTER_MS = 30 * 60_000;

/** Settings › Languages for a release script: read (and seeded on a first release) once Mongo is connected. */
export function releaseLanguages(): LanguageStore {
	return new LanguageStore(new MongoLanguageRepository(), loadConfig());
}

/**
 * The search index this code reads, from the API's own settings. Its documents carry every added
 * language; call `languages.refresh()` once Mongo is connected, or `ACTIVE_LOCALES` stands in.
 */
export function releaseSearch(languages: LanguageStore = releaseLanguages()): MeilisearchSearch {
	const { hosts, apiKey, index } = loadConfig().search;
	return new MeilisearchSearch(
		hosts,
		apiKey,
		noProductsLoaded,
		index,
		() => languages.content(),
		storedSynonyms(new MongoSearchTermRepository()),
	);
}

/** The admin's search words and "show first" categories, as every product save writes them. */
async function vocabularyNow() {
	const tree = await new MongoCategoryRepository().tree();
	const settings = StorefrontSearchSettings.parse(
		(await new MongoSiteSettingsRepository().get('storefront.search')) ?? {},
	);
	const vocabulary = searchVocabulary(
		await new MongoSearchTermRepository().listLive(),
		tree,
		settings.showFirstCategoryIds,
	);
	return { tree, vocabulary };
}

/**
 * What a product's entry takes from elsewhere in the catalogue: the category names, search words, attributes and the
 * running sales. Copied values, read again for every batch, so an entry written here says what one written by the API
 * does: a sale's start, end and change queue their products (`EventClock`), and a sale that can't be read stops the
 * batch instead of writing normal prices.
 */
async function catalogueFacts() {
	const { tree, vocabulary } = await vocabularyNow();
	return {
		vocabulary,
		names: new Map(tree.map((row) => [row.id, Object.values(row.name)])),
		definitions: await new MongoAttributeDefinitionRepository().listAll(),
		salesOver: await publishedSales(new MongoShopEventRepository(), tree),
	};
}

/** Everything search needs about these products: variants at today's prices, category names and search words. */
export async function searchEntriesFor(
	products: readonly Product[],
	facts?: Awaited<ReturnType<typeof catalogueFacts>>,
): Promise<SearchEntry[]> {
	if (!products.length) return [];
	const { vocabulary, names, definitions, salesOver } = facts ?? (await catalogueFacts());
	const variants = new SaleAwareVariantRepository(new MongoProductVariantRepository(), salesOver(products));
	const rows = await variants.listForProducts(
		products.map((product) => product.id),
		'public',
	);
	return products.map((product) => ({
		product,
		variants: rows.filter((row) => row.productId === product.id),
		categoryNames: product.categoryIds.flatMap((id) => names.get(id) ?? []),
		searchWords: valueSearchWords(product, definitions),
		searchTerms: vocabulary.wordsFor(product),
		showFirst: vocabulary.showsFirst(product),
	}));
}

/** Whether this index has several copies, each taking every change on its own (owner pick R2-D a). */
const several = (search: MeilisearchSearch): boolean => search.copies.length > 1;

/** The search change queue, wired to this index. With one copy the queue keeps its single done mark, as before. */
export function searchSyncDeps(search: MeilisearchSearch): SearchSyncDeps {
	const products = new MongoProductRepository();
	return {
		outbox: new MongoSearchOutboxRepository(),
		loadProduct: (id) => products.findById(id, 'admin'),
		apply: async (live, removed, copies) => search.applyChanges(await searchEntriesFor(live), removed, copies),
		...(several(search) ? { copies: search.copyNames } : {}),
		now: () => new Date(),
	};
}

/**
 * Replays queued changes since each copy's last catch-up (or its build) into that copy and notes the new point: each
 * copy named (every copy unless named), on its own. With several copies the queue then records the copy as having
 * every change asked for before the catch-up began.
 */
export async function catchUpSearch(search: MeilisearchSearch, copies = search.copyNames): Promise<number> {
	const deps = searchSyncDeps(search);
	let replayed = 0;
	// The lists of large asks are changes as well: as rows they are replayed with the others.
	await deps.outbox.writeLists(deps.now);
	for (const copy of copies) {
		const record = await search.buildRecord(copy);
		if (!record) continue;
		const at = new Date();
		const since = new Date(Date.parse(record.caughtUpAt ?? record.startedAt) - REPLAY_MARGIN_MS);
		replayed += await replaySearchChanges(deps, since, undefined, several(search) ? [copy] : undefined);
		await search.recordCatchUp(at, [copy]);
		if (several(search)) await deps.outbox.markCopyRebuilt(copy, at, search.copyNames, new Date());
	}
	return replayed;
}

/**
 * Every live product's search entry, read from MongoDB a page at a time, in id order: a product saved or deleted while
 * the pages are read moves none of the others, and is replayed after the build like any change. `read` counts them.
 */
async function* livePages(read: { products: number; live: number }): AsyncGenerator<SearchEntry[]> {
	const repository = new MongoProductRepository();
	// Read once: a search word, a category or a sale changed meanwhile puts its products in the change queue.
	const facts = await catalogueFacts();
	for (let after = ''; ;) {
		const products = await repository.listAfter(after, PAGE_SIZE);
		const last = products.at(-1);
		if (!last) return;
		after = last.id;
		const entries = await searchEntriesFor(
			products.filter((product) => isShownOnShop(product)),
			facts,
		);
		read.products += products.length;
		read.live += entries.length;
		yield entries;
	}
}

/**
 * Fills or refreshes the search index from Mongo, the source of truth, and says what it did.
 * With `release`, a search version that is already built gets only its settings and search
 * words; otherwise the index is rebuilt, then every change saved during the build is replayed
 * into it.
 */
export async function prepareSearchIndex(search: MeilisearchSearch, options: { release: boolean }): Promise<string> {
	const { vocabulary } = await vocabularyNow();
	const states = await search.copyStates();
	const up = search.copyNames.filter((name) => states[name] !== 'down');
	if (!up.length) throw new SearchUnavailableError('Search is unavailable');
	const ready = options.release ? up.filter((name) => states[name] === 'ready') : [];
	const toBuild = up.filter((name) => !ready.includes(name));
	const said: string[] = [];
	if (ready.length) {
		await search.applyCurrentSettings(ready);
		await search.updateSynonyms(vocabulary.synonyms, ready);
		said.push(
			`Search index ${search.index} is already built${where(search, ready)}; settings and search words applied.`,
		);
	}
	if (toBuild.length) {
		const read = { products: 0, live: 0 };
		await search.updateSynonyms(vocabulary.synonyms, toBuild);
		const built = await search.rebuildCopies(livePages(read), toBuild);
		const replayed = await catchUpSearch(search, built);
		said.push(
			`Indexed ${read.live} live products of ${read.products} into ${search.index}${where(search, built)}; replayed ${replayed} changes saved meanwhile.`,
		);
	}
	const down = search.copyNames.filter((name) => states[name] === 'down');
	if (down.length) said.push(`Not answering, caught up by the worker when back: ${down.join(', ')}.`);
	await recordSearchVersionBuilt(SEARCH_INDEX_VERSION, new Date());
	return said.join(' ');
}

/** " on <copies>" when there are several copies; nothing with one. */
const where = (search: MeilisearchSearch, copies: readonly string[]): string =>
	several(search) ? ` on ${copies.join(', ')}` : '';

/**
 * The worker's repair of search copies: a copy that answers but has no index for this search version (a new or
 * emptied copy), or has stayed behind the queue longer than `SEARCH_COPY_REBUILD_AFTER_MS`, is rebuilt from MongoDB,
 * then caught up with the changes saved meanwhile. Answers the copies rebuilt. One copy is never repaired here: the
 * release builds it, as before.
 */
export async function repairSearchCopies(search: MeilisearchSearch, now = new Date()): Promise<string[]> {
	if (!several(search)) return [];
	const [states, lag] = await Promise.all([
		search.copyStates(),
		new MongoSearchOutboxRepository().copyLag(search.copyNames),
	]);
	const behindMs = (row: SearchCopyLag | undefined) =>
		row?.oldestWaitingAt ? now.getTime() - row.oldestWaitingAt.getTime() : 0;
	const due = search.copyNames.filter(
		(name) =>
			states[name] === 'missing' ||
			(states[name] === 'ready' && behindMs(lag[name]) > SEARCH_COPY_REBUILD_AFTER_MS),
	);
	if (!due.length) return [];
	const built = await search.rebuildCopies(livePages({ products: 0, live: 0 }), due);
	await catchUpSearch(search, built);
	return built;
}

/**
 * One pass of the worker over the search change queue: each copy takes the changes it has not taken yet, then any
 * copy that lost its index or stayed behind is rebuilt from MongoDB.
 */
export async function drainSearchQueue(search: MeilisearchSearch): Promise<SearchFlushResult & { rebuilt: string[] }> {
	const deps = searchSyncDeps(search);
	// A copy taken out of the list no longer holds a change back.
	if (several(search)) await deps.outbox.settleCopies(search.copyNames, new Date());
	const result = await drainSearchOutbox(deps);
	return { ...result, rebuilt: await repairSearchCopies(search) };
}

/**
 * The nightly comparison of the database with the search index: with several copies, with each copy that has this
 * version's index (each run is recorded); a difference is queued for every copy.
 *
 * Copied value: an index holds the search words' synonyms. They follow a changed word right after it is saved
 * (`SearchTermsService`); that send can fail or be cut off, so they are sent again here.
 */
export async function nightlySearchCheck(search: MeilisearchSearch): Promise<SearchCheckResult> {
	const outbox = new MongoSearchOutboxRepository();
	const products = new MongoProductRepository();
	const states = several(search) ? await search.copyStates() : null;
	const ready = states ? search.copyNames.filter((name) => states[name] === 'ready') : undefined;
	let result: SearchCheckResult | null = null;
	for (const copy of ready ?? [undefined]) {
		result = await checkSearchIndex({
			outbox,
			products,
			indexedIds: () => search.indexedIds(copy),
			indexedAmong: (ids) => search.indexedAmong(ids, copy),
			now: () => new Date(),
		});
	}
	if (!result) throw new SearchUnavailableError('No search copy has this version built to check');
	await search.updateSynonyms((await vocabularyNow()).vocabulary.synonyms, ready);
	return result;
}

/**
 * The search row of the release steps. Every release applies settings and search words; only a
 * new search version builds the index, and it must finish before the apps switch. When search
 * is down and the version is unchanged, the release goes ahead: shoppers see the "search is
 * unavailable" message and every change waits in the queue until search returns.
 */
export function searchIndexStep(search: MeilisearchSearch): ReleaseStep {
	let down = false;
	return {
		key: 'search-index',
		label: 'Search index',
		cadence: 'every-release',
		needed: async () => {
			let state: Awaited<ReturnType<MeilisearchSearch['buildState']>>;
			try {
				state = await search.buildState();
			} catch (error) {
				if (!(error instanceof SearchUnavailableError)) throw error;
				if ((await lastBuiltSearchVersion()) !== SEARCH_INDEX_VERSION) {
					throw new Error(
						`search is unavailable, and this release needs search version ${SEARCH_INDEX_VERSION} built first`,
						{ cause: error },
					);
				}
				down = true;
				return {
					needed: false,
					reason: `search is unavailable; search version ${SEARCH_INDEX_VERSION} is unchanged, so the release goes ahead and changes wait in the queue`,
				};
			}
			return {
				needed: true,
				reason:
					state === 'ready'
						? `search version ${SEARCH_INDEX_VERSION} unchanged: settings and search words only`
						: `search version ${SEARCH_INDEX_VERSION} is new: full build of ${search.index}`,
			};
		},
		run: () => prepareSearchIndex(search, { release: true }),
		check: async () => {
			if (down) return { ok: true, detail: 'skipped while search is down' };
			if ((await search.buildState()) === 'ready')
				return { ok: true, detail: `${search.index} is built and answering` };
			// Says where and what is lacking, so a failed release names the copy to look at.
			return {
				ok: false,
				detail: `${search.index} was not recorded as built: ${(await search.whyNotBuilt()).join('; ')}`,
			};
		},
	};
}

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type AdminSearchTermDetail,
	type AdminSearchTermListQuery,
	type AdminSearchTermListResponse,
	type AuditLog,
	type GoLiveResult,
	SearchTerm,
	type SearchTermSaveResult,
	type SearchTermStatus,
	type SearchTermWrite,
	StorefrontSearchSettings,
} from '@saha-textile/contracts';
import {
	cleanSpellings,
	searchTermGaps,
	sharedWords,
	termWords,
	withDescendants,
	type AuditLogRepository,
	type CategoryRepository,
	type ProductRepository,
	type SearchOutboxRepository,
	type SearchPort,
	type SearchTermRepository,
	type SiteSettingsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { LanguageStore } from '../languages/language-store';
import {
	AUDIT_LOG_REPOSITORY,
	CATEGORY_REPOSITORY,
	PRODUCT_REPOSITORY,
	SEARCH_OUTBOX,
	SEARCH_PORT,
	SEARCH_TERM_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	LANGUAGE_COVERAGE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { CatalogPublicService } from './catalog-public.service';
import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from './picked-categories';
import { SearchVocabularyService } from './search-vocabulary.service';
import type { LanguageCoverageRepository } from '@saha-textile/core-domain';
import { missingFilter } from '../languages/missing-filter';

const PAGE = 200;
/** The most shared words a save answers with; the notice names them. */
const SHARED_SHOWN = 5;
/** How often a bulk status change is tried again on a word someone else is saving at the same moment. */
const STATUS_TRIES = 3;

/** A changed "Show first" list, and the products whose order follows it. */
interface NewShowFirst {
	settings: StorefrontSearchSettings;
	products: string[];
}

/** A Live save that would leave a gap: nothing is saved, and the gaps travel as field issues. */
const gapRefusal = (gaps: GoLiveResult['gaps']): BadRequestException =>
	new BadRequestException({
		message: 'go_live_blocked',
		issues: gaps.map((gap) => ({
			path: [gap.field, gap.locale ?? ''],
			message: 'go_live_blocked',
			code: 'go_live_blocked',
		})),
	});

const cleanText = (values: Readonly<Record<string, string>>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(values)
			.map(([locale, text]): [string, string] => [locale, text.replace(/\s+/g, ' ').trim()])
			.filter(([, text]) => text.length > 0),
	);

/**
 * The admin's search words and Storefront settings › Search (owner log § search words,
 * 2026-11-08). Every save is audited, and asks for only the products whose words or order it
 * changes to be re-indexed: it puts them on the search change queue, which the worker drains
 * (worker-search-outbox, every 30 s). Shoppers keep the old results until the worker writes the
 * new ones.
 *
 * The products' search documents are copies of the words: they follow them by that queued
 * refresh, asked for in the same transaction as the change and its line in the edit log. A word is
 * never saved without its products being asked for: nothing would find them later, since the
 * nightly search check compares which products search holds, not the words in them. The worker
 * builds each document from the words in MongoDB as they are when it takes the change, so the
 * last save wins whichever API copy took each one. The synonyms are sent right after the change
 * is saved, and by the nightly check again.
 */
@Injectable()
export class SearchTermsService {
	private readonly logger = new Logger(SearchTermsService.name);

	constructor(
		@Inject(SEARCH_TERM_REPOSITORY) private readonly terms: SearchTermRepository,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		private readonly languages: LanguageStore,
		@Inject(SEARCH_OUTBOX) private readonly outbox: Pick<SearchOutboxRepository, 'request'>,
		private readonly cards: CatalogPublicService,
		private readonly vocabulary: SearchVocabularyService,
		@Optional() @Inject(SEARCH_PORT) private readonly search: SearchPort | null = null,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional()
		@Inject(LANGUAGE_COVERAGE_REPOSITORY)
		private readonly coverage: LanguageCoverageRepository | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	// ── Search words ───────────────────────────────────────────────────────────

	async list(query: AdminSearchTermListQuery): Promise<AdminSearchTermListResponse> {
		return this.terms.list({
			...(await missingFilter(this.coverage, 'search_words', query.missing)),
			search: query.search,
			status: query.status,
			page: query.page,
			pageSize: query.pageSize,
		});
	}

	async detail(id: string): Promise<AdminSearchTermDetail> {
		const term = await this.requireTerm(id);
		return { term, products: await this.productSummaries(term.productIds) };
	}

	/**
	 * Adds a word, or writes over the version the form was opened on. Someone else's newer save is never lost: the
	 * older form is refused, and so is a second word of the same English name (a unique index). A name or spelling
	 * another word has too is saved and answered with, since typing it then finds the products of both.
	 */
	async save(id: string | null, body: SearchTermWrite, actorUserId: string | null): Promise<SearchTermSaveResult> {
		const existing = id ? await this.requireTerm(id) : null;
		const name = cleanText(body.name);
		const english = name['en'];
		if (!english)
			throw new BadRequestException(codedRefusal('english_name_needed', 'A name in English is required', 'name'));
		const categoryIds = await this.knownCategories(body.categoryIds, existing?.categoryIds ?? []);
		await this.requireProducts(body.productIds);
		const term = SearchTerm.parse({
			id: existing?.id ?? `sterm_${randomUUID()}`,
			name,
			spellings: cleanSpellings(body.spellings, name),
			categoryIds,
			productIds: [...new Set(body.productIds)],
			status: body.status,
		});
		if (term.status === 'live') {
			const gaps = searchTermGaps(term, this.languages.shop());
			if (gaps.length) throw gapRefusal(gaps);
		}
		const products = await this.taggedBy([existing, term]);
		await this.step((context) =>
			this.picked.holding(
				categoryIds,
				() => pickedCategoryGone('categoryIds'),
				async () => {
					const written = await this.terms.save(term, existing ? body.revision : null);
					// Thrown inside the step: a name taken by another word has ended its transaction.
					if (!written.saved)
						throw new ConflictException(
							written.reason === 'stale'
								? codedRefusal(
										'stale_revision',
										'Someone else changed this search word first',
										'revision',
									)
								: codedRefusal(
										'search_word_name_taken',
										`There is a search word "${english}" already`,
										'name',
										{ name: english },
									),
						);
					await this.askForSearch(products);
					const line = { name: english, status: term.status };
					await this.record(actorUserId, 'catalog.search_term.save', term.id, line, context);
				},
			),
		);
		await this.sendSynonyms();
		const others = await this.terms.listSharing(termWords(term), term.id);
		return { id: term.id, shared: sharedWords(term, others).slice(0, SHARED_SHOWN) };
	}

	/** The list's bulk switch. Each word that cannot go live comes back with its gaps; the rest change. */
	async setStatus(
		ids: readonly string[],
		status: SearchTermStatus,
		actorUserId: string | null,
	): Promise<{ updated: string[]; refused: Array<{ id: string; gaps: GoLiveResult['gaps'] }> }> {
		const found = await this.terms.findManyByIds(ids);
		const updated: SearchTerm[] = [];
		const refused: Array<{ id: string; gaps: GoLiveResult['gaps'] }> = [];
		for (const row of found) {
			let term: SearchTerm | null = row;
			// Only the status is written, and only on the version just read: a save of the word at the same moment keeps
			// its names, spellings and tags, and is read again here before the status goes on top of it.
			for (let tries = 0; term && term.status !== status && tries < STATUS_TRIES; tries += 1) {
				const gaps = status === 'live' ? searchTermGaps(term, this.languages.shop()) : [];
				if (gaps.length) {
					refused.push({ id: term.id, gaps });
					break;
				}
				if (await this.switchTo(status, term, actorUserId)) {
					updated.push(term);
					break;
				}
				term = await this.terms.findById(term.id);
			}
		}
		if (updated.length) await this.sendSynonyms();
		return { updated: updated.map((term) => term.id), refused };
	}

	/** One word's new status on the version read, its products asked for and its line; false when it changed since. */
	private async switchTo(status: SearchTermStatus, term: SearchTerm, actorUserId: string | null): Promise<boolean> {
		const products = await this.taggedBy([term]);
		return this.step(async (context) => {
			if (!(await this.terms.setStatus(term.id, status, term.revision))) return false;
			await this.askForSearch(products);
			await this.record(actorUserId, 'catalog.search_term.status', term.id, { status }, context);
			return true;
		});
	}

	async remove(id: string, actorUserId: string | null): Promise<void> {
		const term = await this.requireTerm(id);
		const products = await this.taggedBy([term]);
		await this.step(async (context) => {
			await this.terms.remove(id);
			await this.askForSearch(products);
			await this.record(actorUserId, 'catalog.search_term.delete', id, { name: term.name['en'] }, context);
		});
		await this.sendSynonyms();
	}

	// ── Storefront settings › Search ───────────────────────────────────────────

	getSearchSettings(context?: TransactionContext): Promise<StorefrontSearchSettings> {
		return this.vocabulary.showFirstSettings(context);
	}

	/**
	 * What a changed "Show first" saves, made ready before its step, which stays short: the list with the categories there
	 * are, and every product on the shop, since the order of any of them can change. Null when the list stays as it is.
	 */
	async newShowFirst(asked: StorefrontSearchSettings): Promise<NewShowFirst | null> {
		const stored = await this.vocabulary.showFirstSettings();
		const settings = StorefrontSearchSettings.parse({
			showFirstCategoryIds: await this.knownCategories(asked.showFirstCategoryIds, stored.showFirstCategoryIds),
		});
		return isDeepStrictEqual(settings, stored) ? null : { settings, products: await this.onShop(null) };
	}

	/** Saves it in the caller's step, with its line in the edit log and its products asked for. */
	async saveShowFirst(
		{ settings, products }: NewShowFirst,
		actorUserId: string | null,
		context: TransactionContext,
	): Promise<void> {
		await this.picked.holding(
			settings.showFirstCategoryIds,
			() => pickedCategoryGone('categoryIds'),
			async () => {
				await this.settings.set('storefront.search', settings, context);
				await this.askForSearch(products);
				await this.record(actorUserId, 'storefront.settings.search', 'storefront.search', settings, context);
			},
		);
	}

	/** After its step: every copy of the API reads the words and the order again. */
	showFirstSaved(): void {
		this.vocabulary.invalidate();
	}

	// ── Index upkeep ───────────────────────────────────────────────────────────

	private step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	/** The new synonyms at once (query-time only, so quick at any size), read from MongoDB just before they are sent. */
	private async sendSynonyms(): Promise<void> {
		this.vocabulary.invalidate();
		try {
			await this.search?.updateSynonyms((await this.vocabulary.current()).synonyms);
		} catch (error) {
			// The words are saved: every later settings write, the nightly check and the next release send them again.
			this.logger.warn(`Search synonyms not updated after a search word change: ${String(error)}`);
		}
	}

	/**
	 * The products these versions of a word tag, by themselves or by a category. Read before the step, which stays short.
	 * One filed into such a category at this very moment is not among them; it changed today, so the nightly check sends
	 * it again.
	 */
	private async taggedBy(versions: ReadonlyArray<SearchTerm | null>): Promise<string[]> {
		const words = versions.filter((term): term is SearchTerm => term !== null);
		const categoryIds = words.flatMap((term) => term.categoryIds);
		const inCategories = categoryIds.length
			? await this.onShop(withDescendants(categoryIds, await this.categories.tree()))
			: [];
		return [...inCategories, ...words.flatMap((term) => term.productIds)];
	}

	/**
	 * Puts the products on the search change queue, so the worker rewrites their documents from the words in MongoDB.
	 * A product gone since is taken out of the index there. Called inside the step of the change: if the queue can't be
	 * written, the change is not saved either.
	 */
	private async askForSearch(productIds: readonly string[]): Promise<void> {
		await this.outbox.request([...new Set(productIds)], new Date());
	}

	/** The products on the shop, those of these categories or every one: their ids alone are kept from each page. */
	private async onShop(categoryIds: readonly string[] | null): Promise<string[]> {
		const found: string[] = [];
		for (let page = 1; ; page += 1) {
			const { items, total } = await this.products.list({
				audience: 'public',
				page,
				pageSize: PAGE,
				...(categoryIds ? { categoryIds: [...categoryIds] } : {}),
			});
			found.push(...items.map((product) => product.id));
			if (!items.length || found.length >= total) return found;
		}
	}

	// ── Helpers ────────────────────────────────────────────────────────────────

	private async requireTerm(id: string): Promise<SearchTerm> {
		const term = await this.terms.findById(id);
		if (!term) throw new NotFoundException(codedRefusal('search_word_not_found', 'No such search word', 'word'));
		return term;
	}

	/**
	 * The categories asked for, each once. One deleted before categories were held, which the stored list still names,
	 * falls out: the form no longer shows it, so nobody could take it out. One that is newly picked has to be there.
	 */
	private async knownCategories(asked: readonly string[], stored: readonly string[]): Promise<string[]> {
		if (!asked.length) return [];
		const known = new Set((await this.categories.tree()).map((row) => row.id));
		const gone = asked.filter((id) => !known.has(id));
		if (newlyNamed(stored, gone).length) throw pickedCategoryGone('categoryIds');
		return [...new Set(asked)].filter((id) => known.has(id));
	}

	private async requireProducts(productIds: readonly string[]): Promise<void> {
		for (const id of new Set(productIds)) {
			if (!(await this.products.findById(id, 'admin')))
				throw new BadRequestException(
					codedRefusal('picked_product_not_found', 'Unknown product', 'productIds'),
				);
		}
	}

	private async productSummaries(ids: readonly string[]): Promise<AdminSearchTermDetail['products']> {
		const cards = new Map((await this.cards.cardsForIds(ids)).map((card) => [card.id, card]));
		const rows: AdminSearchTermDetail['products'] = [];
		for (const id of ids) {
			const card = cards.get(id);
			if (card) {
				rows.push({ id, name: card.title, image: card.image?.roles['card']?.[0]?.url ?? null });
				continue;
			}
			const product = await this.products.findById(id, 'admin');
			if (product) rows.push({ id, name: product.title['en'] ?? id, image: null });
		}
		return rows;
	}

	private async record(
		actorUserId: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'search_term',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}

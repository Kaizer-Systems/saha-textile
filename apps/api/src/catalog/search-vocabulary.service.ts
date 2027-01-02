import { Inject, Injectable } from '@nestjs/common';
import { StorefrontSearchSettings } from '@saha-textile/contracts';
import {
	searchVocabulary,
	type CategoryRepository,
	type SearchTermRepository,
	type SearchVocabulary,
	type SiteSettingsRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { ChangeSignals, type SignalledCache } from '../infra/cluster';
import { CATEGORY_REPOSITORY, SEARCH_TERM_REPOSITORY, SITE_SETTINGS_REPOSITORY } from '../infra/tokens';

/** The change record every copy follows for the search words, the "show first" categories and the category tree. */
export const SEARCH_VOCABULARY_TOPIC = 'search-vocabulary';
/** The longest a copy keeps the words, even if every change signal were lost. */
export const SEARCH_VOCABULARY_MAX_AGE_MS = 5 * 60_000;

/**
 * The live search words, the "show first" categories and the category tree, read once and kept
 * until a search word, the Storefront settings or a category changes. Every index write reads it,
 * so a product save and a full re-index describe a product the same way.
 *
 * With any number of API copies (N-05): a change in one copy drops the words in every copy (a
 * change signal), so no copy writes search documents with old words; at worst a copy that missed
 * every signal reloads after `SEARCH_VOCABULARY_MAX_AGE_MS`.
 */
@Injectable()
export class SearchVocabularyService {
	private readonly cached: SignalledCache<SearchVocabulary>;

	constructor(
		@Inject(SEARCH_TERM_REPOSITORY) private readonly terms: SearchTermRepository,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		private readonly signals: ChangeSignals,
	) {
		this.cached = signals.cache(SEARCH_VOCABULARY_TOPIC, () => this.load(), {
			maxAgeMs: SEARCH_VOCABULARY_MAX_AGE_MS,
		});
	}

	current(): Promise<SearchVocabulary> {
		return this.cached.get();
	}

	/**
	 * Called after any save that changes what a product is found by: this copy drops the words at
	 * once, and the change record tells every other copy.
	 */
	invalidate(): void {
		this.cached.invalidate();
		void this.signals.bump(SEARCH_VOCABULARY_TOPIC);
	}

	async showFirstSettings(context?: TransactionContext): Promise<StorefrontSearchSettings> {
		return StorefrontSearchSettings.parse((await this.settings.get('storefront.search', context)) ?? {});
	}

	private async load(): Promise<SearchVocabulary> {
		const [terms, tree, settings] = await Promise.all([
			this.terms.listLive(),
			this.categories.tree(),
			this.showFirstSettings(),
		]);
		return searchVocabulary(terms, tree, settings.showFirstCategoryIds);
	}
}

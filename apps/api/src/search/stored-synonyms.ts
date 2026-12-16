import { searchVocabulary, type SearchTermRepository } from '@saha-textile/core-domain';

/**
 * The admin's live search words as Meilisearch synonyms, read from MongoDB at the moment they are asked for (N-10).
 * Every copy reads the same list, so none can send an older one back when it applies the index's settings.
 */
export const storedSynonyms =
	(terms: Pick<SearchTermRepository, 'listLive'>) => async (): Promise<Record<string, string[]>> =>
		searchVocabulary(await terms.listLive(), []).synonyms;

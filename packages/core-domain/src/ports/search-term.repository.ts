import type { SearchTerm, SearchTermStatus } from '@saha-textile/contracts';

import type { Paginated } from './pagination';

export interface SearchTermFilter {
	/** Only these items (Settings › Languages: a list filtered to what is missing in a language). */
	ids?: readonly string[];
	/** Every typed word must appear in a name or spelling, any language, any case. */
	search?: string;
	status?: SearchTermStatus;
	page: number;
	pageSize: number;
}

/** What a save came to: the word as stored, or why nothing was written. */
export type SearchTermSave =
	| { saved: true; term: SearchTerm }
	/** `stale`: changed or deleted since the version it was made on. `name_taken`: another word has this English name. */
	| { saved: false; reason: 'stale' | 'name_taken' };

/** Search words (`searchDictionary`). Lists come newest change first. */
export interface SearchTermRepository {
	list(filter: SearchTermFilter): Promise<Paginated<SearchTerm>>;
	listLive(): Promise<SearchTerm[]>;
	findById(id: string): Promise<SearchTerm | null>;
	findManyByIds(ids: readonly string[]): Promise<SearchTerm[]>;
	/** Adds a word (`onRevision` null), or writes over that version of it and no other. */
	save(term: SearchTerm, onRevision: number | null): Promise<SearchTermSave>;
	/** Draft or live, on that version only; false when it changed or went since. */
	setStatus(id: string, status: SearchTermStatus, onRevision: number): Promise<boolean>;
	/** Other words that have one of these names or spellings, cleaned as `termWords` gives them. */
	listSharing(words: readonly string[], exceptId: string): Promise<SearchTerm[]>;
	remove(id: string): Promise<void>;
}

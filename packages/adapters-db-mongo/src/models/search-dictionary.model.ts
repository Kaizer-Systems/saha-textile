import { SearchTermStatus } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { IS_TEXT } from './is-text';

/**
 * The admin's search words (`searchDictionary`, catalog plan §7.16; owner log § search words,
 * 2026-11-08): a name per language, spellings per language, and one shared set of tagged
 * categories and products. `searchText` is the names and spellings in lower case, written on every
 * save, so the admin list can search them.
 */
export interface SearchTermDoc {
	_id: string;
	name: Record<string, string>;
	spellings: Record<string, string[]>;
	categoryIds: string[];
	productIds: string[];
	status: string;
	searchText: string;
	/** The English name as one key (`searchTermNameKey`), written with the name. */
	nameKey?: string | null;
	/** Raised by every write; absent on a word last saved before it was kept, which reads as 0. */
	revision?: number;
	createdAt?: Date;
	updatedAt?: Date;
}

/** Once per: one word for each English name (`once-per.ts`). A word with no English name yet has no key. */
export const SEARCH_TERM_NAME_KEY = {
	key: { nameKey: 1 },
	partialFilterExpression: { nameKey: IS_TEXT },
} as const;

const SearchTermSchema = new Schema<SearchTermDoc>(
	{
		_id: { type: String, required: true },
		name: { type: Schema.Types.Mixed, default: {} },
		spellings: { type: Schema.Types.Mixed, default: {} },
		categoryIds: { type: [String], default: [] },
		productIds: { type: [String], default: [] },
		status: { type: String, enum: SearchTermStatus.options, default: 'draft' },
		searchText: { type: String, default: '' },
		nameKey: { type: String },
		revision: { type: Number },
	},
	{ collection: 'searchDictionary', timestamps: true, minimize: false },
);

/** The index reads every live word; the list sorts by last change. */
SearchTermSchema.index({ status: 1 });
SearchTermSchema.index({ updatedAt: -1 });
/** One word for each English name: a double press, or two people adding it at once, ends with one. */
SearchTermSchema.index(SEARCH_TERM_NAME_KEY.key, {
	unique: true,
	partialFilterExpression: SEARCH_TERM_NAME_KEY.partialFilterExpression,
});

export const SearchTermModel: Model<SearchTermDoc> =
	(models.SearchTerm as Model<SearchTermDoc>) ?? model<SearchTermDoc>('SearchTerm', SearchTermSchema);

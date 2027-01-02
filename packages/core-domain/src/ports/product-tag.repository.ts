import type { ProductTag, ProductTagOption, ProductTagUse } from '@saha-textile/contracts';

import type { Paginated } from './pagination';

export interface ProductTagFilter {
	/** Every typed word must appear in the name or the description, in any case. */
	search?: string;
	sort: 'name' | 'createdAt';
	direction: 'asc' | 'desc';
	page: number;
	pageSize: number;
}

/** What a save came to: the tag as stored, or why nothing was written. */
export type ProductTagSave =
	| { saved: true; tag: ProductTag }
	/** `stale`: changed or deleted since the version it was made on. `name_taken`: another tag has this name. */
	| { saved: false; reason: 'stale' | 'name_taken' };

/**
 * Staff's tags (`productTags`) and which products have them. Products, sales, launches, coupons and the product rows of
 * a page hold a tag's id and nothing else of it, so a new name needs no other write. Ids are never used again.
 */
export interface ProductTagRepository {
	list(filter: ProductTagFilter): Promise<Paginated<ProductTag>>;
	/** Every tag's id and name, by name. */
	options(): Promise<ProductTagOption[]>;
	findById(id: string): Promise<ProductTag | null>;
	/** The tags every typed word of this text is in the name of. */
	idsNamed(search: string): Promise<string[]>;
	/**
	 * Adds a tag (`onRevision` null), or writes over that version of it and no other, in the caller's transaction. One
	 * that answers `name_taken` has ended that transaction: nothing more is saved in it.
	 */
	save(tag: ProductTag, onRevision: number | null): Promise<ProductTagSave>;
	/**
	 * Holds these tags for something about to name them, in the caller's transaction, and answers those that are still
	 * there. It writes to each tag, so a delete of one at the same moment runs again and finds what names it.
	 */
	hold(ids: readonly string[]): Promise<string[]>;
	/** How many products have each of these tags; a tag no product has is left out. */
	productCounts(ids: readonly string[]): Promise<Map<string, number>>;
	/** What still chooses its items by each of these tags at `now`; a tag nothing uses is left out. */
	uses(ids: readonly string[], now: Date): Promise<Map<string, ProductTagUse[]>>;
	/**
	 * Puts tags on a product and takes others off in one write, whatever else it has by then; false when nothing
	 * changed. After a product is made, this and `remove` are the only writers of its tags.
	 */
	changeOnProduct(
		productId: string,
		change: { putOn: readonly string[]; takeOff: readonly string[] },
	): Promise<boolean>;
	/** Takes the tag off every product and deletes it, in the caller's transaction. How many products had it. */
	remove(id: string): Promise<number>;
}

import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { PageTypeKey } from './page-builder';

/**
 * Tags on products (owner, 2026-12-25): names staff give to groups that are no category, such as "Puja 2027" or
 * "Slow movers". For staff only: no public route, page, search index or feed carries one. A product may hold any
 * number of tags, and a sale, a launch, a coupon or a page's product row may choose its items by tag. Whatever holds a tag holds its id,
 * never its name, so a new name shows everywhere at once.
 */

/** A tag's name as typed, with one space between words. Two names that differ only in case or spaces are one tag. */
export const ProductTagName = z
	.string()
	.transform((value) => value.replace(/\s+/g, ' ').trim())
	.pipe(z.string().min(1).max(60));
export type ProductTagName = z.infer<typeof ProductTagName>;

export const ProductTag = z.object({
	id: Id,
	name: z.string(),
	/** What the tag is for, in staff's own words. */
	description: z.string().default(''),
	/** Raised by every change of the name or the description: a save says which version it was made on. */
	revision: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime.optional(),
	updatedAt: IsoDateTime.optional(),
});
export type ProductTag = z.infer<typeof ProductTag>;

export const ProductTagWrite = z.object({
	name: ProductTagName,
	description: z.string().trim().max(500).default(''),
	/** The version the form was opened on. A save on an older one is refused; adding a tag sends none. */
	revision: z.number().int().nonnegative().default(0),
});
export type ProductTagWrite = z.infer<typeof ProductTagWrite>;

/**
 * Something that chooses its items by a tag and has not ended: a sale (draft, scheduled or running), a launch that has
 * not started, a coupon still inside its dates, or a page's layout with a product row by it (in its draft, on the shop
 * or scheduled). A tag with one of these cannot be deleted.
 */
export const ProductTagUse = z.object({
	kind: z.enum(['sale', 'launch', 'coupon', 'page']),
	id: Id,
	/** The event's name, the coupon's code, or the layout's name. */
	name: z.string(),
	/** The page a layout arranges; for `page` alone. */
	pageType: PageTypeKey.optional(),
});
export type ProductTagUse = z.infer<typeof ProductTagUse>;

export const AdminProductTagRow = ProductTag.extend({
	/** How many products have it, any status. */
	products: z.number().int().nonnegative(),
	usedIn: z.array(ProductTagUse),
});
export type AdminProductTagRow = z.infer<typeof AdminProductTagRow>;

export const AdminProductTagListQuery = z.object({
	/** Every typed word must appear in the name or the description, in any case. */
	search: z.string().trim().max(100).optional(),
	sort: z.enum(['name', 'createdAt']).default('name'),
	direction: z.enum(['asc', 'desc']).default('asc'),
	page: z.coerce.number().int().positive().default(1),
	pageSize: z.coerce.number().int().positive().max(100).default(20),
});
export type AdminProductTagListQuery = z.infer<typeof AdminProductTagListQuery>;

export const AdminProductTagList = z.object({
	items: z.array(AdminProductTagRow),
	total: z.number().int().nonnegative(),
	page: z.number().int().positive(),
	pageSize: z.number().int().positive(),
});
export type AdminProductTagList = z.infer<typeof AdminProductTagList>;

/** Every tag's id and name, by name: what the boxes that pick tags offer. */
export const ProductTagOption = ProductTag.pick({ id: true, name: true });
export type ProductTagOption = z.infer<typeof ProductTagOption>;
export const ProductTagOptions = z.array(ProductTagOption);
export type ProductTagOptions = z.infer<typeof ProductTagOptions>;

/** A deleted tag, and how many products it came off. */
export const ProductTagRemoved = z.object({ products: z.number().int().nonnegative() });
export type ProductTagRemoved = z.infer<typeof ProductTagRemoved>;

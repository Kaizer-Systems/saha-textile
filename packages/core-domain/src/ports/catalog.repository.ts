import type {
	AttributeDefinition,
	Category,
	CategoryUseKind,
	Product,
	ProductOptionGroup,
	ProductStatus,
} from '@saha-textile/contracts';

import type { ValueCorrection } from '../catalog/attribute-values';
import type { CategoryPlace } from '../catalog/category-places';
import type { CatalogAudience } from '../catalog/product-visibility';
import type { PageQuery, Paginated } from './pagination';
import type { TransactionContext } from './transaction-manager.port';

export interface ProductFilter extends PageQuery {
	/** Only these items (Settings › Languages: a list filtered to what is missing in a language). */
	ids?: readonly string[];
	/**
	 * Defaults to `public` in every implementation — an omitted audience must hide
	 * non-live products, never reveal them.
	 */
	audience?: CatalogAudience;
	categoryId?: string;
	/** Admin lists: only products with one of these tags. A public list never reads tags. */
	tagIds?: readonly string[];
	/** Narrowing only: a public caller can never widen beyond the storefront-visible set. */
	status?: ProductStatus;
	search?: string;
	/** Admin lists: the tags the search text names; a product with one of them is found by it too. */
	searchTagIds?: readonly string[];
	featured?: boolean;
	onSale?: boolean;
	insight?: 'bestseller' | 'trending';
	/** Placement path such as `sarees/pure-cotton`. Matches a category id resolved by the caller. */
	categoryIds?: string[];
	/** Admin lists: only this type (Products › Bundles lists bundles). */
	type?: 'simple' | 'variable' | 'bundle';
	/** Admin lists: shown on the shop, or hidden from it (D5). Public lists always leave hidden products out. */
	shop?: 'shown' | 'hidden';
}

/**
 * Persistence port for products. Implemented by infra adapters (e.g. Mongo).
 *
 * Every read takes the audience so status visibility is enforced in ONE place
 * (the repository query) rather than trusted to each caller.
 */
export interface CategorySummary {
	categoryId: string;
	productCount: number;
	coverAssetId: string | null;
}

/** What says whether a product is on the shop, and when it last changed. */
export type ProductStanding = Pick<Product, 'id' | 'status' | 'showOnShop' | 'updatedAt'>;

export interface ProductRepository {
	findById(id: string, audience?: CatalogAudience): Promise<Product | null>;
	findBySlug(slug: string, audience?: CatalogAudience): Promise<Product | null>;
	list(filter: ProductFilter): Promise<Paginated<Product>>;
	/**
	 * The next products after this id, of any status, in id order: '' begins, and an empty list is the end. Read page by
	 * page this way, no product is passed over or comes twice, whatever is saved or deleted meanwhile.
	 */
	listAfter(id: string, limit: number): Promise<Product[]>;
	/** The standing of these products, or of the next ones after an id, as `listAfter` gives them. */
	listStandings(which: { ids: readonly string[] } | { after: string; limit: number }): Promise<ProductStanding[]>;
	/**
	 * Writes the whole product, except the tags of one that is there already: those change only through
	 * `ProductTagRepository`, so a copy read before somebody tagged it never takes the tag off again.
	 */
	save(product: Product): Promise<Product>;
	/**
	 * Saves what differs between the product as it was read and as it should be, and nothing else of it: whatever anybody
	 * saved in between stays. Of `lifecycle` and `media` only the parts that differ are written. Its tags, and a field that
	 * is undefined in `after`, are left alone. Answers the product as it then stands, or null when it is gone or no longer
	 * has the values named in `while`: what was decided by them has to be decided again.
	 */
	change(
		before: Product,
		after: Product,
		options?: {
			while?: Partial<Pick<Product, 'status' | 'slug' | 'hsnCode' | 'updatedAt'>>;
			context?: TransactionContext;
		},
	): Promise<Product | null>;
	/**
	 * Adds stock units that came in to those the product has received, so two arrivals at once both count. A bill taken
	 * back takes its units off again with a minus; the count never goes below nothing.
	 */
	addReceived(id: string, units: number, context?: TransactionContext): Promise<void>;
	/**
	 * Takes the collection their visitors are sent to off these discontinued products, as it is being deleted. One whose
	 * visitors go to another product keeps it.
	 */
	leaveCollection(ids: readonly string[], context?: TransactionContext): Promise<void>;
	/**
	 * Discontinued products that send their visitors to a page whose address changes keep sending them there. All moves
	 * at once: of two pages that change places, neither one's products are moved twice.
	 */
	followReplacements(moves: readonly { from: string; to: string }[], context?: TransactionContext): Promise<void>;
	/** Whether any product, whatever its status, offers the attribute. */
	anyOffering(attributeCode: string, context?: TransactionContext): Promise<boolean>;
	/** The values of an attribute that products offer, whatever their status, each once and in the order of their codes. */
	valuesOffered(attributeCode: string, context?: TransactionContext): Promise<string[]>;
	/**
	 * Writes an attribute's name, and the names of its values, to the next products that offer it, in id order after
	 * `part.after`; and each correction to those whose value still has what it corrects. What a product chose itself
	 * stays. Answers the products it reached: fewer than `part.limit` when there is none behind them.
	 */
	followAttribute(
		attribute: Pick<AttributeDefinition, 'code' | 'label' | 'terms'>,
		corrections: readonly ValueCorrection[],
		part: { after: string; limit: number },
		context?: TransactionContext,
	): Promise<string[]>;
	/**
	 * The categories a product is filed under as stored now, read inside the running transaction: what a save in that
	 * transaction replaces, even when somebody else saved the product a moment before. Empty for an unknown product.
	 */
	storedCategoryIds?(id: string): Promise<string[]>;
	/** A product's option groups as stored now, read inside the running transaction; null for an unknown product. */
	storedOptionGroups?(id: string, context?: TransactionContext): Promise<ProductOptionGroup[] | null>;
	/** Whether any product, of any status, is filed in the category. A step passes its context and reads inside itself. */
	anyInCategory(categoryId: string, context?: TransactionContext): Promise<boolean>;
	deleteById(id: string): Promise<void>;
	/**
	 * The slugs of the products the shop serves, in slug order: all of them for the storefront's redirect allow-list, or
	 * one range of them for a part of the sitemap.
	 */
	listPublicSlugs(range?: { skip: number; limit: number }): Promise<string[]>;
	/** How many products `listPublicSlugs` lists. */
	countPublicSlugs(): Promise<number>;
	/** The live product with this product code, for the short `/p/<code>` address. */
	findPublicSlugBySku(sku: string): Promise<string | null>;
	/** Live products per category, with the first product's lead photo. */
	categorySummaries(): Promise<CategorySummary[]>;
	/** Every product with at least one YouTube video, whatever its status, for the weekly check. */
	listWithVideos(): Promise<Product[]>;
	/**
	 * Marks these videos on every product that has them: gone from YouTube since that moment (one already marked keeps its
	 * day), or playing again with null. Nothing else of a product is written.
	 */
	markVideos(videoIds: readonly string[], unavailableSince: string | null): Promise<void>;
	/** Every product, any status, whose main (first) category is this one (F03 HSN refill, PD3). */
	listByMainCategory(categoryId: string): Promise<Product[]>;
	/** How many products take their measurements from an add-on template, drafts included, and the first few SKUs. */
	usingAddonTemplate(code: string): Promise<{ count: number; skus: string[] }>;
	/** Live products with a made-to-measure option whose add-on template is gone, up to `limit`. */
	listLiveWithoutAddonTemplate(limit: number): Promise<Product[]>;
	/** The HSN codes live products hold themselves, and those any variant holds of its own, each once. */
	liveHsnCodes(): Promise<string[]>;
	/**
	 * Live products, sets left out, that may be sold under one of these HSN codes: their own, one of their variants', or,
	 * with none of their own, their main category's (`categoryIds`: the categories that hold one). In id order.
	 */
	listLiveUnderHsn(filter: {
		codes: readonly string[];
		categoryIds: readonly string[];
		limit: number;
	}): Promise<Product[]>;
	/** Replaces the weekly badges: every other product loses them. */
	setInsightBadges(input: { bestseller: readonly string[]; trending: readonly string[] }): Promise<void>;
}

/** One thing that names a category and holds it. */
export interface CategoryUse {
	kind: CategoryUseKind;
	/**
	 * What people call it: an event, a rule set, a layout or a set by its name, a coupon by its code, a question or a
	 * search word by its words. Null for "Show first" and for a delivery exception, which has no name of its own.
	 */
	name: string | null;
	/** False for one that is not in use at present: a draft, one switched off, a rule set that applies nowhere. */
	inUse: boolean;
	/** The page a layout arranges; for `page` alone. */
	pageType?: string;
}

/** Persistence port for the category taxonomy. */
export interface CategoryRepository {
	findById(id: string): Promise<Category | null>;
	findBySlug(slug: string): Promise<Category | null>;
	listChildren(parentId: string | null): Promise<Category[]>;
	/**
	 * Every category, the top ones first. A step that writes what it works out from the tree passes its context and reads
	 * inside itself. Without one the read is never part of a step, for a cache that lives longer than the step reads it too.
	 */
	tree(context?: TransactionContext): Promise<Category[]>;
	save(category: Category): Promise<Category>;
	/**
	 * Holds these categories for the running step, changing nothing of them: a step at the same moment that moves one of
	 * them, or holds it too, runs again with what this one saved. So a category is never put under one that is itself
	 * being moved, and two moves never make a circle between them. Answers those still there, each once: a delete at the
	 * same moment touches them too, so whatever is about to name one finds it gone, or the delete finds what names it.
	 */
	hold(ids: readonly string[], context?: TransactionContext): Promise<string[]>;
	/**
	 * What still names this category, so that it cannot be deleted: kind by kind in the order of `CategoryUseKind`, and by
	 * name within a kind. What holds a category is told in `catalog/category-uses.ts`. A delete reads it in its own step,
	 * where a save that comes to name the category meets it (`hold`).
	 */
	uses(id: string, now: Date, context?: TransactionContext): Promise<CategoryUse[]>;
	/**
	 * Writes where these categories stand and nothing else of them, and says so to whatever keeps a copy of it by a
	 * queue: the Insights rows of the orders that sold from them.
	 */
	savePlaces(places: readonly CategoryPlace[], context?: TransactionContext): Promise<void>;
	deleteById(id: string): Promise<void>;
}

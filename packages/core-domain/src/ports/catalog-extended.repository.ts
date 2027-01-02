import type {
	AttributeDefinition,
	BundlePriceMethod,
	CategoryFacetConfig,
	CategoryPlacement,
	FaqEntry,
	ProductBundle,
	ProductInsightSet,
	ProductQuestion,
	ProductRelation,
	ProductVariant,
	RatingAggregate,
	Review,
	SeoRedirect,
	SeoRoute,
	StockAlert,
} from '@saha-textile/contracts';

import type { CatalogAudience } from '../catalog/product-visibility';
import type { PageQuery, Paginated } from './pagination';
import type { TransactionContext } from './transaction-manager.port';

/**
 * Category placements — the taxonomy DAG.
 *
 * `findByPath` resolves a storefront URL to a placement; `listSubtree` powers menus and
 * subtree listings. A move rewrites the whole subtree's paths and must emit redirects,
 * so `moveSubtree` is one transactional operation rather than a loop of updates.
 */
export interface CategoryPlacementRepository {
	findById(placementId: string): Promise<CategoryPlacement | null>;
	findByPath(pathSlugs: readonly string[], audience?: CatalogAudience): Promise<CategoryPlacement | null>;
	listForCategory(categoryId: string): Promise<CategoryPlacement[]>;
	findCanonical(categoryId: string): Promise<CategoryPlacement | null>;
	listChildren(parentCategoryId: string | null, audience?: CatalogAudience): Promise<CategoryPlacement[]>;
	/** Canonical live paths, for the storefront allow-list and the sitemap. */
	listLivePaths(): Promise<string[]>;
	/** Canonical live placements, for the storefront menu. */
	listCanonicalLive(): Promise<CategoryPlacement[]>;
	/** Paths of placements taken off sale, for the retired-collection redirects. */
	listRetiredPaths(): Promise<string[]>;
	listSubtree(rootPlacementId: string, audience?: CatalogAudience): Promise<CategoryPlacement[]>;
	save(placement: CategoryPlacement, context?: TransactionContext): Promise<CategoryPlacement>;
	/** Repoints a placement and recomputes every descendant path; returns the moved rows. */
	moveSubtree(
		input: { placementId: string; newParentCategoryId: string | null },
		context?: TransactionContext,
	): Promise<CategoryPlacement[]>;
	deleteById(placementId: string, context?: TransactionContext): Promise<void>;
}

/**
 * Facet configuration, resolved most-specific-first: placement → category → product
 * group → global. `resolveFor` performs that cascade in one call so no caller has to
 * re-implement the precedence and get it subtly wrong.
 */
export interface CategoryFacetConfigRepository {
	resolveFor(input: {
		categoryPlacementId?: string;
		categoryId?: string;
		productGroupId?: string;
	}): Promise<CategoryFacetConfig | null>;
	findById(configId: string): Promise<CategoryFacetConfig | null>;
	save(config: CategoryFacetConfig): Promise<CategoryFacetConfig>;
	deleteById(configId: string): Promise<void>;
}

/** Reusable attribute definitions (`attributeDefinitions`) — the option-group master. */
export interface AttributeDefinitionRepository {
	findByCode(code: string, context?: TransactionContext): Promise<AttributeDefinition | null>;
	listAll(): Promise<AttributeDefinition[]>;
	save(definition: AttributeDefinition, context?: TransactionContext): Promise<AttributeDefinition>;
	deleteByCode(code: string, context?: TransactionContext): Promise<void>;
	/** Those of these attributes that exist, as stored in the running step. */
	listByCodes(codes: readonly string[], context?: TransactionContext): Promise<AttributeDefinition[]>;
	/**
	 * Holds attributes for a product that comes to offer them or a value of them, in its step: a save or a delete of one
	 * of them at the same moment waits or runs again, so it finds the product, or the product finds what it left.
	 */
	hold(codes: readonly string[], context?: TransactionContext): Promise<void>;
}

export interface VariantFilter extends PageQuery {
	productId?: string;
	audience?: CatalogAudience;
	/** Restrict to rows that are purchasable right now (live and, if tracked, in stock). */
	purchasableOnly?: boolean;
}

/**
 * Purchasable SKU rows (`productVariants`).
 *
 * `findByOptionSelectionHash` is the duplicate guard used when generating the matrix.
 * Bulk `saveMany` is transactional because regenerating a matrix must not leave a
 * product half-migrated between axis sets.
 */
export interface ProductVariantRepository {
	findById(variantId: string, audience?: CatalogAudience): Promise<ProductVariant | null>;
	findBySku(sku: string, audience?: CatalogAudience): Promise<ProductVariant | null>;
	findByOptionSelectionHash(productId: string, hash: string): Promise<ProductVariant | null>;
	listForProduct(productId: string, audience?: CatalogAudience): Promise<ProductVariant[]>;
	/** Every variant of a product as the open step leaves it; `listForProduct` reads what was saved before the step. */
	listInStep(productId: string, context: TransactionContext): Promise<ProductVariant[]>;
	/** One read for a whole listing. */
	listForProducts(productIds: readonly string[], audience?: CatalogAudience): Promise<ProductVariant[]>;
	list(filter: VariantFilter): Promise<Paginated<ProductVariant>>;
	save(variant: ProductVariant, context?: TransactionContext): Promise<ProductVariant>;
	saveMany(variants: readonly ProductVariant[], context?: TransactionContext): Promise<ProductVariant[]>;
	deleteById(variantId: string, context?: TransactionContext): Promise<void>;
	/** Every variant of a product that is being deleted, also one a save added a moment before. */
	deleteForProduct(productId: string, context?: TransactionContext): Promise<void>;
}

/**
 * Bundles (`productBundles`).
 *
 * `isBundleProduct` exists specifically to enforce `DEC-BUNDLE-NESTING` at the write
 * path: before accepting a component, the use case asks whether the referenced product
 * is itself a bundle and rejects it if so. The schema cannot perform that lookup, so the
 * port must make it cheap and obvious.
 */
export interface ProductBundleRepository {
	findByProductId(productId: string, audience?: CatalogAudience): Promise<ProductBundle | null>;
	/** Bundles of these products (admin lists), any status. */
	listByProductIds(productIds: readonly string[]): Promise<ProductBundle[]>;
	/** Every bundle that holds this product as a piece or an extra: "Used in", and the worker's stock refresh. */
	listContaining(productId: string): Promise<ProductBundle[]>;
	/** Every bundle with a level filled from one of these categories (its pieces are read live, so none is listed). */
	listFilledFrom(categoryIds: readonly string[]): Promise<ProductBundle[]>;
	/** How many bundles price themselves with this method (the method list's "Used by"). */
	countUsingMethod(methodId: string): Promise<number>;
	/** True when the product is backed by a bundle — the nesting guard. */
	isBundleProduct(productId: string): Promise<boolean>;
	save(bundle: ProductBundle, context?: TransactionContext): Promise<ProductBundle>;
	/** Puts the set on the shop with its product, and changes nothing else of it. */
	putLive(bundleId: string, context?: TransactionContext): Promise<void>;
	/** The bundle of this product, any status, with the revision its worked-out stock is saved against. */
	readForStock(productId: string): Promise<{ bundle: ProductBundle; stockRevision: number } | null>;
	/**
	 * Saves only the worked-out stock (V3), so a stock move never rewrites the set, and only while the bundle still has
	 * the revision it was read with; answers whether it did. Two copies working one set out at once therefore never
	 * leave the older answer: the one refused reads the pieces again.
	 */
	saveStock(productId: string, stock: NonNullable<ProductBundle['stock']>, stockRevision: number): Promise<boolean>;
	deleteById(bundleId: string, context?: TransactionContext): Promise<void>;
}

/** Products › Bundle price methods: the "Set price is" list, made in the method builder (owner, 22 Nov 2026). */
export interface BundlePriceMethodRepository {
	list(): Promise<BundlePriceMethod[]>;
	findById(id: string): Promise<BundlePriceMethod | null>;
	findByCode(code: string): Promise<BundlePriceMethod | null>;
	save(method: BundlePriceMethod): Promise<BundlePriceMethod>;
	/**
	 * Holds the method for the save of a set priced by it, in that save's step. Deleting it at the same moment meets the
	 * hold, so whichever comes later runs again with what the other saved. False when the method is gone.
	 */
	hold(id: string): Promise<boolean>;
	deleteById(id: string): Promise<void>;
}

export interface RelationFilter extends PageQuery {
	sourceProductId?: string;
	relationType?: ProductRelation['relationType'];
	surface?: ProductRelation['surfaces'][number];
	audience?: CatalogAudience;
}

/**
 * Merchandising relations (`productRelations`).
 *
 * A public read must only return relations whose TARGET is live, which is why the
 * audience is part of the query rather than a post-filter a caller might skip.
 * `disableForTarget` implements the locked auto-pause when a target leaves `live`.
 */
export interface ProductRelationRepository {
	listForProduct(filter: RelationFilter): Promise<ProductRelation[]>;
	save(relation: ProductRelation, context?: TransactionContext): Promise<ProductRelation>;
	/** Replaces the analytics-sourced rows of one insight set atomically. */
	replaceFromInsightSet(
		input: { insightSetId: string; relations: readonly ProductRelation[] },
		context?: TransactionContext,
	): Promise<number>;
	/** Auto-pause: disables every relation pointing at a target that is no longer live. */
	disableForTarget(targetId: string, context?: TransactionContext): Promise<number>;
	deleteById(relationId: string, context?: TransactionContext): Promise<void>;
}

export interface FaqFilter extends PageQuery {
	/** Only these items (Settings › Languages: a list filtered to what is missing in a language). */
	ids?: readonly string[];
	categoryId?: string;
	productId?: string;
	audience?: CatalogAudience;
}

/** Editorial FAQ (`faqEntries`). `resolveForSurface` applies scope matching and dedupe. */
export interface FaqRepository {
	findById(faqId: string): Promise<FaqEntry | null>;
	list(filter: FaqFilter): Promise<Paginated<FaqEntry>>;
	/** Global + category + product entries for one page, deduped, in display order. */
	resolveForSurface(input: {
		categoryIds?: readonly string[];
		productId?: string;
		/** False leaves out the shop-wide questions (the product and category pages). Default true. */
		includeGlobal?: boolean;
	}): Promise<FaqEntry[]>;
	/** A product's own questions (product scope only), any status, in display order. */
	listForProduct(productId: string): Promise<FaqEntry[]>;
	save(entry: FaqEntry): Promise<FaqEntry>;
	deleteById(faqId: string): Promise<void>;
}

export interface QuestionFilter extends PageQuery {
	productId?: string;
	status?: ProductQuestion['status'];
	/** Words to find in the question, the asker's name or email (admin only). */
	search?: string;
}

/**
 * Product Q&A (`productQuestions`). Public reads must go through the answered-only path
 * and the public projection — a pending or rejected question is never visible, and the
 * asker's email never leaves the admin surface.
 */
export interface ProductQuestionRepository {
	findById(questionId: string): Promise<ProductQuestion | null>;
	listAnsweredForProduct(productId: string, page: PageQuery): Promise<Paginated<ProductQuestion>>;
	list(filter: QuestionFilter): Promise<Paginated<ProductQuestion>>;
	/** The same person asking the same thing, still unanswered. */
	findPendingDuplicate(input: {
		productId: string;
		askerEmail: string;
		question: string;
	}): Promise<ProductQuestion | null>;
	create(question: ProductQuestion): Promise<ProductQuestion>;
	answer(input: {
		questionId: string;
		answer: string;
		answeredByUserId: string;
		answeredAt: string;
	}): Promise<ProductQuestion | null>;
	updateStatus(questionId: string, status: ProductQuestion['status']): Promise<void>;
	deleteById(questionId: string): Promise<void>;
}

export interface ReviewFilter extends PageQuery {
	productId?: string;
	userId?: string;
	status?: Review['status'];
	rating?: number;
}

/**
 * Reviews and their aggregates.
 *
 * `hasVerifiedPurchase` backs the locked precondition that only a customer who actually
 * bought the product may review it; a product a stock-out note left out of the order whole was never delivered (`orderBrought`). `recomputeAggregate` must read APPROVED reviews only
 * — pending and rejected content must never influence the public rating or its SEO
 * markup — and it runs in the same transaction as the moderation decision that triggered
 * it, so the aggregate can never disagree with the reviews behind it.
 */
export interface ReviewRepository {
	findById(reviewId: string): Promise<Review | null>;
	listApprovedForProduct(productId: string, page: PageQuery): Promise<Paginated<Review>>;
	list(filter: ReviewFilter): Promise<Paginated<Review>>;
	/** Whether a delivered order brought this user this product. */
	hasVerifiedPurchase(input: { userId: string; productId: string }): Promise<boolean>;
	/** The newest delivered order that brought this user this product, or null. */
	findReviewableOrderId(input: { userId: string; productId: string }): Promise<string | null>;
	/** A customer's own review of one product, whatever its status (one per customer and product). */
	findByUserAndProduct(input: { userId: string; productId: string }): Promise<Review | null>;
	create(review: Review): Promise<Review>;
	/**
	 * The author's edit: new rating, text and photos, back to `pending` with the moderation
	 * fields cleared. Matches on the author, so another customer's id changes nothing.
	 */
	updateByAuthor(
		input: {
			reviewId: string;
			userId: string;
			rating: number;
			title: string | null;
			body: string;
			imageAssetIds: string[];
		},
		context?: TransactionContext,
	): Promise<Review | null>;
	moderate(
		input: {
			reviewId: string;
			status: Review['status'];
			moderatedByUserId: string;
			moderatedAt: string;
			note?: string;
			/** Replaces the photo list — a rejection clears it once the photos are deleted. */
			imageAssetIds?: string[];
		},
		context?: TransactionContext,
	): Promise<Review | null>;
	getAggregate(productId: string): Promise<RatingAggregate | null>;
	/**
	 * Recomputes from approved reviews only; returns the persisted aggregate. The product's
	 * own star summary (shown on cards and in search) is written in the same step.
	 */
	recomputeAggregate(productId: string, context?: TransactionContext): Promise<RatingAggregate>;
}

/** Where a walk of the waiting back-in-stock requests carries on: after this request. */
export interface StockAlertCursor {
	createdAt: string;
	id: string;
}

/**
 * Back-in-stock requests still waiting (owner, 23 Dec 2026): a tap adds one, the email removes it. At most one waits
 * per customer and variant.
 */
export interface StockAlertRepository {
	/**
	 * A new request, with an id of its own, so its email's key (`stock:<id>`) is never one an earlier request used. A
	 * repeat while one waits for the same customer and variant is a no-op.
	 */
	save(input: { customerId: string; productId: string; variantId: string; now: string }): Promise<void>;
	/** Waiting requests, oldest first, after `cursor`. */
	listPending(limit: number, cursor?: StockAlertCursor): Promise<StockAlert[]>;
	/**
	 * The email went: the request leaves the waiting list, and what Business Insights' demand score counts (its product,
	 * variant and when it was asked, not who asked) is kept in the sent list. Safe to call twice.
	 */
	markSent(alert: StockAlert, at: string): Promise<void>;
	/** Why the email could not go; the request keeps waiting and is tried again. */
	markFailed(alertId: string, error: string): Promise<void>;
}

export interface ProductInsightSetRepository {
	save(set: ProductInsightSet): Promise<ProductInsightSet>;
}

/**
 * What is stored about one public address in one language. Not the list of the shop's addresses: that is read from the
 * live products, categories and posts themselves, so an address needs no row here to be served or listed.
 */
export interface SeoRouteRepository {
	find(path: string, locale: string): Promise<SeoRoute | null>;
	/** The addresses search engines are asked not to list. */
	listNotIndexable(): Promise<SeoRoute[]>;
	save(route: SeoRoute): Promise<SeoRoute>;
}

/**
 * The turn every step takes that changes the list of old addresses (one row of the turns, as `gstReturnTurn`). Each
 * address is a row of its own, and where one leads is worked out from all the others, so without it two saves at the same
 * moment would point two addresses at each other, or leave two hops instead of one.
 */
export const OLD_ADDRESSES_TURN = 'old-addresses';

/**
 * Old addresses and where they lead (`seoRedirects`). `save` and `remove` take `OLD_ADDRESSES_TURN` in the transaction
 * they run in, so of two steps at once one runs again on what the other saved. Read the list in the same transaction.
 */
export interface SeoRedirectRepository {
	list(context?: TransactionContext): Promise<SeoRedirect[]>;
	findBySource(sourcePath: string, context?: TransactionContext): Promise<SeoRedirect | null>;
	save(row: SeoRedirect, context?: TransactionContext): Promise<SeoRedirect>;
	remove(sourcePath: string, context?: TransactionContext): Promise<void>;
}

/** A reusable add-on: its price and what it measures. A product may override the price. */
export interface AddonTemplateRow {
	code: string;
	label: Readonly<Record<string, string>>;
	priceINR: number;
	fields: Array<{
		code: string;
		label: Readonly<Record<string, string>>;
		unit: 'in' | 'cm';
		min: number | null;
		max: number | null;
		step: number | null;
	}>;
	sizeGuide: Array<{ size: string; values: Readonly<Record<string, number>> }>;
	/** When it was last saved, as the store keeps it: the form of the admin names it. */
	updatedAt?: string;
}

export interface AddonTemplateRepository {
	list(): Promise<AddonTemplateRow[]>;
	findByCode(code: string): Promise<AddonTemplateRow | null>;
	save(row: AddonTemplateRow): Promise<AddonTemplateRow>;
	/**
	 * Takes the template for a product about to name it, in the caller's transaction; false when it is not there. It
	 * writes to the template, so a delete of it at the same moment runs again and finds the product.
	 */
	claim(code: string): Promise<boolean>;
	remove(code: string): Promise<void>;
}

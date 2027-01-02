import type { BundlePriceMethod, ProductBundle, ProductRelation, ProductVariant } from '@saha-textile/contracts';
import {
	earliestOpenEnd,
	resolveProductStatusFilter,
	type BundlePriceMethodRepository,
	type CatalogAudience,
	type Paginated,
	type ProductBundleRepository,
	type ProductRelationRepository,
	type ProductVariantRepository,
	type RelationFilter,
	type TransactionContext,
	type VariantFilter,
} from '@saha-textile/core-domain';

import {
	BundlePriceMethodModel,
	type BundlePriceMethodDoc,
	ProductBundleModel,
	type ProductBundleDoc,
	ProductRelationModel,
	type ProductRelationDoc,
	ProductVariantModel,
	type ProductVariantDoc,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';

const iso = (value?: Date): string | undefined => (value ? new Date(value).toISOString() : undefined);
const isoOrNull = (value?: Date | null): string | null => (value ? new Date(value).toISOString() : null);

/** Fails closed: an omitted audience is `public`, so only `live` rows are visible. */
function statusClause(audience: CatalogAudience = 'public') {
	const statuses = resolveProductStatusFilter(audience);
	return statuses === undefined ? {} : { status: { $in: statuses } };
}

/**
 * A variant's own picture as the domain carries it: both keys, always. A row whose picture was set before
 * 17 Nov 2026 has no version key (A-32); a missing one is `null`, none chosen, which is what a picture saved
 * today without a chosen version stores. A row without a picture has none.
 */
const toVariantMedia = (media: ProductVariantDoc['media']): ProductVariant['media'] =>
	media
		? { primaryAssetId: media.primaryAssetId ?? null, primaryVersionId: media.primaryVersionId ?? null }
		: undefined;

/** The variant's stored dimensions, key by key: the contract carries all four, `null` when not set. */
const toShippingProfile = (profile: ProductVariantDoc['shippingProfile']): ProductVariant['shippingProfile'] =>
	profile
		? {
				weightGrams: profile.weightGrams ?? null,
				lengthCm: profile.lengthCm ?? null,
				widthCm: profile.widthCm ?? null,
				heightCm: profile.heightCm ?? null,
			}
		: undefined;

/** The variant's HSN and tax class, key by key, `null` when not set. */
const toTaxProfile = (profile: ProductVariantDoc['taxProfile']): ProductVariant['taxProfile'] =>
	profile ? { hsnCode: profile.hsnCode ?? null, taxClassId: profile.taxClassId ?? null } : undefined;

const toVariant = (doc: ProductVariantDoc): ProductVariant => ({
	id: doc._id,
	productId: doc.productId,
	sku: doc.sku,
	status: doc.status as ProductVariant['status'],
	optionSelections: doc.optionSelections ?? [],
	optionSelectionHash: doc.optionSelectionHash,
	isBaseVariant: doc.isBaseVariant ?? false,
	priceINR: doc.priceINR,
	compareAtPriceINR: doc.compareAtPriceINR ?? null,
	salePriceINR: doc.salePriceINR ?? null,
	stock: {
		tracked: doc.stock?.tracked ?? true,
		quantity: doc.stock?.quantity ?? 0,
		held: doc.stock?.held ?? 0,
		reserved: doc.stock?.reserved ?? 0,
		// §2, decision 4: only when some free stock sits at a location that doesn't ship online.
		...(doc.stock?.offWebsite ? { offWebsite: doc.stock.offWebsite } : {}),
		lowStockThreshold: doc.stock?.lowStockThreshold ?? null,
		allowBackorder: doc.stock?.allowBackorder ?? false,
	},
	shippingProfile: toShippingProfile(doc.shippingProfile),
	taxProfile: toTaxProfile(doc.taxProfile),
	media: toVariantMedia(doc.media),
	barcode: doc.barcode ?? null,
	createdAt: iso(doc.createdAt),
	updatedAt: iso(doc.updatedAt),
});

/**
 * A catalogue save of a variant. On-hand and held move only through stock documents (purchase
 * entries, returns, adjustments, counts, opening stock) via the guarded ledger update, so a save
 * from the product form never overwrites them: they are written once, when the row is created.
 */
function variantWrite(variant: ProductVariant) {
	const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, stock, ...rest } = variant;
	return {
		$set: {
			...rest,
			'stock.tracked': stock.tracked,
			'stock.lowStockThreshold': stock.lowStockThreshold,
			'stock.allowBackorder': stock.allowBackorder,
		},
		$setOnInsert: { 'stock.quantity': stock.quantity, 'stock.held': 0, 'stock.reserved': 0 },
	};
}

export class MongoProductVariantRepository implements ProductVariantRepository {
	async findById(variantId: string, audience: CatalogAudience = 'public'): Promise<ProductVariant | null> {
		const doc = await ProductVariantModel.findOne({ _id: variantId, ...statusClause(audience) })
			.lean<ProductVariantDoc>()
			.exec();
		return doc ? toVariant(doc) : null;
	}

	async findBySku(sku: string, audience: CatalogAudience = 'public'): Promise<ProductVariant | null> {
		const doc = await ProductVariantModel.findOne({ sku, ...statusClause(audience) })
			.lean<ProductVariantDoc>()
			.exec();
		return doc ? toVariant(doc) : null;
	}

	/** The duplicate guard used when generating or regenerating a variant matrix. */
	async findByOptionSelectionHash(productId: string, hash: string): Promise<ProductVariant | null> {
		const doc = await ProductVariantModel.findOne({ productId, optionSelectionHash: hash })
			.lean<ProductVariantDoc>()
			.exec();
		return doc ? toVariant(doc) : null;
	}

	async listForProduct(productId: string, audience: CatalogAudience = 'public'): Promise<ProductVariant[]> {
		const docs = await ProductVariantModel.find({ productId, ...statusClause(audience) })
			.lean<ProductVariantDoc[]>()
			.exec();
		return docs.map(toVariant);
	}

	async listInStep(productId: string, context: TransactionContext): Promise<ProductVariant[]> {
		const docs = await ProductVariantModel.find({ productId }, null, { session: sessionFrom(context) })
			.lean<ProductVariantDoc[]>()
			.exec();
		return docs.map(toVariant);
	}

	async listForProducts(
		productIds: readonly string[],
		audience: CatalogAudience = 'public',
	): Promise<ProductVariant[]> {
		const docs = await ProductVariantModel.find({ productId: { $in: productIds }, ...statusClause(audience) })
			.lean<ProductVariantDoc[]>()
			.exec();
		return docs.map(toVariant);
	}

	async list(filter: VariantFilter): Promise<Paginated<ProductVariant>> {
		const query: Record<string, unknown> = { ...statusClause(filter.audience) };
		if (filter.productId) query.productId = filter.productId;
		if (filter.purchasableOnly) {
			// Purchasable = live AND (untracked OR free to sell OR backorder is allowed). Held
			// pieces are on hand but not for sale.
			query.$or = [
				{ 'stock.tracked': false },
				{ $expr: { $gt: [{ $subtract: ['$stock.quantity', { $ifNull: ['$stock.held', 0] }] }, 0] } },
				{ 'stock.allowBackorder': true },
			];
		}

		const page = filter.page && filter.page > 0 ? filter.page : 1;
		const pageSize = filter.pageSize && filter.pageSize > 0 ? filter.pageSize : 20;

		const [docs, total] = await Promise.all([
			ProductVariantModel.find(query)
				.sort({ _id: 1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<ProductVariantDoc[]>()
				.exec(),
			ProductVariantModel.countDocuments(query).exec(),
		]);

		return { items: docs.map(toVariant), total, page, pageSize };
	}

	async save(variant: ProductVariant, context?: TransactionContext): Promise<ProductVariant> {
		await ProductVariantModel.findByIdAndUpdate(variant.id, variantWrite(variant), {
			upsert: true,
			setDefaultsOnInsert: true,
			session: sessionFrom(context),
		}).exec();
		return variant;
	}

	/**
	 * Bulk save for matrix regeneration. Takes the transaction context because a product
	 * must never be left half-migrated between axis sets — either the whole new matrix
	 * lands or none of it does.
	 */
	async saveMany(variants: readonly ProductVariant[], context?: TransactionContext): Promise<ProductVariant[]> {
		const session = sessionFrom(context);
		const operations = variants.map((variant) => ({
			updateOne: { filter: { _id: variant.id }, update: variantWrite(variant), upsert: true },
		}));
		await ProductVariantModel.bulkWrite(operations as Parameters<typeof ProductVariantModel.bulkWrite>[0], {
			session,
		});
		return [...variants];
	}

	async deleteById(variantId: string, context?: TransactionContext): Promise<void> {
		await ProductVariantModel.deleteOne({ _id: variantId }, { session: sessionFrom(context) }).exec();
	}

	async deleteForProduct(productId: string, context?: TransactionContext): Promise<void> {
		await ProductVariantModel.deleteMany({ productId }, { session: sessionFrom(context) }).exec();
	}
}

const toBundle = (doc: ProductBundleDoc): ProductBundle =>
	({
		id: doc._id,
		productId: doc.productId,
		levels: doc.levels ?? [],
		extras: doc.extras ?? [],
		pricing: doc.pricing,
		saleWindow: doc.saleWindow ?? null,
		styledPhoto: doc.styledPhoto ?? null,
		dearerReason: doc.dearerReason ?? null,
		stock: doc.stock ?? null,
		status: doc.status,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	}) as ProductBundle;

/** Every product a bundle holds, as a piece or an extra. */
const memberIdsOf = (bundle: ProductBundle): string[] => [
	...new Set([...bundle.levels.flatMap((level) => level.items), ...bundle.extras].map((item) => item.productId)),
];

export class MongoProductBundleRepository implements ProductBundleRepository {
	async findByProductId(productId: string, audience: CatalogAudience = 'public'): Promise<ProductBundle | null> {
		const doc = await ProductBundleModel.findOne({ productId, ...statusClause(audience) })
			.session(sessionFrom() ?? null)
			.lean<ProductBundleDoc>()
			.exec();
		return doc ? toBundle(doc) : null;
	}

	async listByProductIds(productIds: readonly string[]): Promise<ProductBundle[]> {
		if (productIds.length === 0) return [];
		const docs = await ProductBundleModel.find({ productId: { $in: [...productIds] } })
			.lean<ProductBundleDoc[]>()
			.exec();
		return docs.map(toBundle);
	}

	async listContaining(productId: string): Promise<ProductBundle[]> {
		const docs = await ProductBundleModel.find({ memberIds: productId }).lean<ProductBundleDoc[]>().exec();
		return docs.map(toBundle);
	}

	async listFilledFrom(categoryIds: readonly string[]): Promise<ProductBundle[]> {
		if (categoryIds.length === 0) return [];
		const docs = await ProductBundleModel.find({
			levels: { $elemMatch: { 'source.kind': 'category', 'source.categoryId': { $in: [...categoryIds] } } },
		})
			.lean<ProductBundleDoc[]>()
			.exec();
		return docs.map(toBundle);
	}

	async countUsingMethod(methodId: string): Promise<number> {
		return ProductBundleModel.countDocuments({ methodId })
			.session(sessionFrom() ?? null)
			.exec();
	}

	/**
	 * The `DEC-BUNDLE-NESTING` write guard. A schema cannot look up whether a referenced
	 * product is itself a bundle, so the use case asks this before accepting a component.
	 * Deliberately status-agnostic: a DRAFT bundle is still a bundle, and allowing it to be
	 * nested now would create an invalid tree the moment it goes live.
	 */
	async isBundleProduct(productId: string): Promise<boolean> {
		return (await ProductBundleModel.countDocuments({ productId }).exec()) > 0;
	}

	async save(bundle: ProductBundle, context?: TransactionContext): Promise<ProductBundle> {
		const { id, createdAt: _created, updatedAt: _updated, ...rest } = bundle as ProductBundle & { id: string };
		await ProductBundleModel.findByIdAndUpdate(
			id,
			{
				$set: { ...rest, memberIds: memberIdsOf(bundle), methodId: bundle.pricing.methodId },
				// A stock worked out from the set as it was before this save is refused, and worked out again.
				$inc: { stockRevision: 1 },
			},
			{ upsert: true, setDefaultsOnInsert: true, session: sessionFrom(context) },
		).exec();
		return bundle;
	}

	async putLive(bundleId: string, context?: TransactionContext): Promise<void> {
		await ProductBundleModel.updateOne(
			{ _id: bundleId },
			{ $set: { status: 'live' } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async readForStock(productId: string): Promise<{ bundle: ProductBundle; stockRevision: number } | null> {
		const doc = await ProductBundleModel.findOne({ productId }).lean<ProductBundleDoc>().exec();
		return doc ? { bundle: toBundle(doc), stockRevision: doc.stockRevision ?? 0 } : null;
	}

	async saveStock(
		productId: string,
		stock: NonNullable<ProductBundle['stock']>,
		stockRevision: number,
	): Promise<boolean> {
		const saved = await ProductBundleModel.updateOne(
			// `null` also finds a row from before the revision was kept.
			{ productId, stockRevision: stockRevision === 0 ? { $in: [0, null] } : stockRevision },
			{ $set: { stock }, $inc: { stockRevision: 1 } },
		).exec();
		return saved.matchedCount === 1;
	}

	async deleteById(bundleId: string, context?: TransactionContext): Promise<void> {
		await ProductBundleModel.deleteOne({ _id: bundleId }, { session: sessionFrom(context) }).exec();
	}
}

const toMethod = (doc: BundlePriceMethodDoc): BundlePriceMethod =>
	({
		id: doc._id,
		code: doc.code,
		name: doc.name,
		help: doc.help,
		inputs: doc.inputs ?? [],
		base: doc.base,
		rules: doc.rules ?? [],
		combine: doc.combine,
		active: doc.active !== false,
		seeded: doc.seeded === true,
		version: doc.version ?? 1,
		sortOrder: doc.sortOrder ?? 0,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	}) as BundlePriceMethod;

export class MongoBundlePriceMethodRepository implements BundlePriceMethodRepository {
	async list(): Promise<BundlePriceMethod[]> {
		const docs = await BundlePriceMethodModel.find({})
			.sort({ sortOrder: 1, _id: 1 })
			.lean<BundlePriceMethodDoc[]>()
			.exec();
		return docs.map(toMethod);
	}

	async findById(id: string): Promise<BundlePriceMethod | null> {
		const doc = await BundlePriceMethodModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<BundlePriceMethodDoc>()
			.exec();
		return doc ? toMethod(doc) : null;
	}

	async findByCode(code: string): Promise<BundlePriceMethod | null> {
		const doc = await BundlePriceMethodModel.findOne({ code }).lean<BundlePriceMethodDoc>().exec();
		return doc ? toMethod(doc) : null;
	}

	async save(method: BundlePriceMethod): Promise<BundlePriceMethod> {
		const { id, createdAt: _created, updatedAt: _updated, ...rest } = method;
		await BundlePriceMethodModel.findByIdAndUpdate(
			id,
			{ $set: rest },
			{ upsert: true, setDefaultsOnInsert: true, session: sessionFrom() },
		).exec();
		return method;
	}

	async hold(id: string): Promise<boolean> {
		// Nothing of the method itself changed, so the time of its last change stays.
		const held = await BundlePriceMethodModel.updateOne(
			{ _id: id },
			{ $inc: { claims: 1 } },
			{ session: sessionFrom(), timestamps: false },
		).exec();
		return held.matchedCount > 0;
	}

	async deleteById(id: string): Promise<void> {
		await BundlePriceMethodModel.deleteOne({ _id: id }, { session: sessionFrom() }).exec();
	}
}

const toRelation = (doc: ProductRelationDoc): ProductRelation =>
	({
		id: doc._id,
		sourceProductId: doc.sourceProductId,
		relationType: doc.relationType,
		targetType: doc.targetType,
		targetId: doc.targetId,
		surfaces: doc.surfaces,
		rank: doc.rank ?? 0,
		source: doc.source,
		insightSetId: doc.insightSetId ?? null,
		reason: doc.reason ?? null,
		startsAt: isoOrNull(doc.startsAt),
		endsAt: isoOrNull(doc.endsAt),
		status: doc.status,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	}) as ProductRelation;

export class MongoProductRelationRepository implements ProductRelationRepository {
	async listForProduct(filter: RelationFilter): Promise<ProductRelation[]> {
		const query: Record<string, unknown> = { ...statusClause(filter.audience) };
		if (filter.sourceProductId) query.sourceProductId = filter.sourceProductId;
		if (filter.relationType) query.relationType = filter.relationType;
		if (filter.surface) query.surfaces = filter.surface;

		// A scheduled relation is only surfaced inside its window.
		const now = new Date();
		query.$and = [
			{ $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
			{ $or: [{ endsAt: null }, { endsAt: { $gte: earliestOpenEnd(now) } }] },
		];

		const docs = await ProductRelationModel.find(query)
			.sort({ rank: 1 })
			.limit(filter.pageSize && filter.pageSize > 0 ? filter.pageSize : 24)
			.session(sessionFrom() ?? null)
			.lean<ProductRelationDoc[]>()
			.exec();
		return docs.map(toRelation);
	}

	async save(relation: ProductRelation, context?: TransactionContext): Promise<ProductRelation> {
		const { id, ...rest } = relation as ProductRelation & { id: string };
		await ProductRelationModel.findByIdAndUpdate(
			id,
			{ $set: rest },
			{ upsert: true, setDefaultsOnInsert: true, session: sessionFrom(context) },
		).exec();
		return relation;
	}

	/**
	 * Replaces one weekly insight set atomically: the old rows disappear and the new ones
	 * land together, so a storefront rail never renders a half-updated mix of two runs.
	 */
	async replaceFromInsightSet(
		input: { insightSetId: string; relations: readonly ProductRelation[] },
		context?: TransactionContext,
	): Promise<number> {
		const session = sessionFrom(context);
		await ProductRelationModel.deleteMany({ source: 'insight_set' }, { session }).exec();
		if (input.relations.length === 0) return 0;

		await ProductRelationModel.insertMany(
			input.relations.map((relation) => {
				const { id, startsAt, endsAt, ...rest } = relation;
				return {
					_id: id,
					...rest,
					startsAt: startsAt ? new Date(startsAt) : null,
					endsAt: endsAt ? new Date(endsAt) : null,
				};
			}),
			{ session },
		);
		return input.relations.length;
	}

	/** Auto-pause: a target that is no longer live must stop appearing in other rails. */
	async disableForTarget(targetId: string, context?: TransactionContext): Promise<number> {
		const result = await ProductRelationModel.updateMany(
			{ targetId, status: 'live' },
			{ $set: { status: 'disabled' } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount;
	}

	async deleteById(relationId: string, context?: TransactionContext): Promise<void> {
		await ProductRelationModel.deleteOne({ _id: relationId }, { session: sessionFrom(context) }).exec();
	}
}

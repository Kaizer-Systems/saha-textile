import type { AttributeDefinition, Product } from '@saha-textile/contracts';
import {
	type CatalogAudience,
	type Paginated,
	type ProductFilter,
	type ProductRepository,
	type ProductStanding,
	resolveProductStatusFilter,
	type CategorySummary,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { toProduct } from '../mappers';
import { type ProductDoc, ProductModel, ProductVariantModel } from '../models/index';
import { AddonTemplateModel } from '../models/merchandising.model';
import { sessionFrom } from '../transaction-manager';

function escapeRegex(input: string): string {
	return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds the status clause for a query. The audience defaults to `public`, so a
 * caller that forgets to pass one gets the storefront-visible set — hiding data, never
 * leaking it. An empty allow-list (a public caller asking for `draft`) is expressed as
 * `$in: []`, which matches nothing.
 */
function statusClause(audience: CatalogAudience | undefined, requested?: Product['status']) {
	const statuses = resolveProductStatusFilter(audience ?? 'public', requested);
	return statuses === undefined ? {} : { status: { $in: statuses } };
}

/**
 * What shoppers may find: live AND shown on the shop (D5). Lists, slugs and the sitemap use this; a read by id
 * does not, because a hidden product is still sold as a set piece, an extra or a free item.
 */
function shopClause(audience: CatalogAudience | undefined, requested?: Product['status']) {
	const base = statusClause(audience, requested);
	return (audience ?? 'public') === 'public' ? { ...base, showOnShop: { $ne: false } } : base;
}

/** What differs between two versions of one record; a field that is undefined in the second is left out. */
function differing<T extends object>(before: T, after: T): Partial<T> {
	const found: Partial<T> = {};
	for (const key of Object.keys(after) as Array<keyof T>)
		if (after[key] !== undefined && JSON.stringify(before[key]) !== JSON.stringify(after[key]))
			found[key] = after[key];
	return found;
}

/** The same, under the part of the product it belongs to: `lifecycle.liveAt`, `media.gallery`. */
const under = (part: 'lifecycle' | 'media', fields: object): Record<string, unknown> =>
	Object.fromEntries(Object.entries(fields).map(([key, value]) => [`${part}.${key}`, value]));

export class MongoProductRepository implements ProductRepository {
	async findById(id: string, audience: CatalogAudience = 'public'): Promise<Product | null> {
		const doc = await ProductModel.findOne({ _id: id, ...statusClause(audience) })
			.lean<ProductDoc>()
			.exec();
		return doc ? toProduct(doc) : null;
	}

	async findBySlug(slug: string, audience: CatalogAudience = 'public'): Promise<Product | null> {
		const doc = await ProductModel.findOne({ slug, ...shopClause(audience) })
			.lean<ProductDoc>()
			.exec();
		return doc ? toProduct(doc) : null;
	}

	async categorySummaries(): Promise<CategorySummary[]> {
		const rows = await ProductModel.aggregate<{ _id: string; count: number; cover: string | null }>([
			{ $match: shopClause('public') },
			{ $sort: { _id: 1 } },
			{ $unwind: '$categoryIds' },
			{
				$group: {
					_id: '$categoryIds',
					count: { $sum: 1 },
					cover: { $first: { $arrayElemAt: ['$media.gallery', 0] } },
				},
			},
		]).exec();
		return rows.map((row) => ({ categoryId: row._id, productCount: row.count, coverAssetId: row.cover ?? null }));
	}

	async list(filter: ProductFilter): Promise<Paginated<Product>> {
		const query: Record<string, unknown> = { ...shopClause(filter.audience, filter.status) };
		const admin = filter.audience === 'admin';
		if (filter.type) query.type = filter.type;
		if (filter.shop === 'hidden') query.showOnShop = false;
		if (filter.shop === 'shown') query.showOnShop = { $ne: false };
		if (filter.categoryId) query.categoryIds = filter.categoryId;
		if (filter.categoryIds && filter.categoryIds.length > 0) query.categoryIds = { $in: filter.categoryIds };
		if (filter.featured) query.featured = true;
		if (filter.onSale) query.onSale = true;
		if (filter.insight) query.insightBadges = filter.insight;
		// Tags are for staff only: a public list neither filters by them nor finds a product by one.
		if (filter.tagIds && admin) query.tags = { $in: [...filter.tagIds] };
		if (filter.ids) query._id = { $in: [...filter.ids] };
		if (filter.search) {
			const rx = new RegExp(escapeRegex(filter.search), 'i');
			query.$or = [
				{ slug: rx },
				{ sku: rx },
				{ 'title.en': rx },
				...(admin && filter.searchTagIds?.length ? [{ tags: { $in: [...filter.searchTagIds] } }] : []),
			];
		}

		const page = filter.page && filter.page > 0 ? filter.page : 1;
		const pageSize = filter.pageSize && filter.pageSize > 0 ? filter.pageSize : 20;

		const [docs, total] = await Promise.all([
			ProductModel.find(query)
				// `_id` breaks ties. Rows sharing a date otherwise repeat across pages and others go missing.
				.sort({ createdAt: -1, _id: 1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<ProductDoc[]>()
				.exec(),
			ProductModel.countDocuments(query).exec(),
		]);

		return { items: docs.map(toProduct), total, page, pageSize };
	}

	async listAfter(id: string, limit: number): Promise<Product[]> {
		const docs = await ProductModel.find({ _id: { $gt: id } })
			.sort({ _id: 1 })
			.limit(limit)
			.lean<ProductDoc[]>()
			.exec();
		return docs.map(toProduct);
	}

	async listStandings(
		which: { ids: readonly string[] } | { after: string; limit: number },
	): Promise<ProductStanding[]> {
		const found = ProductModel.find(
			{ _id: 'ids' in which ? { $in: [...which.ids] } : { $gt: which.after } },
			{ status: 1, showOnShop: 1, updatedAt: 1 },
		);
		const docs = await ('ids' in which ? found : found.sort({ _id: 1 }).limit(which.limit))
			.lean<Array<Pick<ProductDoc, '_id' | 'status' | 'showOnShop' | 'updatedAt'>>>()
			.exec();
		return docs.map((doc) => ({
			id: doc._id,
			status: doc.status,
			showOnShop: doc.showOnShop !== false,
			updatedAt: doc.updatedAt?.toISOString(),
		}));
	}

	async save(product: Product): Promise<Product> {
		const { id, tags, ...rest } = product;
		const doc = await ProductModel.findByIdAndUpdate(
			id,
			// A product already there keeps the tags it has: they change through the tag repository alone.
			{ $set: rest, $setOnInsert: { tags } },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session: sessionFrom() },
		)
			.lean<ProductDoc>()
			.exec();
		return toProduct(doc as ProductDoc);
	}

	async change(
		before: Product,
		after: Product,
		options: Parameters<ProductRepository['change']>[2] = {},
	): Promise<Product | null> {
		const { tags: _tags, lifecycle: _lifecycle, media: _media, ...fields } = differing(before, after);
		const { updatedAt, ...still } = options.while ?? {};
		const doc = await ProductModel.findOneAndUpdate(
			{ _id: before.id, ...still, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) },
			{
				$set: {
					...fields,
					...under('lifecycle', differing(before.lifecycle, after.lifecycle)),
					...under('media', differing(before.media, after.media)),
				},
			},
			{ returnDocument: 'after', session: sessionFrom(options.context) },
		)
			.lean<ProductDoc>()
			.exec();
		return doc ? toProduct(doc) : null;
	}

	async addReceived(id: string, units: number, context?: TransactionContext): Promise<void> {
		await ProductModel.updateOne(
			{ _id: id },
			{ $inc: { lifetimeUnitsReceived: units } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async leaveCollection(ids: readonly string[], context?: TransactionContext): Promise<void> {
		await ProductModel.updateMany(
			{ _id: { $in: [...ids] }, 'replacementTarget.kind': 'collection' },
			{ $set: { replacementTarget: null } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async followReplacements(
		moves: readonly { from: string; to: string }[],
		context?: TransactionContext,
	): Promise<void> {
		const path = '$replacementTarget.path';
		// Copied value: a discontinued product names the page its visitors go to by its address, and this writes the
		// page's new one to it, in the step that gives the page that address.
		await ProductModel.updateMany(
			{ status: 'discontinued', 'replacementTarget.path': { $in: moves.map(({ from }) => from) } },
			[
				{
					$set: {
						'replacementTarget.path': {
							$switch: {
								branches: moves.map(({ from, to }) => ({
									case: { $eq: [path, from] },
									then: { $literal: to },
								})),
								default: path,
							},
						},
					},
				},
			],
			{ session: sessionFrom(context), updatePipeline: true },
		).exec();
	}

	async renameOption({ code, label, terms }: Pick<AttributeDefinition, 'code' | 'label' | 'terms'>): Promise<void> {
		// Copied value: a product keeps the names its options had when it was saved, and this writes the new ones to it.
		// Only the names are written, each where its own value stands in the product, whatever else is saved meanwhile.
		await ProductModel.updateMany(
			{ 'optionGroups.attributeCode': code },
			{
				$set: {
					'optionGroups.$[group].label': label,
					...Object.fromEntries(
						terms.map((term, at) => [`optionGroups.$[group].terms.$[term${at}].label`, term.label]),
					),
				},
			},
			{
				arrayFilters: [
					{ 'group.attributeCode': code },
					...terms.map((term, at) => ({ [`term${at}.code`]: term.code })),
				],
				session: sessionFrom(),
			},
		).exec();
	}

	async anyInCategory(categoryId: string, context?: TransactionContext): Promise<boolean> {
		const found = await ProductModel.exists({ categoryIds: categoryId })
			.session(sessionFrom(context) ?? null)
			.exec();
		return found !== null;
	}

	async storedCategoryIds(id: string): Promise<string[]> {
		const doc = await ProductModel.findById(id)
			.select('categoryIds')
			.session(sessionFrom() ?? null)
			.lean<Pick<ProductDoc, 'categoryIds'>>()
			.exec();
		return doc?.categoryIds ?? [];
	}

	async listByMainCategory(categoryId: string): Promise<Product[]> {
		const docs = await ProductModel.find({ 'categoryIds.0': categoryId }).lean<ProductDoc[]>().exec();
		return docs.map(toProduct);
	}

	async usingAddonTemplate(code: string): Promise<{ count: number; skus: string[] }> {
		const using = { addonTemplateCode: code, status: { $ne: 'discontinued' as const } };
		const session = sessionFrom() ?? null;
		const count = await ProductModel.countDocuments(using).session(session).exec();
		const first = await ProductModel.find(using, { sku: 1 })
			.sort({ _id: 1 })
			.limit(4)
			.session(session)
			.lean<Array<{ sku: string }>>()
			.exec();
		return { count, skus: first.map((row) => row.sku) };
	}

	async listLiveWithoutAddonTemplate(limit: number): Promise<Product[]> {
		const there = await AddonTemplateModel.distinct('code').exec();
		const docs = await ProductModel.find({
			...statusClause('public'),
			addonTemplateCode: { $type: 'string', $nin: there },
			'optionGroups.terms.requiresMeasurements': true,
		})
			.sort({ _id: 1 })
			.limit(limit)
			.lean<ProductDoc[]>()
			.exec();
		return docs.map(toProduct);
	}

	async liveHsnCodes(): Promise<string[]> {
		const own = await ProductModel.distinct('hsnCode', { ...statusClause('public'), hsnCode: { $type: 'string' } });
		const variants = await ProductVariantModel.distinct('taxProfile.hsnCode', {
			'taxProfile.hsnCode': { $type: 'string' },
		});
		return [...new Set([...own, ...variants])].filter((code): code is string => !!code);
	}

	async listLiveUnderHsn(filter: {
		codes: readonly string[];
		categoryIds: readonly string[];
		limit: number;
	}): Promise<Product[]> {
		const byVariant = await ProductVariantModel.distinct('productId', {
			'taxProfile.hsnCode': { $in: filter.codes, $type: 'string' },
		});
		const docs = await ProductModel.find({
			...statusClause('public'),
			type: { $ne: 'bundle' },
			$or: [
				{ hsnCode: { $in: filter.codes } },
				{ hsnCode: null, 'categoryIds.0': { $in: filter.categoryIds } },
				{ _id: { $in: byVariant } },
			],
		})
			.sort({ _id: 1 })
			.limit(filter.limit)
			.lean<ProductDoc[]>()
			.exec();
		return docs.map(toProduct);
	}

	async listWithVideos(): Promise<Product[]> {
		const docs = await ProductModel.find({ 'videos.0': { $exists: true } })
			.lean<ProductDoc[]>()
			.exec();
		return docs.map(toProduct);
	}

	async markVideos(videoIds: readonly string[], unavailableSince: string | null): Promise<void> {
		const theirs = {
			videoId: { $in: [...videoIds] },
			unavailableSince: unavailableSince ? { $eq: null } : { $ne: null },
		};
		await ProductModel.updateMany(
			{ videos: { $elemMatch: theirs } },
			{ $set: { 'videos.$[video].unavailableSince': unavailableSince } },
			{
				arrayFilters: [{ 'video.videoId': theirs.videoId, 'video.unavailableSince': theirs.unavailableSince }],
			},
		).exec();
	}

	async deleteById(id: string): Promise<void> {
		await ProductModel.deleteOne({ _id: id }, { session: sessionFrom() }).exec();
	}

	async setInsightBadges(input: { bestseller: readonly string[]; trending: readonly string[] }): Promise<void> {
		await ProductModel.updateMany(
			{ insightBadges: { $in: ['bestseller', 'trending'] } },
			{ $set: { insightBadges: [] } },
		).exec();
		for (const badge of ['bestseller', 'trending'] as const) {
			if (input[badge].length === 0) continue;
			await ProductModel.updateMany(
				{ _id: { $in: input[badge] } },
				{ $addToSet: { insightBadges: badge } },
			).exec();
		}
	}

	async listPublicSlugs(): Promise<string[]> {
		const docs = await ProductModel.find({ status: 'live', showOnShop: { $ne: false } })
			.select('slug')
			.lean<Array<{ slug: string }>>()
			.exec();
		return docs.map((doc) => doc.slug);
	}

	async findPublicSlugBySku(sku: string): Promise<string | null> {
		const doc = await ProductModel.findOne({ sku, status: 'live', showOnShop: { $ne: false } })
			.select('slug')
			.lean<{ slug: string } | null>()
			.exec();
		return doc?.slug ?? null;
	}
}

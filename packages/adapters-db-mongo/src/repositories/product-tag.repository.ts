import { ProductTag, type ProductTagOption, type ProductTagUse } from '@saha-textile/contracts';
import {
	earliestOpenEnd,
	productTagKey,
	type Paginated,
	type ProductTagFilter,
	type ProductTagRepository,
	type ProductTagSave,
} from '@saha-textile/core-domain';

import {
	CouponModel,
	ProductModel,
	ProductTagModel,
	ShopEventModel,
	type ProductTagDoc,
	type ShopEventDoc,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';
import { layoutsNaming } from './layouts-naming';

const toTag = (doc: ProductTagDoc): ProductTag =>
	ProductTag.parse({
		id: doc._id,
		name: doc.name,
		description: doc.description,
		revision: doc.revision,
		createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : undefined,
		updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : undefined,
	});

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean).slice(0, 8);

/** By name as people read it: case aside, and "Photo shoot 3" before "Photo shoot 10". */
const BY_NAME = { locale: 'en', numericOrdering: true } as const;

const isNameTaken = (error: unknown): boolean => {
	const refused = error as { code?: unknown; keyPattern?: Record<string, unknown> } | null;
	return refused?.code === 11000 && 'nameKey' in (refused.keyPattern ?? {});
};

export class MongoProductTagRepository implements ProductTagRepository {
	async list({ search, sort, direction, page, pageSize }: ProductTagFilter): Promise<Paginated<ProductTag>> {
		const words = wordsOf(search ?? '');
		const filter = words.length
			? {
					$and: words.map((word) => {
						const pattern = new RegExp(escape(word), 'i');
						return { $or: [{ name: pattern }, { description: pattern }] };
					}),
				}
			: {};
		const [docs, total] = await Promise.all([
			ProductTagModel.find(filter)
				.collation(BY_NAME)
				.sort({ [sort]: direction === 'asc' ? 1 : -1, _id: 1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<ProductTagDoc[]>()
				.exec(),
			ProductTagModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(toTag), total, page, pageSize };
	}

	async options(): Promise<ProductTagOption[]> {
		const docs = await ProductTagModel.find({}, { name: 1 })
			.collation(BY_NAME)
			.sort({ name: 1, _id: 1 })
			.lean<Array<Pick<ProductTagDoc, '_id' | 'name'>>>()
			.exec();
		return docs.map((doc) => ({ id: doc._id, name: doc.name }));
	}

	async findById(id: string): Promise<ProductTag | null> {
		const doc = await ProductTagModel.findById(id).lean<ProductTagDoc>().exec();
		return doc ? toTag(doc) : null;
	}

	async idsNamed(search: string): Promise<string[]> {
		const words = wordsOf(search);
		if (!words.length) return [];
		const docs = await ProductTagModel.find(
			{ $and: words.map((word) => ({ name: new RegExp(escape(word), 'i') })) },
			{ _id: 1 },
		)
			.lean<Array<Pick<ProductTagDoc, '_id'>>>()
			.exec();
		return docs.map((doc) => doc._id);
	}

	async save(tag: ProductTag, onRevision: number | null): Promise<ProductTagSave> {
		// The key is written with the name it comes from, so it never lags.
		const row = {
			name: tag.name,
			nameKey: productTagKey(tag.name),
			description: tag.description,
			revision: (onRevision ?? 0) + 1,
		};
		const session = sessionFrom();
		try {
			if (onRevision === null) {
				const added = await new ProductTagModel({ _id: tag.id, ...row }).save({ session });
				return { saved: true, tag: toTag(added.toObject<ProductTagDoc>()) };
			}
			const written = await ProductTagModel.findOneAndUpdate(
				{ _id: tag.id, revision: onRevision },
				{ $set: row },
				{ returnDocument: 'after', session },
			)
				.lean<ProductTagDoc>()
				.exec();
			return written ? { saved: true, tag: toTag(written) } : { saved: false, reason: 'stale' };
		} catch (error) {
			if (isNameTaken(error)) return { saved: false, reason: 'name_taken' };
			throw error;
		}
	}

	async hold(ids: readonly string[]): Promise<string[]> {
		const asked = [...new Set(ids)];
		if (!asked.length) return [];
		const session = sessionFrom();
		// The tag itself did not change, so the time of its last change stays.
		await ProductTagModel.updateMany(
			{ _id: { $in: asked } },
			{ $inc: { claims: 1 } },
			{ session, timestamps: false },
		).exec();
		const docs = await ProductTagModel.find({ _id: { $in: asked } }, { _id: 1 }, { session })
			.lean<Array<Pick<ProductTagDoc, '_id'>>>()
			.exec();
		const there = new Set(docs.map((doc) => doc._id));
		return asked.filter((id) => there.has(id));
	}

	async productCounts(ids: readonly string[]): Promise<Map<string, number>> {
		if (!ids.length) return new Map();
		const rows = await ProductModel.aggregate<{ _id: string; count: number }>([
			{ $match: { tags: { $in: [...ids] } } },
			{ $unwind: '$tags' },
			{ $match: { tags: { $in: [...ids] } } },
			{ $group: { _id: '$tags', count: { $sum: 1 } } },
		]).exec();
		return new Map(rows.map((row) => [row._id, row.count]));
	}

	async uses(ids: readonly string[], now: Date): Promise<Map<string, ProductTagUse[]>> {
		const asked = new Set(ids);
		const found = new Map<string, ProductTagUse[]>();
		if (!asked.size) return found;
		const note = (tagIds: readonly string[], use: ProductTagUse) => {
			for (const id of new Set(tagIds)) if (asked.has(id)) found.set(id, [...(found.get(id) ?? []), use]);
		};
		// One read after another: they share the caller's transaction, and a session takes one operation at a time.
		const session = sessionFrom();
		const events = await ShopEventModel.find(
			{
				$or: [
					{
						type: 'sale',
						status: { $in: ['draft', 'scheduled', 'live'] },
						'sale.tags.tagId': { $in: [...asked] },
					},
					{ type: 'launch', status: { $in: ['draft', 'scheduled'] }, 'launch.tagIds': { $in: [...asked] } },
					// A launch that is putting its items live at this moment has no report yet.
					{ type: 'launch', status: 'live', launchReport: null, 'launch.tagIds': { $in: [...asked] } },
				],
			},
			{ type: 1, name: 1, sale: 1, launch: 1 },
			{ session },
		)
			.sort({ name: 1, _id: 1 })
			.lean<Array<Pick<ShopEventDoc, '_id' | 'type' | 'name' | 'sale' | 'launch'>>>()
			.exec();
		for (const event of events) {
			const kind = event.type === 'sale' ? 'sale' : 'launch';
			const tagIds =
				kind === 'sale'
					? (event.sale as { tags: Array<{ tagId: string }> }).tags.map((line) => line.tagId)
					: (event.launch as { tagIds: string[] }).tagIds;
			note(tagIds, { kind, id: event._id, name: event.name });
		}
		const coupons = await CouponModel.find(
			{
				deletedAt: null,
				'scope.tagIds': { $in: [...asked] },
				$or: [{ validUntil: null }, { validUntil: { $gte: earliestOpenEnd(now).toISOString() } }],
			},
			{ code: 1, scope: 1 },
			{ session },
		)
			// A coupon's scope is stored as saved, so the schema names none of its fields.
			.setOptions({ strictQuery: false })
			.sort({ code: 1 })
			.lean<Array<{ _id: string; code: string; scope: { tagIds: string[] } }>>()
			.exec();
		for (const coupon of coupons)
			note(coupon.scope.tagIds, { kind: 'coupon', id: String(coupon._id), name: coupon.code });
		for (const { id, name, pageType, ids: named } of await layoutsNaming('tag', [...asked], now))
			note(named, { kind: 'page', id, name, pageType });
		return found;
	}

	async changeOnProduct(
		productId: string,
		change: { putOn: readonly string[]; takeOff: readonly string[] },
	): Promise<boolean> {
		const putOn = [...new Set(change.putOn)];
		const takeOff = [...change.takeOff];
		// The two filters hold back a write that would change nothing: a second press answers false.
		const result = await ProductModel.updateOne(
			{
				_id: productId,
				$or: [{ tags: { $in: takeOff } }, ...(putOn.length ? [{ tags: { $not: { $all: putOn } } }] : [])],
			},
			[
				{
					$set: {
						// The tags it keeps stay in their order; the new ones follow.
						tags: {
							$concatArrays: [
								{
									$filter: {
										input: '$tags',
										as: 'tag',
										cond: { $not: { $in: ['$$tag', { $literal: takeOff }] } },
									},
								},
								{
									$filter: {
										input: { $literal: putOn },
										as: 'tag',
										cond: { $not: { $in: ['$$tag', '$tags'] } },
									},
								},
							],
						},
					},
				},
			],
			{ session: sessionFrom(), timestamps: false, updatePipeline: true },
		).exec();
		return result.modifiedCount > 0;
	}

	async remove(id: string): Promise<number> {
		const options = { session: sessionFrom(), timestamps: false };
		const off = await ProductModel.updateMany({ tags: id }, { $pull: { tags: id } }, options).exec();
		await ProductTagModel.deleteOne({ _id: id }, { session: options.session }).exec();
		return off.modifiedCount;
	}
}

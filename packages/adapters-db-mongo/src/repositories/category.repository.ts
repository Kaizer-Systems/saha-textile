import type { Category } from '@saha-textile/contracts';
import type { CategoryPlace, CategoryRepository, CategoryUse, TransactionContext } from '@saha-textile/core-domain';

import { toCategory } from '../mappers';
import { type CategoryDoc, CategoryModel } from '../models/index';
import { sessionFrom } from '../transaction-manager';
import { categoryUses } from './category-uses';
import { categoriesMoved } from './insight-order-changes';

export class MongoCategoryRepository implements CategoryRepository {
	async findById(id: string): Promise<Category | null> {
		const doc = await CategoryModel.findById(id).lean<CategoryDoc>().exec();
		return doc ? toCategory(doc) : null;
	}

	async findBySlug(slug: string): Promise<Category | null> {
		const doc = await CategoryModel.findOne({ slug }).lean<CategoryDoc>().exec();
		return doc ? toCategory(doc) : null;
	}

	async listChildren(parentId: string | null): Promise<Category[]> {
		const docs = await CategoryModel.find({ parentId }).sort({ displayOrder: 1 }).lean<CategoryDoc[]>().exec();
		return docs.map(toCategory);
	}

	async tree(context?: TransactionContext): Promise<Category[]> {
		// Only by the context given, never by the step that happens to run: the sale prices and the search words keep
		// what they read here for everybody, and may be read again in the middle of any step.
		const docs = await CategoryModel.find()
			.sort({ depth: 1, displayOrder: 1 })
			.session(context ? (sessionFrom(context) ?? null) : null)
			.lean<CategoryDoc[]>()
			.exec();
		return docs.map(toCategory);
	}

	async save(category: Category): Promise<Category> {
		const { id, updatedAt: _updatedAt, ...rest } = category;
		const doc = await CategoryModel.findByIdAndUpdate(
			id,
			{ $set: rest },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session: sessionFrom() },
		)
			.lean<CategoryDoc>()
			.exec();
		return toCategory(doc as CategoryDoc);
	}

	async hold(ids: readonly string[], context?: TransactionContext): Promise<string[]> {
		const asked = [...new Set(ids)];
		if (!asked.length) return [];
		const session = sessionFrom(context);
		// Nothing of the category itself changed, so the time of its last change stays.
		await CategoryModel.updateMany(
			{ _id: { $in: asked } },
			{ $inc: { claims: 1 } },
			{ session, timestamps: false },
		).exec();
		const docs = await CategoryModel.find({ _id: { $in: asked } }, { _id: 1 }, { session })
			.lean<Array<Pick<CategoryDoc, '_id'>>>()
			.exec();
		const there = new Set(docs.map((doc) => doc._id));
		return asked.filter((id) => there.has(id));
	}

	uses(id: string, now: Date, context?: TransactionContext): Promise<CategoryUse[]> {
		return categoryUses(id, now, sessionFrom(context));
	}

	async savePlaces(places: readonly CategoryPlace[], context?: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		for (const { id, ancestors, path, depth } of places)
			await CategoryModel.updateOne({ _id: id }, { $set: { ancestors, path, depth } }, { session }).exec();
		await categoriesMoved(
			places.map((place) => place.id),
			session,
		);
	}

	async deleteById(id: string): Promise<void> {
		await CategoryModel.deleteOne({ _id: id }, { session: sessionFrom() }).exec();
	}
}

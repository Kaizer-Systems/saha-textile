import type { Category } from '@saha-textile/contracts';
import type { CategoryPlace, CategoryRepository, TransactionContext } from '@saha-textile/core-domain';

import { toCategory } from '../mappers';
import { type CategoryDoc, CategoryModel } from '../models/index';
import { sessionFrom } from '../transaction-manager';
import { categoriesMoved } from './insight-order-changes';

/**
 * The session of the context a read is given. Without one the read is never part of the step that happens to run: the
 * sale prices and the search words keep what they read here for everybody, and may be read again in the middle of any.
 */
const only = (context?: TransactionContext) => (context ? (sessionFrom(context) ?? null) : null);

export class MongoCategoryRepository implements CategoryRepository {
	async findById(id: string, context?: TransactionContext): Promise<Category | null> {
		const doc = await CategoryModel.findById(id).session(only(context)).lean<CategoryDoc>().exec();
		return doc ? toCategory(doc) : null;
	}

	async findBySlug(slug: string): Promise<Category | null> {
		const doc = await CategoryModel.findOne({ slug }).lean<CategoryDoc>().exec();
		return doc ? toCategory(doc) : null;
	}

	async listChildren(parentId: string | null, context?: TransactionContext): Promise<Category[]> {
		const docs = await CategoryModel.find({ parentId })
			.sort({ displayOrder: 1 })
			.session(only(context))
			.lean<CategoryDoc[]>()
			.exec();
		return docs.map(toCategory);
	}

	async tree(context?: TransactionContext): Promise<Category[]> {
		const docs = await CategoryModel.find()
			.sort({ depth: 1, displayOrder: 1 })
			.session(only(context))
			.lean<CategoryDoc[]>()
			.exec();
		return docs.map(toCategory);
	}

	async save(category: Category): Promise<Category> {
		const { id, ...rest } = category;
		const doc = await CategoryModel.findByIdAndUpdate(
			id,
			{ $set: rest },
			{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session: sessionFrom() },
		)
			.lean<CategoryDoc>()
			.exec();
		return toCategory(doc as CategoryDoc);
	}

	async hold(ids: readonly string[], context?: TransactionContext): Promise<void> {
		// Nothing of the category itself changed, so the time of its last change stays.
		await CategoryModel.updateMany(
			{ _id: { $in: [...ids] } },
			{ $inc: { claims: 1 } },
			{ session: sessionFrom(context), timestamps: false },
		).exec();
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

import { SearchTerm, type SearchTermStatus } from '@saha-textile/contracts';
import {
	searchTermNameKey,
	termWords,
	type Paginated,
	type SearchTermFilter,
	type SearchTermRepository,
	type SearchTermSave,
} from '@saha-textile/core-domain';
import type { HydratedDocument } from 'mongoose';

import { SearchTermModel, type SearchTermDoc } from '../models/index';
import { sessionFrom } from '../transaction-manager';

/** The contract fills a missing list or status, so an old row without them still reads. */
const toTerm = (doc: SearchTermDoc): SearchTerm =>
	SearchTerm.parse({
		id: doc._id,
		name: doc.name ?? {},
		spellings: doc.spellings,
		categoryIds: doc.categoryIds,
		productIds: doc.productIds,
		status: doc.status,
		revision: doc.revision ?? 0,
		createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : undefined,
		updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : undefined,
	});

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** That version of a word; a word saved before versions were kept is version 0. */
const onVersion = (id: string, revision: number) => ({
	_id: id,
	revision: revision === 0 ? { $in: [0, null] } : revision,
});

const isNameTaken = (error: unknown): boolean => {
	const refused = error as { code?: unknown; keyPattern?: Record<string, unknown> } | null;
	return refused?.code === 11000 && 'nameKey' in (refused.keyPattern ?? {});
};

export class MongoSearchTermRepository implements SearchTermRepository {
	async list({ search, status, ids, page, pageSize }: SearchTermFilter): Promise<Paginated<SearchTerm>> {
		const words = (search ?? '').toLocaleLowerCase('en').split(/\s+/).filter(Boolean);
		const filter = {
			...(status ? { status } : {}),
			...(ids ? { _id: { $in: [...ids] } } : {}),
			...(words.length ? { $and: words.map((word) => ({ searchText: { $regex: escape(word) } })) } : {}),
		};
		const [docs, total] = await Promise.all([
			SearchTermModel.find(filter)
				.sort({ updatedAt: -1, _id: 1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<SearchTermDoc[]>()
				.exec(),
			SearchTermModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(toTerm), total, page, pageSize };
	}

	async listLive(): Promise<SearchTerm[]> {
		const docs = await SearchTermModel.find({ status: 'live' }).sort({ _id: 1 }).lean<SearchTermDoc[]>().exec();
		return docs.map(toTerm);
	}

	async findById(id: string): Promise<SearchTerm | null> {
		const doc = await SearchTermModel.findById(id).lean<SearchTermDoc>().exec();
		return doc ? toTerm(doc) : null;
	}

	async findManyByIds(ids: readonly string[]): Promise<SearchTerm[]> {
		if (!ids.length) return [];
		const docs = await SearchTermModel.find({ _id: { $in: [...ids] } })
			.lean<SearchTermDoc[]>()
			.exec();
		return docs.map(toTerm);
	}

	async save(term: SearchTerm, onRevision: number | null): Promise<SearchTermSave> {
		const { id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = term;
		// The list's search text and the name's key are written with the names they come from, so they never lag.
		const row = {
			...rest,
			searchText: termWords(term).join(' '),
			nameKey: searchTermNameKey(term),
			revision: (onRevision ?? 0) + 1,
		};
		try {
			if (onRevision === null) {
				const [added] = await SearchTermModel.create([{ _id: id, ...row }], { session: sessionFrom() });
				return { saved: true, term: toTerm((added as HydratedDocument<SearchTermDoc>).toObject()) };
			}
			const written = await SearchTermModel.findOneAndUpdate(
				onVersion(id, onRevision),
				{ $set: row },
				{ returnDocument: 'after', session: sessionFrom() },
			)
				.lean<SearchTermDoc>()
				.exec();
			return written ? { saved: true, term: toTerm(written) } : { saved: false, reason: 'stale' };
		} catch (error) {
			if (isNameTaken(error)) return { saved: false, reason: 'name_taken' };
			throw error;
		}
	}

	async setStatus(id: string, status: SearchTermStatus, onRevision: number): Promise<boolean> {
		const written = await SearchTermModel.updateOne(
			onVersion(id, onRevision),
			{ $set: { status, revision: onRevision + 1 } },
			{ session: sessionFrom() },
		).exec();
		return written.matchedCount > 0;
	}

	async listSharing(words: readonly string[], exceptId: string): Promise<SearchTerm[]> {
		if (!words.length) return [];
		const docs = await SearchTermModel.find({
			_id: { $ne: exceptId },
			$or: words.map((word) => ({ searchText: { $regex: escape(word) } })),
		})
			.sort({ _id: 1 })
			.lean<SearchTermDoc[]>()
			.exec();
		// The text runs the words together, so a hit is only a candidate until a whole word matches.
		const wanted = new Set(words);
		return docs.map(toTerm).filter((term) => termWords(term).some((word) => wanted.has(word)));
	}

	async remove(id: string): Promise<void> {
		await SearchTermModel.deleteOne({ _id: id }, { session: sessionFrom() }).exec();
	}
}

import { PaperBook, PaperLeaf } from '@saha-textile/contracts';
import {
	inBook,
	leafNumber,
	type LeafTally,
	messageForm,
	type PaperBookRepository,
	PaperLeafOutsideError,
	PaperLeafTakenError,
	PaperPrefixTakenError,
	StaleRevisionError,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { PaperBookModel, PaperLeafModel, type PaperBookDoc, type PaperLeafDoc } from '../models/paper-book.model';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const bookOf = ({ _id, prefixForm: _form, ...rest }: PaperBookDoc): PaperBook => PaperBook.parse({ ...rest, id: _id });
const bookDoc = ({ id, ...rest }: PaperBook): PaperBookDoc => ({
	_id: id,
	...rest,
	prefixForm: messageForm(rest.prefix),
});
const leafOf = ({ _id, ...rest }: PaperLeafDoc): PaperLeaf => PaperLeaf.parse(rest);

/** Another book has the prefix: the one key of a book that two people adding at once can meet. */
async function prefixFree<T>(prefix: string, save: () => Promise<T>): Promise<T> {
	try {
		return await save();
	} catch (error) {
		if ((error as { code?: number }).code === 11000) throw new PaperPrefixTakenError(prefix);
		throw error;
	}
}

/** Paper invoice books and their leaves in MongoDB (`paperBooks`, `paperLeaves`). */
export class MongoPaperBookRepository implements PaperBookRepository {
	private readonly transactions = new MongoTransactionManager();

	async list(): Promise<PaperBook[]> {
		return (await PaperBookModel.find({}).sort({ prefix: 1 }).lean<PaperBookDoc[]>().exec()).map(bookOf);
	}

	async get(id: string): Promise<PaperBook | null> {
		const doc = await PaperBookModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<PaperBookDoc>()
			.exec();
		return doc ? bookOf(doc) : null;
	}

	async insert(book: PaperBook): Promise<void> {
		await prefixFree(book.prefix, () => PaperBookModel.create([bookDoc(book)], { session: sessionFrom() }));
	}

	async update(book: PaperBook, expectedRevision: number): Promise<PaperBook> {
		const next = { ...book, revision: expectedRevision + 1 };
		const result = await prefixFree(book.prefix, () =>
			PaperBookModel.replaceOne({ _id: book.id, revision: expectedRevision }, bookDoc(next), {
				session: sessionFrom(),
			}).exec(),
		);
		if (result.matchedCount) return next;
		const saved = await this.get(book.id);
		throw new StaleRevisionError('paperBook', book.id, saved?.updatedBy, saved?.updatedAt);
	}

	async tallies(): Promise<Map<string, LeafTally>> {
		const rows = await PaperLeafModel.aggregate<LeafTally & { _id: string }>([
			{
				$group: {
					_id: '$bookId',
					used: { $sum: { $cond: [{ $eq: ['$state', 'used'] }, 1, 0] } },
					cancelled: { $sum: { $cond: [{ $eq: ['$state', 'cancelled'] }, 1, 0] } },
					highest: { $max: '$leaf' },
				},
			},
		]).exec();
		return new Map(rows.map(({ _id, ...tally }) => [_id, tally]));
	}

	async leaves(bookId: string): Promise<PaperLeaf[]> {
		return (await PaperLeafModel.find({ bookId }).sort({ leaf: 1 }).lean<PaperLeafDoc[]>().exec()).map(leafOf);
	}

	async leaf(bookId: string, leaf: number, context?: TransactionContext): Promise<PaperLeaf | null> {
		const doc = await PaperLeafModel.findOne({ bookId, leaf })
			.session(sessionFrom(context) ?? null)
			.lean<PaperLeafDoc>()
			.exec();
		return doc ? leafOf(doc) : null;
	}

	/**
	 * The book is read and marked inside the transaction, so a change of its numbers at the same moment and this leaf
	 * can't both be saved: one of the two meets the other's write and is run again, or is refused as stale.
	 */
	write(line: PaperLeaf, context?: TransactionContext): Promise<void> {
		return context
			? this.writeIn(line, context)
			: this.transactions.withTransaction((own) => this.writeIn(line, own));
	}

	private async writeIn(line: PaperLeaf, context: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		const book = await PaperBookModel.findById(line.bookId, null, { session }).lean<PaperBookDoc>().exec();
		if (!book || !inBook(book, line.leaf) || leafNumber(book, line.leaf) !== line.number)
			throw new PaperLeafOutsideError(line.bookId, line.leaf);
		const taken = await this.leaf(line.bookId, line.leaf, context);
		if (taken) throw new PaperLeafTakenError(taken);
		if (!book.started)
			await PaperBookModel.updateOne(
				{ _id: book._id },
				{ $set: { started: true }, $inc: { revision: 1 } },
				{ session },
			).exec();
		await PaperLeafModel.create([{ ...line, _id: `${line.bookId}|${line.leaf}` }], { session });
	}
}

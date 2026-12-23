import { StockOutNote } from '@saha-textile/contracts';
import type { StockOutNoteRepository, TransactionContext } from '@saha-textile/core-domain';

import type { AggregateDoc } from '../models/purchasing.model';
import { StockOutNoteModel } from '../models/stock-out-note.model';
import { sessionFrom } from '../transaction-manager';

const noteOf = (doc: AggregateDoc): StockOutNote => {
	const { _id, ...rest } = doc;
	return StockOutNote.parse({ ...rest, id: _id });
};
const docOf = (note: StockOutNote) => {
	const { id, ...rest } = note;
	return { _id: id, ...rest };
};
/** The open-note index refused it (a duplicate id or number is a different fault and is passed on as it is). */
const isOpenNoteClash = (error: unknown) => {
	const e = error as { code?: number; keyPattern?: Record<string, unknown> };
	return e.code === 11000 && !!e.keyPattern && 'orderId' in e.keyPattern;
};

/** Stock-out notes in MongoDB (`stockOutNotes`); every write takes the caller's transaction. */
export class MongoStockOutNoteRepository implements StockOutNoteRepository {
	async insert(note: StockOutNote, context?: TransactionContext): Promise<void> {
		try {
			await StockOutNoteModel.create([docOf(note)], { session: sessionFrom(context) });
		} catch (error) {
			// Another copy made this place's open note first: the unique index keeps one.
			if (isOpenNoteClash(error)) throw new Error('stock_out_note_exists', { cause: error });
			throw error;
		}
	}

	async get(id: string, context?: TransactionContext): Promise<StockOutNote | null> {
		const doc = await StockOutNoteModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? noteOf(doc) : null;
	}

	async forOrder(orderId: string, context?: TransactionContext): Promise<StockOutNote[]> {
		const docs = await StockOutNoteModel.find({ orderId })
			.sort({ createdAt: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(noteOf);
	}

	async save(note: StockOutNote, expectedRevision: number, context?: TransactionContext): Promise<StockOutNote> {
		const next = { ...note, revision: expectedRevision + 1 };
		const result = await StockOutNoteModel.replaceOne({ _id: note.id, revision: expectedRevision }, docOf(next), {
			session: sessionFrom(context),
		}).exec();
		if (result.matchedCount === 0) throw new Error('stock_out_note_changed');
		return next;
	}

	async openPieces(locationId: string | null) {
		const rows = await StockOutNoteModel.aggregate<{
			_id: { variantId: string; locationId: string };
			quantity: number;
		}>([
			// Started notes only: printed, or with a piece marked ("Staff print the note or mark the first piece").
			{
				$match: {
					status: 'open',
					...(locationId ? { locationId } : {}),
					$or: [{ printedAt: { $ne: null } }, { rows: { $elemMatch: { check: { $ne: 'unchecked' } } } }],
				},
			},
			{ $unwind: '$rows' },
			// A piece left out is no longer being checked for the order (it is decided); every other row still is.
			{ $match: { 'rows.check': { $ne: 'cant_go' } } },
			{
				$group: {
					_id: { variantId: '$rows.variantId', locationId: '$locationId' },
					quantity: { $sum: '$rows.quantity' },
				},
			},
		]).exec();
		return rows.map((row) => ({
			variantId: row._id.variantId,
			locationId: row._id.locationId,
			quantity: row.quantity,
		}));
	}
}

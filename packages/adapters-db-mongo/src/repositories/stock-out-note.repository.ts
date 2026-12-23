import { type OrderStatus, StockOutNote, StockOutRow } from '@saha-textile/contracts';
import type { InvoicedAwaitingDispatch, StockOutNoteRepository, TransactionContext } from '@saha-textile/core-domain';

import { COLLECTION_NAMES } from '../collection-names';
import { OrderModel } from '../models/index';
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

	async invoicedAwaitingDispatch(
		statuses: readonly OrderStatus[],
		locationId: string | null,
	): Promise<InvoicedAwaitingDispatch[]> {
		const rows = await OrderModel.aggregate<{
			_id: string;
			lines?: InvoicedAwaitingDispatch['lines'];
			notes: { locationId: string; rows: unknown[] }[];
			shipments: InvoicedAwaitingDispatch['shipments'];
		}>([
			// The orders still on their way out: the working queue, never the whole history. An order whose every piece
			// is in a parcel (`parcelState.waiting` 0) has nothing waiting.
			{
				$match: {
					status: { $in: [...statuses] },
					$or: [{ parcelState: null }, { 'parcelState.waiting': { $gt: 0 } }],
				},
			},
			{
				$project: {
					'lines.lineId': 1,
					'lines.quantity': 1,
					'lines.role': 1,
					'lines.leftOut.quantity': 1,
				},
			},
			{
				$lookup: {
					from: COLLECTION_NAMES.StockOutNote,
					localField: '_id',
					foreignField: 'orderId',
					as: 'notes',
					pipeline: [
						{ $match: { status: 'invoiced', ...(locationId ? { locationId } : {}) } },
						{ $sort: { createdAt: 1, _id: 1 } },
						{ $project: { _id: 0, locationId: 1, rows: 1 } },
					],
				},
			},
			{ $match: { 'notes.0': { $exists: true } } },
			{
				$lookup: {
					from: COLLECTION_NAMES.Shipment,
					localField: '_id',
					foreignField: 'orderId',
					as: 'shipments',
					pipeline: [{ $project: { _id: 0, lineIds: 1, pieces: 1, status: 1, deliveredOn: 1 } }],
				},
			},
		]).exec();
		return rows.map((row) => ({
			orderId: row._id,
			lines: row.lines ?? [],
			shipments: row.shipments.map((shipment) => ({
				lineIds: shipment.lineIds ?? [],
				pieces: shipment.pieces ?? [],
				status: shipment.status ?? null,
				deliveredOn: shipment.deliveredOn ?? null,
			})),
			notes: row.notes.map((note) => ({
				locationId: note.locationId,
				rows: StockOutRow.array().parse(note.rows),
			})),
		}));
	}
}

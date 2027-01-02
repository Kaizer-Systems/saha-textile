import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { photoKey } from './photo-key';

/** The one open note per order and place (Order to Invoice brief); listed in `once-per.ts`. */
export const OPEN_NOTE_KEY = {
	key: { orderId: 1, locationId: 1 },
	partialFilterExpression: { status: 'open' },
} as const;

/** Stock-out notes (Order to Invoice brief): one document each, numbers unique. */
const StockOutNoteSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, number: { type: String, required: true } },
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.StockOutNote,
	},
);
StockOutNoteSchema.index({ number: 1 }, { unique: true });
StockOutNoteSchema.index(OPEN_NOTE_KEY.key, {
	unique: true,
	partialFilterExpression: OPEN_NOTE_KEY.partialFilterExpression,
});
StockOutNoteSchema.index({ orderId: 1, createdAt: 1 });
// "Being checked" on the stock list: the open notes at a place.
StockOutNoteSchema.index({ status: 1, locationId: 1 });
photoKey(StockOutNoteSchema, 'rows.photoAssetIds');
export const StockOutNoteModel: Model<AggregateDoc> =
	(models['StockOutNote'] as Model<AggregateDoc>) ?? model<AggregateDoc>('StockOutNote', StockOutNoteSchema);

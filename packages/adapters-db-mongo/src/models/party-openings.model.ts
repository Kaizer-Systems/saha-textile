import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

/**
 * The same bill (or advance) of one party is entered once: its number, in capitals and without spaces, while it
 * stands. One undone can be entered again. Listed in `once-per.ts`.
 */
export const PARTY_OPENING_KEY = {
	key: { businessId: 1, side: 1, kind: 1, numberKey: 1 },
	partialFilterExpression: { status: 'standing' },
} as const;

/** Opening balances of customers and suppliers, one document a bill or an advance. */
const PartyOpeningSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		businessId: { type: String, required: true },
		side: { type: String, required: true },
		kind: { type: String, required: true },
		status: { type: String, required: true },
		numberKey: { type: String, required: true },
		version: { type: Number, required: true },
		/** The line of an import's opening entry it breaks up. */
		broughtIn: { type: Schema.Types.Mixed, default: null },
	},
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.PartyOpening,
	},
);
PartyOpeningSchema.index(PARTY_OPENING_KEY.key, {
	unique: true,
	partialFilterExpression: PARTY_OPENING_KEY.partialFilterExpression,
});
// Every supplier's opening bill that stands, for what is owed and its ageing.
PartyOpeningSchema.index({ side: 1, kind: 1, status: 1 });

export const PartyOpeningModel: Model<AggregateDoc> =
	(models['PartyOpening'] as Model<AggregateDoc>) ?? model<AggregateDoc>('PartyOpening', PartyOpeningSchema);

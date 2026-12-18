import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/** Accounts › Government corrections (E7): one document per correction, its payments and decision inside; GC numbers unique. */
const GovCorrectionSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, number: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GovCorrection },
);
GovCorrectionSchema.index({ number: 1 }, { unique: true });
GovCorrectionSchema.index({ status: 1, createdAt: -1 });
export const GovCorrectionModel: Model<AggregateDoc> =
	(models.GovCorrection as Model<AggregateDoc>) ?? model<AggregateDoc>('GovCorrection', GovCorrectionSchema);

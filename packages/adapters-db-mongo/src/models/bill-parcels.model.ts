import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

const options = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/** Split-charge brief DB1–DB2 (30 Nov 2026): one link per expense bill to the parcels it charged for. */
const BillParcelsSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		expenseBillId: { type: String, required: true },
		month: { type: String, required: true },
	},
	{ ...options, collection: COLLECTION_NAMES.BillParcels },
);
BillParcelsSchema.index({ expenseBillId: 1 }, { unique: true });
BillParcelsSchema.index({ month: 1 });
BillParcelsSchema.index({ 'rows.shipmentId': 1 });
export const BillParcelsModel: Model<AggregateDoc> =
	(models.BillParcels as Model<AggregateDoc>) ?? model<AggregateDoc>('BillParcels', BillParcelsSchema);

/** Each delivery partner's list headings, picked once and remembered (DB1). */
const DeliveryListColumnsSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...options, collection: COLLECTION_NAMES.DeliveryListColumns },
);
export const DeliveryListColumnsModel: Model<AggregateDoc> =
	(models.DeliveryListColumns as Model<AggregateDoc>) ??
	model<AggregateDoc>('DeliveryListColumns', DeliveryListColumnsSchema);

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
export const BillParcelsModel: Model<AggregateDoc> =
	(models.BillParcels as Model<AggregateDoc>) ?? model<AggregateDoc>('BillParcels', BillParcelsSchema);

/** One row of a partner's list, or a parcel picked by hand (`billParcelRows`), so a bill takes a list of any length. */
const BillParcelRowSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		expenseBillId: { type: String, required: true },
		place: { type: Number, required: true },
	},
	{ ...options, collection: COLLECTION_NAMES.BillParcelRow },
);
// The card's pages, and the rows of one number.
BillParcelRowSchema.index({ expenseBillId: 1, listId: 1, place: 1, _id: 1 });
BillParcelRowSchema.index({ expenseBillId: 1, listId: 1, key: 1 });
// A list's own rows while it is brought in, checked or taken away.
BillParcelRowSchema.index({ listId: 1, place: 1 });
// What is charged for a parcel, over all bills.
BillParcelRowSchema.index({ shipmentId: 1, expenseBillId: 1, listId: 1 });
// What the couriers billed for an order (Business Insights).
BillParcelRowSchema.index({ orderId: 1 });
export const BillParcelRowModel: Model<AggregateDoc> =
	(models.BillParcelRow as Model<AggregateDoc>) ?? model<AggregateDoc>('BillParcelRow', BillParcelRowSchema);

/** Each delivery partner's list headings, picked once and remembered (DB1). */
const DeliveryListColumnsSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...options, collection: COLLECTION_NAMES.DeliveryListColumns },
);
export const DeliveryListColumnsModel: Model<AggregateDoc> =
	(models.DeliveryListColumns as Model<AggregateDoc>) ??
	model<AggregateDoc>('DeliveryListColumns', DeliveryListColumnsSchema);

import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

/** "Refunded in PayPal" records (wallet brief W11): one per PayPal transaction and one per document settled. */
const PaypalRefundSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, orderId: { type: String, required: true } },
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.PaypalRefund,
	},
);
PaypalRefundSchema.index({ transactionId: 1 }, { unique: true });
PaypalRefundSchema.index({ 'against.type': 1, 'against.id': 1 }, { unique: true });
PaypalRefundSchema.index({ orderId: 1, createdAt: 1 });
export const PaypalRefundModel: Model<AggregateDoc> =
	(models.PaypalRefund as Model<AggregateDoc>) ?? model<AggregateDoc>('PaypalRefund', PaypalRefundSchema);

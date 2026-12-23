import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

/** Payment disputes and chargebacks (30 Nov 2026): one per gateway and case. */
const PaymentDisputeSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, orderId: { type: String, required: true } },
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.PaymentDispute,
	},
);
PaymentDisputeSchema.index({ gateway: 1, caseId: 1 }, { unique: true });
PaymentDisputeSchema.index({ orderId: 1, createdAt: 1 });
PaymentDisputeSchema.index({ status: 1, createdAt: 1 });
export const PaymentDisputeModel: Model<AggregateDoc> =
	(models.PaymentDispute as Model<AggregateDoc>) ?? model<AggregateDoc>('PaymentDispute', PaymentDisputeSchema);

import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { IS_TEXT } from './is-text';

/** Brief 26 revision 9: Settings › Payment methods, one document per method or instrument (`paymentMethods`). */
const PaymentMethodSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.PaymentMethod,
	},
);
PaymentMethodSchema.index({ parentId: 1, order: 1 });
// One row per set-up method, so two first reads at once can't seed twice.
PaymentMethodSchema.index({ systemKey: 1 }, { unique: true, partialFilterExpression: { systemKey: IS_TEXT } });
export const PaymentMethodModel: Model<AggregateDoc> =
	(models['PaymentMethod'] as Model<AggregateDoc>) ?? model<AggregateDoc>('PaymentMethod', PaymentMethodSchema);

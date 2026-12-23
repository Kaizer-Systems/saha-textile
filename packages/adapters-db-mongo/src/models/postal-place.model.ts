import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

/**
 * The postal-places reference behind the order globe (Insights): every postal code GeoNames and India Post
 * publish, and every city of 15,000 people or more, each with its State on the map and its position. Loaded
 * by `pnpm --filter @saha-textile/api postal-places:load` from the map build; `_id` is `p:<country>:<code>`
 * or `c:<country>:<city key>:<State>`.
 */
const PostalPlaceSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, country: { type: String, required: true } },
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.PostalPlace,
	},
);
PostalPlaceSchema.index({ country: 1, postalCode: 1 });
PostalPlaceSchema.index({ country: 1, cityKey: 1 });
export const PostalPlaceModel: Model<AggregateDoc> =
	(models.PostalPlace as Model<AggregateDoc>) ?? model<AggregateDoc>('PostalPlace', PostalPlaceSchema);

import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * Staff's tags on products (`productTags`; owner, 2026-12-25). Products hold a tag's id in `tags`, and a sale, a launch
 * or a coupon holds it in its setup, so the name is stored here and nowhere else.
 */
export interface ProductTagDoc {
	_id: string;
	name: string;
	/** The name as one key (`productTagKey`), written with the name. */
	nameKey: string;
	description: string;
	revision: number;
	/** Counts the saves that named it (`hold`); its only use is to make a delete at the same moment run again. */
	claims?: number;
	createdAt?: Date;
	updatedAt?: Date;
}

/** Once per: one tag for each name, whatever its case and spaces (`once-per.ts`). */
export const PRODUCT_TAG_NAME_KEY = { nameKey: 1 } as const;

const ProductTagSchema = new Schema<ProductTagDoc>(
	{
		_id: { type: String, required: true },
		name: { type: String, required: true },
		nameKey: { type: String, required: true },
		description: { type: String, default: '' },
		revision: { type: Number, default: 1 },
		claims: { type: Number, default: 0 },
	},
	{ collection: COLLECTION_NAMES.ProductTag, timestamps: true },
);

ProductTagSchema.index(PRODUCT_TAG_NAME_KEY, { unique: true });

export const ProductTagModel: Model<ProductTagDoc> =
	(models.ProductTag as Model<ProductTagDoc>) ?? model<ProductTagDoc>('ProductTag', ProductTagSchema);

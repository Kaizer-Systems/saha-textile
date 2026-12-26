import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/**
 * A gift card (brief "Gift cards", 7 Dec 2026): its code only as a keyed hash (unique) and a sealed copy, never in full;
 * what is left on its lots in paise, moved only with a lot.
 */
const GiftCardSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, codeHash: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GiftCard },
);
GiftCardSchema.index({ codeHash: 1 }, { unique: true });
GiftCardSchema.index({ status: 1, nextExpiresOn: 1 });
GiftCardSchema.index({ orderId: 1 });
// One live sold card per order line (MC-11) is `SOLD_CARD_LINE_KEY` (guarded-indexes.ts), built by its release step.
GiftCardSchema.index({ 'heldBy.customerId': 1 });
GiftCardSchema.index({ createdAt: -1, _id: -1 });
export const GiftCardModel: Model<AggregateDoc> =
	(models.GiftCard as Model<AggregateDoc>) ?? model<AggregateDoc>('GiftCard', GiftCardSchema);

/** A dated lot of a card's money, in paise; spent soonest expiry first. */
const GiftCardLotSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, cardId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GiftCardLot },
);
GiftCardLotSchema.index({ cardId: 1 });
GiftCardLotSchema.index({ customerId: 1, expiresOn: 1 });
GiftCardLotSchema.index({ expiresOn: 1, leftPaise: 1 });
export const GiftCardLotModel: Model<AggregateDoc> =
	(models.GiftCardLot as Model<AggregateDoc>) ?? model<AggregateDoc>('GiftCardLot', GiftCardLotSchema);

/** Every move of a card, one per document and kind (`key`): the statements and the books' check. */
const GiftCardEntrySchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, cardId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GiftCardEntry },
);
GiftCardEntrySchema.index({ key: 1 }, { unique: true });
GiftCardEntrySchema.index({ cardId: 1, at: 1 });
GiftCardEntrySchema.index({ customerId: 1, at: -1, _id: -1 });
GiftCardEntrySchema.index({ kind: 1, at: 1 });
GiftCardEntrySchema.index({ orderId: 1, at: 1 });
export const GiftCardEntryModel: Model<AggregateDoc> =
	(models.GiftCardEntry as Model<AggregateDoc>) ?? model<AggregateDoc>('GiftCardEntry', GiftCardEntrySchema);

/** The gift card product's occasions (themes), in the admin's order; each holds its season. */
const GiftCardOccasionSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GiftCardOccasion },
);
GiftCardOccasionSchema.index({ position: 1 });
export const GiftCardOccasionModel: Model<AggregateDoc> =
	(models.GiftCardOccasion as Model<AggregateDoc>) ?? model<AggregateDoc>('GiftCardOccasion', GiftCardOccasionSchema);

/** The designs under each occasion (the product's variations), in the admin's order. */
const GiftCardDesignSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, occasionId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GiftCardDesign },
);
GiftCardDesignSchema.index({ occasionId: 1, position: 1 });
export const GiftCardDesignModel: Model<AggregateDoc> =
	(models.GiftCardDesign as Model<AggregateDoc>) ?? model<AggregateDoc>('GiftCardDesign', GiftCardDesignSchema);

/** Settings › Gift cards: one document. */
const GiftCardSettingSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GiftCardSetting },
);
export const GiftCardSettingModel: Model<AggregateDoc> =
	(models.GiftCardSetting as Model<AggregateDoc>) ?? model<AggregateDoc>('GiftCardSetting', GiftCardSettingSchema);

/** Wrong codes an account tried; each row goes by itself after two hours. */
const GiftCardWrongCodeSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, customerId: { type: String, required: true }, expireAt: Date },
	{ ...loose, collection: COLLECTION_NAMES.GiftCardWrongCode },
);
GiftCardWrongCodeSchema.index({ customerId: 1, at: 1 });
GiftCardWrongCodeSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });
export const GiftCardWrongCodeModel: Model<AggregateDoc> =
	(models.GiftCardWrongCode as Model<AggregateDoc>) ??
	model<AggregateDoc>('GiftCardWrongCode', GiftCardWrongCodeSchema);

import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

const loose = { strict: false, versionKey: false, timestamps: false } as const;

/** One per location (accounts brief K1–K3); the short code is unique. */
const LocationSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		shortCode: { type: String, required: true, unique: true },
		updatedAt: { type: String, default: null },
		/**
		 * Set by a save that changed whether this location's stock shows on the website, to a value of its own, until
		 * the variants' stock kept off the website has been worked out after it (`WebsiteStockQueue`). Never on the
		 * domain's Location.
		 */
		websiteRecount: { type: String },
	},
	{ ...loose, collection: COLLECTION_NAMES.Location },
);
export const LocationModel: Model<AggregateDoc> =
	(models.Location as Model<AggregateDoc>) ?? model<AggregateDoc>('Location', LocationSchema);

/** One per admin user (`_id` = user id): where they work and the chip's choice (L1–L3). */
const AdminUserLocationsSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.AdminUserLocations },
);
export const AdminUserLocationsModel: Model<AggregateDoc> =
	(models.AdminUserLocations as Model<AggregateDoc>) ??
	model<AggregateDoc>('AdminUserLocations', AdminUserLocationsSchema);

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): a location as saved at a moment (`from` = its `updatedAt`); a
 * document prints the version in force when it was issued.
 */
const LocationVersionSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		locationId: { type: String, required: true },
		from: { type: String, required: true },
	},
	{ ...loose, collection: COLLECTION_NAMES.LocationVersion },
);
LocationVersionSchema.index({ locationId: 1, from: -1 });
export const LocationVersionModel: Model<AggregateDoc> =
	(models.LocationVersion as Model<AggregateDoc>) ?? model<AggregateDoc>('LocationVersion', LocationVersionSchema);

/** §9b: an issued document's seller details as kept (`_id` = the document's kind and id). */
const DocumentIssuerSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.DocumentIssuer },
);
export const DocumentIssuerModel: Model<AggregateDoc> =
	(models.DocumentIssuer as Model<AggregateDoc>) ?? model<AggregateDoc>('DocumentIssuer', DocumentIssuerSchema);

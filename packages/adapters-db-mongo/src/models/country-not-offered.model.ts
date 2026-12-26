import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * Settings › Countries we don't offer (owner, 24 Dec 2026). `_id` is the country's two letters, so a country is on the
 * list at most once. A country taken off the list keeps its row (`removedAt`): the first rows are written only where no
 * row exists, so one the owner took off never comes back by a second run.
 *
 * `name` and `callingCode` are copies from the shop's country data; the timed job `countries-not-offered-names` writes
 * them again when that data is republished (a queued refresh).
 */
export interface CountryNotOfferedDoc {
	_id: string;
	name: string;
	callingCode: string;
	note: string;
	addedAt: Date | null;
	addedBy: string | null;
	changedAt: Date | null;
	changedBy: string | null;
	removedAt: Date | null;
	removedBy: string | null;
}

const CountryNotOfferedSchema = new Schema<CountryNotOfferedDoc>(
	{
		_id: { type: String, required: true },
		name: { type: String, required: true },
		callingCode: { type: String, required: true },
		note: { type: String, default: '' },
		addedAt: { type: Date, default: null },
		addedBy: { type: String, default: null },
		changedAt: { type: Date, default: null },
		changedBy: { type: String, default: null },
		removedAt: { type: Date, default: null },
		removedBy: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.CountryNotOffered, timestamps: false, versionKey: false },
);

export const CountryNotOfferedModel: Model<CountryNotOfferedDoc> =
	(models.CountryNotOffered as Model<CountryNotOfferedDoc>) ??
	model<CountryNotOfferedDoc>('CountryNotOffered', CountryNotOfferedSchema);

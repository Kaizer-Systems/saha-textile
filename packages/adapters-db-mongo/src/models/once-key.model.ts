import type { OnceKeyRow } from '@saha-textile/core-domain';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * How long the key of a done save is kept: seven days. The key lives in the open page alone, so it is needed as long as a
 * form whose answer got lost is left open, and the longest of those is a holiday week.
 */
export const ONCE_KEY_KEEP_SECONDS = 7 * 24 * 60 * 60;

/** One done save per person, route and key, whichever copy of the API saves it; listed in `once-per.ts`. */
export const ONCE_KEY_KEY = { key: { person: 1, route: 1, key: 1 } } as const;

export interface OnceKeyDoc extends Omit<OnceKeyRow, 'added' | 'savedAt'> {
	added: Array<{ id: string; number: string | null }>;
	/** A date, not a text: the expiry index counts from it. */
	savedAt: Date;
}

/** The once-only keys of saves that add something (`onceKeys`), each written in the step of the record it guards. */
const OnceKeySchema = new Schema<OnceKeyDoc>(
	{
		person: { type: String, required: true },
		route: { type: String, required: true },
		key: { type: String, required: true },
		contents: { type: String, required: true },
		added: {
			type: [
				new Schema(
					{ id: { type: String, required: true }, number: { type: String, default: null } },
					{ _id: false },
				),
			],
			default: [],
		},
		savedAt: { type: Date, required: true },
	},
	{ collection: COLLECTION_NAMES.OnceKey, versionKey: false, timestamps: false },
);
OnceKeySchema.index(ONCE_KEY_KEY.key, { unique: true });
OnceKeySchema.index({ savedAt: 1 }, { expireAfterSeconds: ONCE_KEY_KEEP_SECONDS });

export const OnceKeyModel: Model<OnceKeyDoc> =
	(models.OnceKey as Model<OnceKeyDoc>) ?? model<OnceKeyDoc>('OnceKey', OnceKeySchema);

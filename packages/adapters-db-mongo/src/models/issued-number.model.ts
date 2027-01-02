import type { IssuedNumber } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/**
 * One count per series, scope and year (numbering review, 23 Dec 2026); listed in `once-per.ts`. It guards every
 * series in one place, whichever store keeps the number: a delivery challan number sits inside an order's parcel
 * list, on a transfer and on a purchase return, where no index of their own could see a repeat between them.
 */
export const ISSUED_NUMBER_KEY = { key: { series: 1, scope: 1, year: 1, count: 1 } } as const;

/** A register line as stored: `_id` is the printed number within its series and scope, so it too is given once. */
export interface IssuedNumberDoc extends IssuedNumber {
	_id: string;
}

/** The id of a register line: one printed number per series and scope, for ever. */
export const issuedNumberId = (line: Pick<IssuedNumber, 'series' | 'scope' | 'number'>): string =>
	`${line.series}|${line.scope}|${line.number}`;

/**
 * The register of issued numbers (`issuedNumbers`): one line per number given out, written in the same transaction as
 * its counter (`MongoNumberAllocator.issue`), or by release step 0039 for a paper numbered before the register.
 */
const IssuedNumberSchema = new Schema<IssuedNumberDoc>(
	{
		_id: { type: String, required: true },
		series: { type: String, required: true },
		scope: { type: String, required: true },
		year: { type: String, required: true },
		count: { type: Number, required: true },
		number: { type: String, required: true },
		day: { type: String, default: null },
		holder: { type: new Schema({ kind: String, id: String }, { _id: false }), default: null },
		reportedIn: { type: String },
		issuedBy: { type: String, default: null },
		issuedAt: { type: String, required: true },
		source: { type: String, required: true },
	},
	{ collection: COLLECTION_NAMES.IssuedNumber, versionKey: false, timestamps: false },
);
IssuedNumberSchema.index(ISSUED_NUMBER_KEY.key, { unique: true });
// "Which number did this record take": a document's page and the release step read by holder.
IssuedNumberSchema.index({ 'holder.kind': 1, 'holder.id': 1 });
// "Which paper is this number, and who counted it": a refund voucher reads its receipt's line by the printed number.
IssuedNumberSchema.index({ number: 1 });

export const IssuedNumberModel: Model<IssuedNumberDoc> =
	(models['IssuedNumber'] as Model<IssuedNumberDoc>) ?? model<IssuedNumberDoc>('IssuedNumber', IssuedNumberSchema);

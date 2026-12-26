import type { PaperBook, PaperLeaf } from '@saha-textile/contracts';
import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';

/** One book per prefix, read without its slash or dash (`HB/` and `HB-` are one); listed in `once-per.ts`. */
export const PAPER_BOOK_PREFIX_KEY = { key: { prefixForm: 1 } } as const;
/** A leaf of a book is entered or cancelled once, whichever counter or copy asks; listed in `once-per.ts`. */
export const PAPER_LEAF_KEY = { key: { bookId: 1, leaf: 1 } } as const;

export interface PaperBookDoc extends Omit<PaperBook, 'id'> {
	_id: string;
	/**
	 * The prefix without its slash or dash, as an SMS and a search read a number. Copied value: written with the prefix
	 * itself, in the same write.
	 */
	prefixForm: string;
}

export interface PaperLeafDoc {
	_id: string;
	bookId: string;
	leaf: number;
	number: string;
	state: string;
	at: string;
	by: string | null;
	/** A used leaf's: the order and the tax invoice it was entered as. */
	orderId?: string;
	invoiceId?: string;
	reportedLater?: boolean;
	countAgain?: Extract<PaperLeaf, { state: 'used' }>['countAgain'];
	/** A cancelled leaf's. */
	reason?: string;
}

/** The paper invoice books a shop writes its sales in while the system is down (`paperBooks`). */
const PaperBookSchema = new Schema<PaperBookDoc>(
	{
		_id: { type: String, required: true },
		locationId: { type: String, required: true },
		gstRegistrationId: { type: String, required: true },
		prefix: { type: String, required: true },
		prefixForm: { type: String, required: true },
		firstLeaf: { type: Number, required: true },
		lastLeaf: { type: Number, required: true },
		digits: { type: Number, required: true },
		started: { type: Boolean, required: true },
		revision: { type: Number, required: true },
		createdAt: { type: String, required: true },
		createdBy: { type: String, default: null },
		updatedAt: { type: String, required: true },
		updatedBy: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.PaperBook, versionKey: false, timestamps: false },
);
PaperBookSchema.index(PAPER_BOOK_PREFIX_KEY.key, { unique: true });

/** One line per leaf that was entered or cancelled (`paperLeaves`), written once and never changed. */
const PaperLeafSchema = new Schema<PaperLeafDoc>(
	{
		_id: { type: String, required: true },
		bookId: { type: String, required: true },
		leaf: { type: Number, required: true },
		number: { type: String, required: true },
		state: { type: String, required: true },
		at: { type: String, required: true },
		by: { type: String, default: null },
		orderId: { type: String },
		invoiceId: { type: String },
		reportedLater: { type: Boolean },
		// No list where every piece was in stock, so nothing waits for a count.
		countAgain: {
			type: [
				new Schema(
					{
						variantId: { type: String, required: true },
						locationId: { type: String, required: true },
						units: { type: Number, required: true },
						countedIn: { type: String, default: null },
					},
					{ _id: false },
				),
			],
			default: undefined,
		},
		reason: { type: String },
	},
	{ collection: COLLECTION_NAMES.PaperLeaf, versionKey: false, timestamps: false },
);
PaperLeafSchema.index(PAPER_LEAF_KEY.key, { unique: true });

export const PaperBookModel: Model<PaperBookDoc> =
	(models['PaperBook'] as Model<PaperBookDoc>) ?? model<PaperBookDoc>('PaperBook', PaperBookSchema);
export const PaperLeafModel: Model<PaperLeafDoc> =
	(models['PaperLeaf'] as Model<PaperLeafDoc>) ?? model<PaperLeafDoc>('PaperLeaf', PaperLeafSchema);

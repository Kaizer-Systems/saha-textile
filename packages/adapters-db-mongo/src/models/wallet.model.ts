import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/**
 * One balance per customer, in paise (`_id` is the customer id); moved only together with an entry. `turns` counts the
 * steps that changed the wallet or judged by it: each writes it, so of two at the same moment one runs again.
 */
const CustomerWalletSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, balancePaise: { type: Number, required: true }, turns: { type: Number } },
	{ ...loose, collection: COLLECTION_NAMES.CustomerWallet },
);
export const CustomerWalletModel: Model<AggregateDoc> =
	(models.CustomerWallet as Model<AggregateDoc>) ?? model<AggregateDoc>('CustomerWallet', CustomerWalletSchema);

/**
 * Every entry that moved a wallet; one per document and kind (`key`). `turn` is the wallet's own count when it moved: the
 * order of the balances, which `at` is not (a refund voucher's entry carries the voucher's time). `from` names the
 * payments whose money it is, kept as issued on purpose.
 */
const WalletEntrySchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		customerId: { type: String, required: true },
		turn: { type: Number },
		from: { type: Schema.Types.Mixed },
	},
	{ ...loose, collection: COLLECTION_NAMES.WalletEntry },
);
WalletEntrySchema.index({ key: 1 }, { unique: true });
WalletEntrySchema.index({ customerId: 1, at: -1, _id: -1 });
WalletEntrySchema.index({ orderId: 1 });
export const WalletEntryModel: Model<AggregateDoc> =
	(models.WalletEntry as Model<AggregateDoc>) ?? model<AggregateDoc>('WalletEntry', WalletEntrySchema);

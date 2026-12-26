import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { IS_TEXT } from './is-text';

/**
 * Salesman and commission (brief decided 23 Dec 2026). Each document is the contract's shape under its `_id`, parsed
 * with the contracts' zod schemas on every read, so a stored body that no longer fits is caught at the boundary. The
 * schemas name only the fields queries and indexes use.
 */
const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false, minimize: false } as const;

/** Once per sale line and step, per change, per credit note and entry: listed in `once-per.ts`. */
export const COMMISSION_ENTRY_KEY = { key: { key: 1 } } as const;

const CommissionRuleSetSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CommissionRuleSet },
);
CommissionRuleSetSchema.index({ premadeKey: 1 }, { unique: true, partialFilterExpression: { premadeKey: IS_TEXT } });

/** A version made active; `_id` is `{ruleSetId}:{version}`, so one version number per set by nature. */
const CommissionRuleSetVersionSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CommissionRuleSetVersion },
);
CommissionRuleSetVersionSchema.index({ ruleSetId: 1, version: -1 });

/** Where commission rules apply: one document, `_id` `settings`. */
const CommissionSettingsSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CommissionSettings },
);

const CommissionExceptionSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CommissionException },
);

const CommissionEntrySchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, key: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CommissionEntry },
);
CommissionEntrySchema.index(COMMISSION_ENTRY_KEY.key, { unique: true });
CommissionEntrySchema.index({ orderId: 1 });
CommissionEntrySchema.index({ employeeId: 1, payDate: 1 });
CommissionEntrySchema.index({ employeeId: 1, saleDate: 1 });

export const CommissionRuleSetModel: Model<AggregateDoc> =
	(models['CommissionRuleSet'] as Model<AggregateDoc>) ??
	model<AggregateDoc>('CommissionRuleSet', CommissionRuleSetSchema);
export const CommissionRuleSetVersionModel: Model<AggregateDoc> =
	(models['CommissionRuleSetVersion'] as Model<AggregateDoc>) ??
	model<AggregateDoc>('CommissionRuleSetVersion', CommissionRuleSetVersionSchema);
export const CommissionSettingsModel: Model<AggregateDoc> =
	(models['CommissionSettings'] as Model<AggregateDoc>) ??
	model<AggregateDoc>('CommissionSettings', CommissionSettingsSchema);
export const CommissionExceptionModel: Model<AggregateDoc> =
	(models['CommissionException'] as Model<AggregateDoc>) ??
	model<AggregateDoc>('CommissionException', CommissionExceptionSchema);
export const CommissionEntryModel: Model<AggregateDoc> =
	(models['CommissionEntry'] as Model<AggregateDoc>) ?? model<AggregateDoc>('CommissionEntry', CommissionEntrySchema);

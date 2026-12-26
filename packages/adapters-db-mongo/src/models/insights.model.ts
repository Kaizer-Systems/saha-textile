import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';

/**
 * Business Insights (admin › Insights, owner-approved 2026-11-29). The figures themselves live in
 * `analyticsDailyAggregates` (grains `sales` and `returns`); these collections hold what people set
 * up around them. Loose documents parsed by the contracts on the way out.
 */
const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/** One document: `settings` (seasons, attribute roles, weights, tab access) and `refresh` (summary state). */
const InsightSettingSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.InsightSetting },
);
export const InsightSettingModel: Model<AggregateDoc> =
	(models.InsightSetting as Model<AggregateDoc>) ?? model<AggregateDoc>('InsightSetting', InsightSettingSchema);

/** Notes pinned to a day (X10), seen by every admin on every time chart. */
const InsightNoteSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, day: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.InsightNote },
);
InsightNoteSchema.index({ day: 1 });
export const InsightNoteModel: Model<AggregateDoc> =
	(models.InsightNote as Model<AggregateDoc>) ?? model<AggregateDoc>('InsightNote', InsightNoteSchema);

/** Charts made in the chart builder (B1). */
const InsightChartSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, ownerId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.InsightChart },
);
InsightChartSchema.index({ ownerId: 1 });
export const InsightChartModel: Model<AggregateDoc> =
	(models.InsightChart as Model<AggregateDoc>) ?? model<AggregateDoc>('InsightChart', InsightChartSchema);

/** Boards (B2): someone's own page of charts. */
const InsightBoardSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, ownerId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.InsightBoard },
);
InsightBoardSchema.index({ ownerId: 1 });
export const InsightBoardModel: Model<AggregateDoc> =
	(models.InsightBoard as Model<AggregateDoc>) ?? model<AggregateDoc>('InsightBoard', InsightBoardSchema);

/** One order whose Insights rows are out of date (`insightOrderChanges`). */
export interface InsightOrderChangeDoc {
	orderId: string;
	at: Date;
}

/**
 * The list of orders whose money or goods changed since the summaries were last written. Whatever writes an order, one
 * of its payments, returns, credit notes, debit notes, refund vouchers or payment disputes adds a row here in the same
 * transaction, through `withOrderListed`; the Insights refresh rewrites those orders' rows and removes exactly the list
 * rows it read, in one transaction. A row is only ever added and removed, never changed, so two writers never wait on
 * each other and nothing is compared with a clock: a write that commits late simply shows its row late. `at` is when
 * the row was added, for a person reading the list; no rule reads it.
 */
const InsightOrderChangeSchema = new Schema<InsightOrderChangeDoc>(
	{ orderId: { type: String, required: true }, at: { type: Date, required: true } },
	{ collection: COLLECTION_NAMES.InsightOrderChange, versionKey: false, timestamps: false },
);
/** The refresh reads every row of the orders it takes. */
InsightOrderChangeSchema.index({ orderId: 1 });
export const InsightOrderChangeModel: Model<InsightOrderChangeDoc> =
	(models.InsightOrderChange as Model<InsightOrderChangeDoc>) ??
	model<InsightOrderChangeDoc>('InsightOrderChange', InsightOrderChangeSchema);

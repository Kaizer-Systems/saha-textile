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

import { type Model, Schema, model, models } from 'mongoose';

/**
 * One customer waiting on one variant (`stockAlerts`). Only waiting requests are kept (owner, 23 Dec 2026): a tap adds
 * one with its own id, and the email takes it off (to `sentStockAlerts`). The unique customer and variant pair means
 * one WAITING request each, so a repeat tap while one waits changes nothing and a tap after the email starts a new one.
 */
export interface StockAlertDoc {
	_id: string;
	customerId: string;
	productId: string;
	variantId: string;
	createdAt: Date;
	lastError?: string | null;
}

const StockAlertSchema = new Schema<StockAlertDoc>(
	{
		_id: { type: String, required: true },
		customerId: { type: String, required: true },
		productId: { type: String, required: true },
		variantId: { type: String, required: true },
		createdAt: { type: Date, required: true },
		lastError: { type: String, default: null },
	},
	{ collection: 'stockAlerts' },
);

StockAlertSchema.index({ customerId: 1, variantId: 1 }, { unique: true });
/** The job's walk, oldest first, and Business Insights' count of requests asked within a range. */
StockAlertSchema.index({ createdAt: 1, _id: 1 });

export const StockAlertModel: Model<StockAlertDoc> =
	(models.StockAlert as Model<StockAlertDoc>) ?? model<StockAlertDoc>('StockAlert', StockAlertSchema);

/**
 * A back-in-stock request whose email went (`sentStockAlerts`), kept only for Business Insights' demand score, which
 * counts the requests asked within a range whether or not their item came back. It keeps the request's id, product,
 * variant and when it was asked, not who asked: who was emailed and when is in the notification outbox, under the
 * email's key `stock:<id>`. Copied from the waiting request when its email goes and kept as issued on purpose (the
 * request is removed right after, so there is nothing left for it to follow).
 */
export interface SentStockAlertDoc {
	/** The request's own id, so moving it twice keeps one row. */
	_id: string;
	productId: string;
	variantId: string;
	askedAt: Date;
	sentAt: Date;
}

const SentStockAlertSchema = new Schema<SentStockAlertDoc>(
	{
		_id: { type: String, required: true },
		productId: { type: String, required: true },
		variantId: { type: String, required: true },
		askedAt: { type: Date, required: true },
		sentAt: { type: Date, required: true },
	},
	{ collection: 'sentStockAlerts', versionKey: false },
);

/** Business Insights' count of requests asked within a range. */
SentStockAlertSchema.index({ askedAt: 1 });

export const SentStockAlertModel: Model<SentStockAlertDoc> =
	(models.SentStockAlert as Model<SentStockAlertDoc>) ??
	model<SentStockAlertDoc>('SentStockAlert', SentStockAlertSchema);

/** One week's saved analytics (`productInsightSets`). */
export interface ProductInsightSetDoc {
	_id: string;
	generatedAt: Date;
	bestseller: string[];
	trending: string[];
	relations: number;
}

const ProductInsightSetSchema = new Schema<ProductInsightSetDoc>(
	{
		_id: { type: String, required: true },
		generatedAt: { type: Date, required: true },
		bestseller: { type: [String], default: [] },
		trending: { type: [String], default: [] },
		relations: { type: Number, default: 0 },
	},
	{ collection: 'productInsightSets' },
);

export const ProductInsightSetModel: Model<ProductInsightSetDoc> =
	(models.ProductInsightSet as Model<ProductInsightSetDoc>) ??
	model<ProductInsightSetDoc>('ProductInsightSet', ProductInsightSetSchema);

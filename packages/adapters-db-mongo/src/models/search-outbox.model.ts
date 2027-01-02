import { type Model, Schema, model, models } from 'mongoose';

/**
 * Search change queue (`searchOutbox`): one row per product whose search entry must be
 * refreshed. A save writes it; the API or the worker sends it to search and marks it done.
 * Done rows stay 14 days so a newly built index can replay recent changes. A row also says
 * when the product's stock moved, for the sets that hold it. Machinery, not shop data.
 */
export interface SearchOutboxDoc {
	_id: string;
	changedAt: Date;
	attempts: number;
	nextAttemptAt: Date;
	lastError: string | null;
	doneAt: Date | null;
	/** The search copies that took this change (several copies, owner pick R2-D a); absent on older rows. */
	copiesDone?: string[];
	/**
	 * Set when the product's stock moved, to a value of its own per move, until every set holding it has been worked
	 * out again (`requestStockMoved`, `endStockMoved`); null, or absent on older rows, when none waits.
	 */
	stockMovedMark?: string | null;
	/**
	 * The categories the product has left since that mark was first set, for the sets filled from them; gone when the
	 * request ends, and absent on every row that names none. A worker of an earlier version doesn't read it.
	 */
	leftCategoryIds?: string[];
}

const SearchOutboxSchema = new Schema<SearchOutboxDoc>(
	{
		_id: { type: String, required: true },
		changedAt: { type: Date, required: true },
		attempts: { type: Number, default: 0 },
		nextAttemptAt: { type: Date, required: true },
		lastError: { type: String, default: null },
		doneAt: { type: Date, default: null },
		copiesDone: { type: [String], default: [] },
		stockMovedMark: { type: String, default: null },
		leftCategoryIds: { type: [String], default: undefined },
	},
	{ collection: 'searchOutbox', timestamps: false },
);

/** The worker's question: waiting rows that are due. */
SearchOutboxSchema.index({ doneAt: 1, nextAttemptAt: 1 });
/** A new index replays every change since its build started. */
SearchOutboxSchema.index({ changedAt: 1 });
/** The worker's other question: products whose sets wait after a stock move. */
SearchOutboxSchema.index({ stockMovedMark: 1 }, { partialFilterExpression: { stockMovedMark: { $type: 'string' } } });
/** Done rows leave after 14 days; waiting rows (doneAt null) never expire. */
SearchOutboxSchema.index({ doneAt: 1 }, { expireAfterSeconds: 14 * 24 * 60 * 60, name: 'doneAt_ttl' });

export const SearchOutboxModel: Model<SearchOutboxDoc> =
	(models.SearchOutbox as Model<SearchOutboxDoc>) ?? model<SearchOutboxDoc>('SearchOutbox', SearchOutboxSchema);

/**
 * The products of one large ask (`searchRequestLists`), a part of them a row: a sale over the whole shop saves these in
 * its own step instead of one `searchOutbox` row a product, which every order writes too. The worker turns a list into
 * those rows and then takes it away, so the collection is empty most of the time.
 */
export interface SearchRequestListDoc {
	_id: string;
	productIds: string[];
	askedAt: Date;
}

const SearchRequestListSchema = new Schema<SearchRequestListDoc>(
	{
		_id: { type: String, required: true },
		productIds: { type: [String], required: true },
		askedAt: { type: Date, required: true },
	},
	{ collection: 'searchRequestLists', timestamps: false },
);

export const SearchRequestListModel: Model<SearchRequestListDoc> =
	(models.SearchRequestList as Model<SearchRequestListDoc>) ??
	model<SearchRequestListDoc>('SearchRequestList', SearchRequestListSchema);

/** One run of the nightly search check (`searchChecks`), kept 90 days for the health report. */
export interface SearchCheckDoc {
	_id: string;
	checkedAt: Date;
	live: number;
	indexed: number;
	missing: number;
	extra: number;
	recent: number;
	requested: number;
}

const SearchCheckSchema = new Schema<SearchCheckDoc>(
	{
		_id: { type: String, required: true },
		checkedAt: { type: Date, required: true },
		live: { type: Number, required: true },
		indexed: { type: Number, required: true },
		missing: { type: Number, required: true },
		extra: { type: Number, required: true },
		recent: { type: Number, required: true },
		requested: { type: Number, required: true },
	},
	{ collection: 'searchChecks', timestamps: false },
);

SearchCheckSchema.index({ checkedAt: -1 });
SearchCheckSchema.index({ checkedAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60, name: 'checkedAt_ttl' });

export const SearchCheckModel: Model<SearchCheckDoc> =
	(models.SearchCheck as Model<SearchCheckDoc>) ?? model<SearchCheckDoc>('SearchCheck', SearchCheckSchema);

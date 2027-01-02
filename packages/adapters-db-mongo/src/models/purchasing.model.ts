import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { IS_TEXT } from './is-text';
import { photoKey } from './photo-key';

/**
 * Purchases and stock (purchases and stock brief, revision 2).
 *
 * Each aggregate is one document with its lines inside, stored in the shape of its contract
 * (`@saha-textile/contracts` `purchasing.ts` / `inventory.ts`) with `_id` for `id`. The schemas
 * name the fields queries and indexes use; the rest of the shape is the contract's, validated
 * by zod where it enters the API. Dates are ISO strings: `YYYY-MM-DD` days sort and range-query
 * as text, and instants keep their time zone.
 */

const loose = { strict: false, versionKey: false, timestamps: false } as const;

export interface AggregateDoc {
	_id: string;
	[key: string]: unknown;
}

/* ------------------------------------------------------------------ suppliers */

const SupplierSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		legalName: { type: String, required: true },
		shortName: { type: String, default: '' },
		kind: { type: String, required: true },
		gstin: { type: String, default: null },
		pan: { type: String, default: null },
		stateCode: { type: String, required: true },
		active: { type: Boolean, default: true },
		deletedAt: { type: String, default: null },
		/* The business record (orders brief, 2026-11-20): declared because filters use them and the
		   connection's `strictQuery` drops undeclared filter fields. */
		phone: { type: String, default: null },
		tradeName: { type: String },
		roles: { type: Schema.Types.Mixed },
		contacts: { type: Schema.Types.Mixed },
		setOff: { type: Schema.Types.Mixed },
		businessRevision: { type: Number },
		/** Counted up by every step that uses the supplier's money paid ahead, so two at once are taken in turn. */
		prepaymentsRevision: { type: Number },
		/** The registered address (line, city, PIN); declared so the Suppliers search can match the city. */
		address: { type: Schema.Types.Mixed },
		/* The supplier's own fields: declared because the Suppliers list and the "to complete" list filter on their
		   being there (a party saved without them is not offered as a supplier). */
		paymentTermsDays: { type: Number },
		usesItemCodes: { type: Boolean },
		taxType: { type: String },
		/** Their Udyam registration: null for none; absent while nobody has asked them. */
		msme: { type: Schema.Types.Mixed },
	},
	{ ...loose, collection: COLLECTION_NAMES.Supplier },
);
/** One supplier per GSTIN (a branch in another State has its own GSTIN, so is its own supplier). */
SupplierSchema.index({ gstin: 1 }, { unique: true, partialFilterExpression: { gstin: IS_TEXT, deletedAt: null } });
/** Mongo's duplicate-key answer on that index: a second party saved with a GSTIN another one holds. */
export const isGstinClash = (error: unknown): boolean => {
	const clash = error as { code?: number; keyPattern?: Record<string, unknown> };
	return clash?.code === 11000 && 'gstin' in (clash.keyPattern ?? {});
};
SupplierSchema.index({ pan: 1 });
SupplierSchema.index({ deletedAt: 1, active: 1, legalName: 1 });

photoKey(SupplierSchema, 'setOff.mediaId');
export const SupplierModel: Model<AggregateDoc> =
	(models.Supplier as Model<AggregateDoc>) ?? model<AggregateDoc>('Supplier', SupplierSchema);

/** A supplier's own item code for one of our variants, learnt from the lines staff enter. */
export interface SupplierItemCodeDoc {
	_id: string;
	supplierId: string;
	code: string;
	variantId: string;
	updatedAt: string;
}

const SupplierItemCodeSchema = new Schema<SupplierItemCodeDoc>(
	{
		_id: { type: String, required: true },
		supplierId: { type: String, required: true },
		code: { type: String, required: true },
		variantId: { type: String, required: true },
		updatedAt: { type: String, required: true },
	},
	{ collection: COLLECTION_NAMES.SupplierItemCode, versionKey: false, timestamps: false },
);
SupplierItemCodeSchema.index({ supplierId: 1, code: 1 }, { unique: true });
SupplierItemCodeSchema.index({ supplierId: 1, variantId: 1 });

export const SupplierItemCodeModel: Model<SupplierItemCodeDoc> =
	(models.SupplierItemCode as Model<SupplierItemCodeDoc>) ??
	model<SupplierItemCodeDoc>('SupplierItemCode', SupplierItemCodeSchema);

/* ------------------------------------------------------------------ orders and entries */

const PurchaseOrderSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		status: { type: String, required: true },
		supplierId: { type: String, required: true },
		expectedBy: { type: String, required: true },
		version: { type: Number, required: true },
		createdAt: { type: String, required: true },
	},
	// Filters name fields this loose schema doesn't declare (search, the deliver-to location): keep them.
	{ ...loose, strictQuery: false, collection: COLLECTION_NAMES.PurchaseOrder },
);
PurchaseOrderSchema.index({ number: 1 }, { unique: true });
// The list, whole and by status: its own order to its end, so no page is sorted in memory.
PurchaseOrderSchema.index({ createdAt: -1, _id: -1 });
PurchaseOrderSchema.index({ status: 1, createdAt: -1, _id: -1 });
PurchaseOrderSchema.index({ supplierId: 1, status: 1 });

export const PurchaseOrderModel: Model<AggregateDoc> =
	(models.PurchaseOrder as Model<AggregateDoc>) ?? model<AggregateDoc>('PurchaseOrder', PurchaseOrderSchema);

/** The parts of a bill line that are asked for in queries; the rest is stored as its contract has it. */
const PurchaseInvoiceLineSchema = new Schema(
	{
		variantId: { type: String },
		/** What the list of bills is searched by, beside the bill's own numbers and the supplier's name. */
		sku: { type: String },
		freeOnBill: { type: Boolean },
		/** The price before GST for one piece or metre: what the next purchase reads as the last price. */
		unitPriceExGstINR: { type: Number },
	},
	// The bill's own `strictQuery: false` does not reach its lines: Mongoose casts `lines.…` with this schema's setting.
	{ ...loose, strictQuery: false, _id: false },
);

/**
 * A supplier's bill taken into stock (`purchaseInvoices`; staff call it a purchase entry). Its
 * lines live inside it, so the Schema Nebula `purchaseInvoiceLines` node is folded in here.
 */
const PurchaseInvoiceSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, default: null },
		status: { type: String, required: true },
		paymentStatus: { type: String, required: true },
		supplierId: { type: String, required: true },
		billNumber: { type: String, required: true },
		billNumberKey: { type: String, required: true },
		billDate: { type: String, required: true },
		/**
		 * MC-03: the first day of the financial year the bill date falls in, by the company's "Financial year starts
		 * in". Kept with the bill number key, so a supplier that starts at 1 again each year is not a duplicate.
		 */
		billYearFrom: { type: String, default: null },
		dueOn: { type: String, required: true },
		/** The purchase order the entry was received against (A-51: an order is not closed under a waiting entry). */
		purchaseOrderId: { type: String, default: null },
		lines: { type: [PurchaseInvoiceLineSchema], default: undefined },
		postRequestKey: { type: String, default: null },
		version: { type: Number, required: true },
		createdAt: { type: String, required: true },
		postedAt: { type: String, default: null },
	},
	// Filters name fields this loose schema doesn't declare (totals, decisions, search): keep them.
	{ ...loose, strictQuery: false, collection: COLLECTION_NAMES.PurchaseInvoice },
);
PurchaseInvoiceSchema.index({ number: 1 }, { unique: true, partialFilterExpression: { number: IS_TEXT } });
/** Every status but void: the entries the duplicate-bill guard counts. */
export const LIVE_PURCHASE_ENTRY_STATUSES = ['draft', 'checked', 'posted'] as const;
/**
 * The duplicate-bill guard holds even under two simultaneous saves: one live entry per supplier, bill number and
 * financial year (MC-03, CGST rule 46(b)). It also answers the duplicate lookup, which asks for the same statuses.
 */
PurchaseInvoiceSchema.index(
	{ supplierId: 1, billNumberKey: 1, billYearFrom: 1 },
	{ unique: true, partialFilterExpression: { status: { $in: [...LIVE_PURCHASE_ENTRY_STATUSES] } } },
);
PurchaseInvoiceSchema.index(
	{ postRequestKey: 1 },
	{ unique: true, partialFilterExpression: { postRequestKey: IS_TEXT } },
);
// The list, whole and by status: its own order to its end, so no page is sorted in memory.
PurchaseInvoiceSchema.index({ createdAt: -1, _id: -1 });
PurchaseInvoiceSchema.index({ status: 1, createdAt: -1, _id: -1 });
PurchaseInvoiceSchema.index({ status: 1, paymentStatus: 1, dueOn: 1 });
PurchaseInvoiceSchema.index({ 'lines.variantId': 1, postedAt: -1 });
PurchaseInvoiceSchema.index({ supplierId: 1, billDate: -1 });
/** The entries with items on the list to count again, read for the list and by each count posted: few ever have any. */
PurchaseInvoiceSchema.index({ goodsReceivedOn: 1 }, { partialFilterExpression: { countAgain: { $exists: true } } });
// The posted entries by either of their days: the GST credit of a period, and the days no rule would take.
PurchaseInvoiceSchema.index({ status: 1, billDate: 1 });
PurchaseInvoiceSchema.index({ status: 1, goodsReceivedOn: 1 });
/** A-51: the entries still waiting on an order, asked before it is cancelled or closed short. */
PurchaseInvoiceSchema.index(
	{ purchaseOrderId: 1, status: 1 },
	{ partialFilterExpression: { purchaseOrderId: IS_TEXT } },
);

photoKey(PurchaseInvoiceSchema, 'billAttachment.assetId', 'lines.damagePhotoAssetIds');
export const PurchaseInvoiceModel: Model<AggregateDoc> =
	(models.PurchaseInvoice as Model<AggregateDoc>) ?? model<AggregateDoc>('PurchaseInvoice', PurchaseInvoiceSchema);

const SupplierPaymentSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		supplierId: { type: String, required: true },
		purchaseEntryId: { type: String, required: true },
		amountINR: { type: Number, required: true },
		paidOn: { type: String, required: true },
		mode: { type: String },
		proofAssetId: { type: String, default: null },
		reversedAt: { type: String, default: null },
	},
	{ ...loose, collection: COLLECTION_NAMES.SupplierPayment },
);
SupplierPaymentSchema.index({ purchaseEntryId: 1 });
SupplierPaymentSchema.index({ supplierId: 1, paidOn: 1 });
// The cash paid on a day, for the limit on cash to one person (A-70).
SupplierPaymentSchema.index({ mode: 1, paidOn: 1 });

photoKey(SupplierPaymentSchema, 'proofAssetId');
export const SupplierPaymentModel: Model<AggregateDoc> =
	(models.SupplierPayment as Model<AggregateDoc>) ?? model<AggregateDoc>('SupplierPayment', SupplierPaymentSchema);

const PurchaseReturnSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, default: null },
		status: { type: String, required: true },
		kind: { type: String, required: true },
		purchaseEntryId: { type: String, required: true },
		supplierId: { type: String, required: true },
		sendRequestKey: { type: String, default: null },
		version: { type: Number, required: true },
		createdAt: { type: String, required: true },
	},
	// Filters name fields this loose schema doesn't declare (search, the sent-from location): keep them.
	{ ...loose, strictQuery: false, collection: COLLECTION_NAMES.PurchaseReturn },
);
PurchaseReturnSchema.index({ number: 1 }, { unique: true, partialFilterExpression: { number: IS_TEXT } });
PurchaseReturnSchema.index(
	{ sendRequestKey: 1 },
	{ unique: true, partialFilterExpression: { sendRequestKey: IS_TEXT } },
);
PurchaseReturnSchema.index({ purchaseEntryId: 1 });
PurchaseReturnSchema.index({ supplierId: 1, createdAt: -1 });
// The list, whole and by status: its own order to its end, so no page is sorted in memory.
PurchaseReturnSchema.index({ createdAt: -1, _id: -1 });
PurchaseReturnSchema.index({ status: 1, createdAt: -1, _id: -1 });

photoKey(PurchaseReturnSchema, 'photoAssetIds', 'settlements.attachmentAssetId');
export const PurchaseReturnModel: Model<AggregateDoc> =
	(models.PurchaseReturn as Model<AggregateDoc>) ?? model<AggregateDoc>('PurchaseReturn', PurchaseReturnSchema);

/** What one supplier credit note settles across purchase returns (core `return-credit-note.ts`). */
export interface SupplierReturnNoteDoc {
	_id: string;
	key: string;
	supplierId: string;
	number: string;
	date: string;
	totalPaise: number;
	usedPaise: number;
}

/** One record per supplier credit note that settles purchase returns. Listed in `once-per.ts`. */
export const SUPPLIER_RETURN_NOTE_KEY = { key: { key: 1 } } as const;

/**
 * `usedPaise` is a sum of the shares kept on the returns: it is written in the same transaction as each settlement, and a
 * settlement is never changed or taken back, so the two never differ.
 */
const SupplierReturnNoteSchema = new Schema<SupplierReturnNoteDoc>(
	{
		_id: { type: String, required: true },
		key: { type: String, required: true },
		supplierId: { type: String, required: true },
		number: { type: String, required: true },
		date: { type: String, required: true },
		totalPaise: { type: Number, required: true },
		usedPaise: { type: Number, required: true },
	},
	{ versionKey: false, timestamps: false, collection: COLLECTION_NAMES.SupplierReturnNote },
);
SupplierReturnNoteSchema.index(SUPPLIER_RETURN_NOTE_KEY.key, { unique: true });

export const SupplierReturnNoteModel: Model<SupplierReturnNoteDoc> =
	(models.SupplierReturnNote as Model<SupplierReturnNoteDoc>) ??
	model<SupplierReturnNoteDoc>('SupplierReturnNote', SupplierReturnNoteSchema);

/* ------------------------------------------------------------------ the register of supplier papers */

/** One key of the register: which document holds it. The holder's fields are a copy, written with the claim. */
export interface SupplierBillKeyDoc {
	_id: string;
	key: string;
	holderKind: string;
	holderId: string;
	holderParentId: string | null;
	holderNumber: string | null;
	paperNumber: string;
	claimedAt: string;
}

/**
 * "A supplier paper is in the books once" (core `bill-register.ts`): a key is held by one document, whichever kind
 * of document it is. Listed in `once-per.ts`.
 */
export const SUPPLIER_BILL_KEY = { key: { key: 1 } } as const;

const SupplierBillKeySchema = new Schema<SupplierBillKeyDoc>(
	{
		_id: { type: String, required: true },
		key: { type: String, required: true },
		holderKind: { type: String, required: true },
		holderId: { type: String, required: true },
		holderParentId: { type: String, default: null },
		holderNumber: { type: String, default: null },
		paperNumber: { type: String, default: '' },
		claimedAt: { type: String, required: true },
	},
	{ versionKey: false, timestamps: false, collection: COLLECTION_NAMES.SupplierBillKey },
);
SupplierBillKeySchema.index(SUPPLIER_BILL_KEY.key, { unique: true });
SupplierBillKeySchema.index({ holderKind: 1, holderId: 1 });

export const SupplierBillKeyModel: Model<SupplierBillKeyDoc> =
	(models.SupplierBillKey as Model<SupplierBillKeyDoc>) ??
	model<SupplierBillKeyDoc>('SupplierBillKey', SupplierBillKeySchema);

/* ------------------------------------------------------------------ stock */

const StockHoldSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		variantId: { type: String, required: true },
		productId: { type: String, required: true },
		quantity: { type: Number, required: true },
		reason: { type: String, required: true },
		status: { type: String, required: true },
		since: { type: String, required: true },
		/** Where the held pieces are (brief "Locations, refunds and money from abroad" §2); none on older holds. */
		locationId: { type: String },
	},
	{ ...loose, collection: COLLECTION_NAMES.StockHold },
);
StockHoldSchema.index({ status: 1, reason: 1, since: 1 });
StockHoldSchema.index({ variantId: 1, status: 1 });

export const StockHoldModel: Model<AggregateDoc> =
	(models.StockHold as Model<AggregateDoc>) ?? model<AggregateDoc>('StockHold', StockHoldSchema);

/** Every manual stock change, applied or waiting for approval (P2): the approvals queue and its record. */
const StockAdjustmentSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		kind: { type: String, required: true },
		status: { type: String, required: true },
		variantId: { type: String, default: null },
		requestedBy: { type: String, default: null },
		requestedAt: { type: String, required: true },
		requestKey: { type: String, default: null },
	},
	// Filters name fields this loose schema doesn't declare (totals, lines, decisions, search): keep them.
	{ ...loose, strictQuery: false, collection: COLLECTION_NAMES.StockAdjustment },
);
StockAdjustmentSchema.index({ status: 1, requestedAt: -1, _id: -1 });
StockAdjustmentSchema.index({ requestKey: 1 }, { unique: true, partialFilterExpression: { requestKey: IS_TEXT } });
StockAdjustmentSchema.index({ variantId: 1, requestedAt: -1 });

photoKey(StockAdjustmentSchema, 'photoAssetIds');
export const StockAdjustmentModel: Model<AggregateDoc> =
	(models.StockAdjustment as Model<AggregateDoc>) ?? model<AggregateDoc>('StockAdjustment', StockAdjustmentSchema);

const StockCountSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		status: { type: String, required: true },
		startedAt: { type: String, required: true },
		version: { type: Number, required: true },
	},
	// Filters name fields this loose schema doesn't declare (the location counted): keep them.
	{ ...loose, strictQuery: false, collection: COLLECTION_NAMES.StockCount },
);
StockCountSchema.index({ number: 1 }, { unique: true });
StockCountSchema.index({ status: 1, startedAt: -1 });
/** The counts posted from a day on, asked when a bill of goods that came before them is posted. */
StockCountSchema.index({ status: 1, postedAt: 1 });

export const StockCountModel: Model<AggregateDoc> =
	(models.StockCount as Model<AggregateDoc>) ?? model<AggregateDoc>('StockCount', StockCountSchema);

/** A posted opening-stock load: its number, rows and who posted it (o01). */
const OpeningStockSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		postedAt: { type: String, required: true },
		requestKey: { type: String, required: true },
		// Declared so a filter on it is kept (strict queries drop undeclared paths).
		on: { type: String, default: null },
	},
	{ ...loose, collection: COLLECTION_NAMES.OpeningStock },
);
OpeningStockSchema.index({ number: 1 }, { unique: true });
OpeningStockSchema.index({ requestKey: 1 }, { unique: true });

export const OpeningStockModel: Model<AggregateDoc> =
	(models.OpeningStock as Model<AggregateDoc>) ?? model<AggregateDoc>('OpeningStock', OpeningStockSchema);

/** The purchases-and-stock settings: one document, `_id: 'inventory'`. */
const InventorySettingsSchema = new Schema<AggregateDoc>(
	// `updatedAt` is declared so the stale-save filter keeps it (strict queries drop undeclared paths).
	{ _id: { type: String, required: true }, updatedAt: { type: String, default: null } },
	{ ...loose, collection: COLLECTION_NAMES.InventorySettings },
);

export const InventorySettingsModel: Model<AggregateDoc> =
	(models.InventorySettings as Model<AggregateDoc>) ??
	model<AggregateDoc>('InventorySettings', InventorySettingsSchema);

/** One document, `_id: 'shop'`: Settings › Shop details. */
const ShopDetailsSchema = new Schema<AggregateDoc>(
	// `updatedAt` is declared so the stale-save filter keeps it (strict queries drop undeclared paths).
	{ _id: { type: String, required: true }, updatedAt: { type: String, default: null } },
	{ ...loose, collection: COLLECTION_NAMES.ShopDetails },
);

export const ShopDetailsModel: Model<AggregateDoc> =
	(models.ShopDetails as Model<AggregateDoc>) ?? model<AggregateDoc>('ShopDetails', ShopDetailsSchema);

/**
 * Document number counters (`sequences`): `_id` is `{series}:{year}`, with `@{scope}` after the series for a counter
 * one GST registration keeps (`MongoNumberAllocator`'s `counterId`). A counter started from an opening number (go-live
 * in the middle of a year) keeps it, with its series, scope and year, who set it and when.
 */
export interface SequenceDoc {
	_id: string;
	seq: number;
	/** How often a save met this counter (`NumberAllocatorPort.meet`): it only has to change, and nothing reads it. */
	met?: number;
	opening?: {
		series: string;
		scope: string;
		year: string;
		lastNumber: number;
		note: string;
		setBy: string | null;
		setAt: string;
	} | null;
}

const SequenceSchema = new Schema<SequenceDoc>(
	{
		_id: { type: String, required: true },
		seq: { type: Number, required: true },
		met: Number,
		opening: {
			type: new Schema(
				{
					series: String,
					scope: String,
					year: String,
					lastNumber: Number,
					note: String,
					setBy: { type: String, default: null },
					setAt: String,
				},
				{ _id: false },
			),
			default: undefined,
		},
	},
	{ collection: COLLECTION_NAMES.Sequence, versionKey: false, timestamps: false },
);

export const SequenceModel: Model<SequenceDoc> =
	(models.Sequence as Model<SequenceDoc>) ?? model<SequenceDoc>('Sequence', SequenceSchema);

/**
 * Settings › Document formats (`documentFormats`; bundle builder brief F, approved 2026-11-22). A format is blocks in
 * order, each naming only fields its document has. A partial unique index keeps exactly one active format per
 * document even if two switches race.
 */
export interface DocumentFormatDoc {
	_id: string;
	doc: string;
	name: string;
	about: string;
	paper: string;
	/** §9: what it makes; formats saved before it have none and make a PDF. */
	output?: string;
	blocks: unknown[];
	active: boolean;
	seeded: boolean;
	version: number;
	updatedBy: string | null;
	createdAt?: Date;
	updatedAt?: Date;
}

const DocumentFormatSchema = new Schema<DocumentFormatDoc>(
	{
		_id: { type: String, required: true },
		doc: { type: String, required: true },
		name: { type: String, required: true },
		about: { type: String, default: '' },
		paper: { type: String, enum: ['a4', 'a5', 'roll80'], default: 'a4' },
		output: { type: String, enum: ['pdf', 'xlsx'], default: 'pdf' },
		blocks: { type: [Schema.Types.Mixed], default: [] },
		active: { type: Boolean, default: false },
		seeded: { type: Boolean, default: false },
		version: { type: Number, default: 1 },
		updatedBy: { type: String, default: null },
	},
	{ collection: COLLECTION_NAMES.DocumentFormat, timestamps: true, minimize: false },
);
// §9 (locations brief 9.1): one active format per document and output (a statement's PDF and Excel are both on).
DocumentFormatSchema.index({ doc: 1, output: 1 }, { unique: true, partialFilterExpression: { active: true } });
DocumentFormatSchema.index({ doc: 1, name: 1 });

export const DocumentFormatModel: Model<DocumentFormatDoc> =
	(models.DocumentFormat as Model<DocumentFormatDoc>) ??
	model<DocumentFormatDoc>('DocumentFormat', DocumentFormatSchema);

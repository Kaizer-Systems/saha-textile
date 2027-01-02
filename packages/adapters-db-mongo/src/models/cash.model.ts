import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { photoKey } from './photo-key';

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;
const reuse = (name: string, schema: Schema<AggregateDoc>): Model<AggregateDoc> =>
	(models[name] as Model<AggregateDoc>) ?? model<AggregateDoc>(name, schema);

/** Settings › Cash boxes: one document (`_id: 'cash'`) with the notes and coins and the rules (accounts brief O1). */
const CashSettingSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CashSetting },
);
export const CashSettingModel = reuse('CashSetting', CashSettingSchema);

/** Cash boxes: each has its own ledger, used by no other box. */
const CashBoxSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, ledgerId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CashBox },
);
CashBoxSchema.index({ ledgerId: 1 }, { unique: true });
CashBoxSchema.index({ locationId: 1 });
export const CashBoxModel = reuse('CashBox', CashBoxSchema);

/** One sheet per box and day; at most one open per box. */
const CashSheetSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, boxId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CashSheet },
);
CashSheetSchema.index({ boxId: 1, date: 1 }, { unique: true });
CashSheetSchema.index(
	{ boxId: 1 },
	{ unique: true, partialFilterExpression: { status: 'open' }, name: 'one_open_sheet' },
);
CashSheetSchema.index({ date: -1, status: 1 });
export const CashSheetModel = reuse('CashSheet', CashSheetSchema);

/** A sheet's lines: one per voucher and box, written in the voucher's transaction. */
const CashSheetLineSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, boxId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CashSheetLine },
);
CashSheetLineSchema.index({ voucherId: 1, boxId: 1 }, { unique: true });
CashSheetLineSchema.index({ sheetId: 1, at: 1 });
CashSheetLineSchema.index({ boxId: 1, sheetId: 1 });
export const CashSheetLineModel = reuse('CashSheetLine', CashSheetLineSchema);

/** Petty expenses: PC numbers unique; looked up by box until refilled, and by day and payee for the cash limit. */
const PettyExpenseSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, number: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.PettyExpense },
);
PettyExpenseSchema.index({ number: 1 }, { unique: true });
PettyExpenseSchema.index({ boxId: 1, refillId: 1 });
PettyExpenseSchema.index({ date: 1, paidToKey: 1 });
photoKey(PettyExpenseSchema, 'billMediaId');
export const PettyExpenseModel = reuse('PettyExpense', PettyExpenseSchema);

/** Staff expense claims: EC numbers unique. */
const ExpenseClaimSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		status: String,
		payBack: String,
		/** The cash box a claim was paid back from, and when: the cash its person got that day. */
		payBoxId: String,
		paidAt: String,
		staffUserId: String,
		/** The payroll run that took a claim paid back with a salary; missing until one does. */
		payrollRunId: String,
	},
	{ ...loose, collection: COLLECTION_NAMES.ExpenseClaim },
);
ExpenseClaimSchema.index({ number: 1 }, { unique: true });
ExpenseClaimSchema.index({ status: 1, spentOn: -1 });
ExpenseClaimSchema.index({ status: 1, paidAt: 1 });
photoKey(ExpenseClaimSchema, 'billMediaId');
export const ExpenseClaimModel = reuse('ExpenseClaim', ExpenseClaimSchema);

/**
 * One turn (`cashTurns`): on a cash box, a payee's day or a buyer's day, and on whatever else steps have to take one
 * after the other (`gstReturnTurn`, `OLD_ADDRESSES_TURN`), as `MongoCashRepository.takeTurns` writes it.
 */
export interface CashTurnDoc {
	_id: string;
	turns: number;
	expiresAt: Date | null;
}

/**
 * Machinery, not data: a rule that reads a total and then adds to it (cash in a box, cash paid to one person in a day,
 * cash taken from one buyer in a day) first raises its row here in the same transaction, so two of them at once, in
 * one copy or two, run one after the other. A row for one day removes itself some days later.
 */
const CashTurnSchema = new Schema<CashTurnDoc>(
	{
		_id: { type: String, required: true },
		turns: { type: Number, required: true },
		expiresAt: { type: Date, default: null },
	},
	{ versionKey: false, timestamps: false, collection: COLLECTION_NAMES.CashTurn },
);
CashTurnSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const CashTurnModel: Model<CashTurnDoc> =
	(models.CashTurn as Model<CashTurnDoc>) ?? model<CashTurnDoc>('CashTurn', CashTurnSchema);

/** Brief 26 B5: deposits and cash moves made by one person, waiting for a second. */
const CashMoveRequestSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, boxId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CashMoveRequest },
);
CashMoveRequestSchema.index({ status: 1, madeAt: -1 });
CashMoveRequestSchema.index({ boxId: 1, status: 1 });
CashMoveRequestSchema.index({ toId: 1, status: 1 });
export const CashMoveRequestModel = reuse('CashMoveRequest', CashMoveRequestSchema);

/** Brief 26 B2: TDS deducted on payments; one per payment at most. */
const TdsDeductionSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		date: String,
		code: String,
		source: { type: Schema.Types.Mixed },
		challanId: { type: String, default: null },
		// The last run that matched the month and section's challans to it: written so that two at once take turns.
		tieRun: String,
	},
	{ ...loose, collection: COLLECTION_NAMES.TdsDeduction },
);
TdsDeductionSchema.index({ 'source.type': 1, 'source.id': 1 }, { unique: true });
TdsDeductionSchema.index({ date: 1 });
export const TdsDeductionModel = reuse('TdsDeduction', TdsDeductionSchema);

/** Brief 26 B3: challans paying a month's TDS of one section. */
/** Brief 26 revision 10, H7: TDS customers deducted from what they paid us (TDS receivable). */
const TdsReceivableSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.TdsReceivable },
);
TdsReceivableSchema.index({ date: 1 });
TdsReceivableSchema.index({ receiptId: 1 });
export const TdsReceivableModel = reuse('TdsReceivable', TdsReceivableSchema);

const TdsChallanSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, month: String, code: String },
	{ ...loose, collection: COLLECTION_NAMES.TdsChallan },
);
TdsChallanSchema.index({ month: -1, code: 1 });
export const TdsChallanModel = reuse('TdsChallan', TdsChallanSchema);

/** A quarter's TDS return as filed, then its corrections; the quarter is the `_id`, so it is marked filed once. */
const TdsFilingSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.TdsFiling },
);
photoKey(TdsFilingSchema, 'returns.acknowledgement.assetId');
export const TdsFilingModel = reuse('TdsFiling', TdsFilingSchema);

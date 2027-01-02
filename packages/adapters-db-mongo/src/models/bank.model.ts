import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { IS_TEXT } from './is-text';
import { photoKey } from './photo-key';

/** Bank accounts (accounts brief BA): one per bank ledger; an IFSC and number only once. */
const BankAccountSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, ledgerId: { type: String, required: true } },
	{
		strict: false,
		strictQuery: false,
		versionKey: false,
		timestamps: false,
		collection: COLLECTION_NAMES.BankAccount,
	},
);
BankAccountSchema.index({ ledgerId: 1 }, { unique: true });
BankAccountSchema.index({ ifsc: 1, number: 1 }, { unique: true });
export const BankAccountModel: Model<AggregateDoc> =
	(models['BankAccount'] as Model<AggregateDoc>) ?? model<AggregateDoc>('BankAccount', BankAccountSchema);

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;
const reuse = (name: string, schema: Schema<AggregateDoc>): Model<AggregateDoc> =>
	(models[name] as Model<AggregateDoc>) ?? model<AggregateDoc>(name, schema);

/** BA5: a bank's statement layout, matched once. */
export const BankLayoutModel = reuse(
	'BankLayout',
	new Schema<AggregateDoc>(
		{ _id: { type: String, required: true } },
		{ ...loose, collection: COLLECTION_NAMES.BankLayout },
	),
);

/** BA6: a statement's lines, each once per account. */
const BankLineSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		bankAccountId: { type: String, required: true },
		key: { type: String, required: true },
	},
	{ ...loose, collection: COLLECTION_NAMES.BankLine },
);
BankLineSchema.index({ bankAccountId: 1, key: 1 }, { unique: true });
BankLineSchema.index({ bankAccountId: 1, date: -1, status: 1 });
// A statement's page in its own order; the one above counts its lines by status.
BankLineSchema.index({ bankAccountId: 1, date: -1, _id: -1 });
// The lines of an account that hold an entry, asked in the step that matches one.
BankLineSchema.index({ bankAccountId: 1, 'match.voucherIds': 1 });
export const BankLineModel = reuse('BankLine', BankLineSchema);

/** Each statement import. */
export const BankImportModel = reuse(
	'BankImport',
	new Schema<AggregateDoc>(
		{ _id: { type: String, required: true } },
		{ ...loose, collection: COLLECTION_NAMES.BankImport },
	),
);

/** BA10: the matching rules a person added or switched; the app's own rules are kept here once changed. */
export const BankMatchRuleModel = reuse(
	'BankMatchRule',
	new Schema<AggregateDoc>(
		{ _id: { type: String, required: true } },
		{ ...loose, collection: COLLECTION_NAMES.BankMatchRule },
	),
);

/**
 * Q10: gateway payouts and courier COD remittances. `holds` is what a payout keeps for itself while it stands (core
 * `payoutHolds`): its reference at its bank account, and from its gateway or provider's row, never by the provider's
 * name. Written with the payout, by the repository, from the payout's own fields, which don't change afterwards.
 */
const SettlementSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		kind: String,
		provider: String,
		payoutReference: String,
		gateway: String,
		methodRowId: String,
		bankAccountId: String,
		holds: { type: [String], default: undefined },
		/** A-11: what still waits in Suspense for its payments, the sum of its rows', written in the step that changes them. */
		waitingPaise: Number,
		/** C-13: the mark of an import taken back; every read of what payouts paid leaves such a payout out. */
		undone: { type: Schema.Types.Mixed },
	},
	{ ...loose, collection: COLLECTION_NAMES.Settlement },
);
/** One standing payout per reference held. */
export const PAYOUT_HOLD_KEY = {
	key: { holds: 1 },
	partialFilterExpression: { holds: IS_TEXT },
} as const;
SettlementSchema.index(PAYOUT_HOLD_KEY.key, {
	unique: true,
	partialFilterExpression: PAYOUT_HOLD_KEY.partialFilterExpression,
});
SettlementSchema.index({ kind: 1, date: -1, _id: -1 });
SettlementSchema.index({ 'rows.paymentId': 1 });
SettlementSchema.index({ waitingPaise: 1 }, { partialFilterExpression: { waitingPaise: { $gt: 0 } } });
export const SettlementModel = reuse('Settlement', SettlementSchema);

/** Brief 26 revision 10, H8: a provider's monthly fee invoice, one per provider and month. */
const FeeInvoiceSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, methodRowId: String, month: String },
	{ ...loose, collection: COLLECTION_NAMES.FeeInvoice },
);
FeeInvoiceSchema.index({ methodRowId: 1, month: 1 }, { unique: true });
FeeInvoiceSchema.index({ month: -1 });
export const FeeInvoiceModel = reuse('FeeInvoice', FeeInvoiceSchema);

/** G4: GST return drafts, one per registration, return and month. */
const GstReturnDraftSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, gstRegistrationId: String, returnType: String, month: String },
	{ ...loose, collection: COLLECTION_NAMES.GstReturnDraft },
);
GstReturnDraftSchema.index({ gstRegistrationId: 1, returnType: 1, month: 1 }, { unique: true });
export const GstReturnDraftModel = reuse('GstReturnDraft', GstReturnDraftSchema);

/**
 * G5: imported GSTR-2B files, one per registration and month. `minimize: false` keeps empty objects (a first import's
 * decisions are `{}`), which the contract requires when the file is read back.
 */
const Gstr2bImportSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, gstRegistrationId: String, month: String },
	{ ...loose, collection: COLLECTION_NAMES.Gstr2bImport, minimize: false },
);
Gstr2bImportSchema.index({ gstRegistrationId: 1, month: 1 }, { unique: true });
export const Gstr2bImportModel = reuse('Gstr2bImport', Gstr2bImportSchema);

/** G9: why each GSTR-9 table differs from the books; `_id` is `<registration>|<year>`. */
const GstAnnualNoteSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GstAnnualNote },
);
export const GstAnnualNoteModel = reuse('GstAnnualNote', GstAnnualNoteSchema);

/** V2: reports saved from the builder. */
const ReportDefinitionSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.ReportDefinition },
);
export const ReportDefinitionModel = reuse('ReportDefinition', ReportDefinitionSchema);

/** R1: fixed assets, one per tag. */
const FixedAssetSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		tag: String,
		status: String,
		method: String,
		residualINR: Number,
		version: Number,
	},
	{ ...loose, collection: COLLECTION_NAMES.FixedAsset },
);
FixedAssetSchema.index({ tag: 1 }, { unique: true });
export const FixedAssetModel = reuse('FixedAsset', FixedAssetSchema);

/** R5: rent and recurring entries. */
const RecurringEntrySchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.RecurringEntry },
);
export const RecurringEntryModel = reuse('RecurringEntry', RecurringEntrySchema);

/** S3, S5, S8: payroll. */
export const EmployeeModel = reuse(
	'Employee',
	new Schema<AggregateDoc>(
		{ _id: { type: String, required: true } },
		{ ...loose, collection: COLLECTION_NAMES.Employee },
	),
);
export const PayrollAttendanceModel = reuse(
	'PayrollAttendance',
	new Schema<AggregateDoc>(
		{ _id: { type: String, required: true } },
		{ ...loose, collection: COLLECTION_NAMES.PayrollAttendance },
	),
);
/** Brief 26 AT: one person's day, keyed `${employeeId}_${day}`; read by person and month, or store and month. */
const AttendanceDaySchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.AttendanceDay },
);
AttendanceDaySchema.index({ employeeId: 1, day: 1 });
AttendanceDaySchema.index({ locationId: 1, day: 1 });
export const AttendanceDayModel = reuse('AttendanceDay', AttendanceDaySchema);

/**
 * Brief 26 PN3: one person's month of penalty corrections and what the lock took. `minimize: false` keeps empty
 * objects (a lock that took no leave keeps `taken.leaveByType: {}`), which the contract reads back (payfix bug 1).
 */
const PenaltyMonthSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.PenaltyMonth, minimize: false },
);
PenaltyMonthSchema.index({ month: 1, employeeId: 1 });
PenaltyMonthSchema.index({ 'corrections.status': 1, locationId: 1 });
export const PenaltyMonthModel = reuse('PenaltyMonth', PenaltyMonthSchema);

/** Brief 26 N6, N7: a day marked on a location's calendar (an extra working day or a closure). */
const CalendarDaySchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CalendarDay },
);
CalendarDaySchema.index({ day: 1, locationId: 1 });
export const CalendarDayModel = reuse('CalendarDay', CalendarDaySchema);

/** Brief 26 N12: a document as issued (a salary revision letter), with its format and figures. */
const IssuedDocumentSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.IssuedDocument },
);
IssuedDocumentSchema.index({ employeeId: 1, issuedAt: -1 });
export const IssuedDocumentModel = reuse('IssuedDocument', IssuedDocumentSchema);

/** Payroll documents brief PD6 (2 Dec 2026): a signature saved for document formats; its file is in private storage. */
const DocumentSignatureSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.DocumentSignature },
);
DocumentSignatureSchema.index({ savedAt: -1 });
export const DocumentSignatureModel = reuse('DocumentSignature', DocumentSignatureSchema);
/** S5: one run a month; the unique month keeps two people preparing the same month at once from making two runs. */
const PayrollRunSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, month: String },
	{ ...loose, collection: COLLECTION_NAMES.PayrollRun },
);
PayrollRunSchema.index({ month: 1 }, { unique: true });
export const PayrollRunModel = reuse('PayrollRun', PayrollRunSchema);

/** S1, S4, S7, S9: payroll rule versions, structure templates, returns marked filed and advances. */
const payrollModel = (name: string, collection: string) =>
	reuse(name, new Schema<AggregateDoc>({ _id: { type: String, required: true } }, { ...loose, collection }));
export const PayrollRulesModel = payrollModel('PayrollRules', COLLECTION_NAMES.PayrollRules);
/** The States' minimum-wage notices, laid into the rule versions saved before them. */
export const WageNoticeModel = payrollModel('WageNotice', COLLECTION_NAMES.WageNotice);
export const SalaryTemplateModel = payrollModel('SalaryTemplate', COLLECTION_NAMES.SalaryTemplate);
/** Brief 26 SR3: increment plans saved by name. */
export const IncrementPlanModel = payrollModel('IncrementPlan', COLLECTION_NAMES.IncrementPlan);
export const StatutoryFilingModel = payrollModel('StatutoryFiling', COLLECTION_NAMES.StatutoryFiling);
export const StatutoryPaymentModel = payrollModel('StatutoryPayment', COLLECTION_NAMES.StatutoryPayment);
export const PayrollAdvanceModel = payrollModel('PayrollAdvance', COLLECTION_NAMES.PayrollAdvance);
export const YearCloseModel = payrollModel('YearClose', COLLECTION_NAMES.YearClose);
/**
 * The same opening balances are brought in once: one standing import per `balancesKey` (what was brought in, the day
 * the books start and the location, as the API names it). An undone import no longer counts, and an import saved
 * before the key was kept carries none, so it is never in the index.
 */
export const BOOKS_IMPORT_KEY = {
	key: { balancesKey: 1 },
	partialFilterExpression: { balancesKey: IS_TEXT, undoneAt: null },
} as const;
const BooksImportSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.BooksImport },
);
BooksImportSchema.index(BOOKS_IMPORT_KEY.key, {
	unique: true,
	partialFilterExpression: BOOKS_IMPORT_KEY.partialFilterExpression,
});
export const BooksImportModel = reuse('BooksImport', BooksImportSchema);
const ExpenseBillSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.ExpenseBill },
);
photoKey(ExpenseBillSchema, 'attachments.assetId');
export const ExpenseBillModel = reuse('ExpenseBill', ExpenseBillSchema);

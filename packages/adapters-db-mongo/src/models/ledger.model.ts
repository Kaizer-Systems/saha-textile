import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { IS_TEXT } from './is-text';
import { photoKey } from './photo-key';

// strictQuery off: filters name fields these loose schemas don't declare (reverseOn, holderId…), which Mongoose
// would otherwise drop from the query and match every row.
const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/** The chart's groups (accounts brief Q1); `_id` is the group id. */
const AccountGroupSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, systemKey: { type: String, default: null } },
	{ ...loose, collection: COLLECTION_NAMES.AccountGroup },
);
AccountGroupSchema.index({ systemKey: 1 }, { unique: true, partialFilterExpression: { systemKey: IS_TEXT } });
export const AccountGroupModel: Model<AggregateDoc> =
	(models.AccountGroup as Model<AggregateDoc>) ?? model<AggregateDoc>('AccountGroup', AccountGroupSchema);

/** Ledgers; posting rules find system ledgers by `systemKey`. */
const LedgerSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		systemKey: { type: String, default: null },
		groupId: { type: String, required: true },
		updatedAt: { type: String, default: null },
	},
	{ ...loose, collection: COLLECTION_NAMES.Ledger },
);
LedgerSchema.index({ systemKey: 1 }, { unique: true, partialFilterExpression: { systemKey: IS_TEXT } });
export const LedgerModel: Model<AggregateDoc> =
	(models.Ledger as Model<AggregateDoc>) ?? model<AggregateDoc>('Ledger', LedgerSchema);

/** Posted vouchers (Q3, Q4 and every document's posting); a repeated idempotency key is refused by the index. */
const JournalVoucherSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		date: { type: String, required: true },
		kind: { type: String, required: true },
		idempotencyKey: { type: String, default: null },
		/** Counted up by each bank line matched to it (`claimForBankLine`). */
		bankLineRevision: { type: Number },
	},
	{ ...loose, collection: COLLECTION_NAMES.JournalVoucher },
);
JournalVoucherSchema.index(
	{ idempotencyKey: 1 },
	{ unique: true, partialFilterExpression: { idempotencyKey: IS_TEXT } },
);
// The register's own order to its end: two registrations may have one number on one day.
JournalVoucherSchema.index({ date: -1, number: -1, _id: -1 });
JournalVoucherSchema.index({ reverseOn: 1, reversedById: 1 });
JournalVoucherSchema.index({ 'source.type': 1, 'source.id': 1 });
// E1: a voucher's later versions, found by its first version.
JournalVoucherSchema.index({ firstVersionId: 1 }, { partialFilterExpression: { firstVersionId: IS_TEXT } });
photoKey(JournalVoucherSchema, 'attachments.assetId');
export const JournalVoucherModel: Model<AggregateDoc> =
	(models.JournalVoucher as Model<AggregateDoc>) ?? model<AggregateDoc>('JournalVoucher', JournalVoucherSchema);

/** One row per voucher line, so ledgers, locations and GSTINs read fast on a large set of books. */
const JournalLineSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		voucherId: { type: String, required: true },
		ledgerId: { type: String, required: true },
		locationId: { type: String, required: true },
		date: { type: String, required: true },
		// Copied value: the voucher's own `ownDate`, written with it in the same transaction and never changed after.
		ownDate: { type: String },
	},
	{ ...loose, collection: COLLECTION_NAMES.JournalLine },
);
JournalLineSchema.index({ ledgerId: 1, date: 1 });
JournalLineSchema.index({ gstRegistrationId: 1, date: 1 });
JournalLineSchema.index({ locationId: 1, date: 1 });
JournalLineSchema.index({ voucherId: 1 });
export const JournalLineModel: Model<AggregateDoc> =
	(models.JournalLine as Model<AggregateDoc>) ?? model<AggregateDoc>('JournalLine', JournalLineSchema);

/** One row per month and part of the books (T1); `_id` is `<month>:<part>`. */
const PeriodLockSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.PeriodLock },
);
export const PeriodLockModel: Model<AggregateDoc> =
	(models.PeriodLock as Model<AggregateDoc>) ?? model<AggregateDoc>('PeriodLock', PeriodLockSchema);

/** Who is editing which document (D10); `_id` is `<type>:<id>`. */
const DocumentLockSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, lastActiveAt: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.DocumentLock },
);
export const DocumentLockModel: Model<AggregateDoc> =
	(models.DocumentLock as Model<AggregateDoc>) ?? model<AggregateDoc>('DocumentLock', DocumentLockSchema);

/** Q3 drafts: vouchers saved before Post, with no number. */
const VoucherDraftSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, updatedAt: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.VoucherDraft },
);
VoucherDraftSchema.index({ updatedAt: -1 });
/** Once per key: one recurring entry's draft per day (`recurring:<entryId>:<day>`); drafts by hand carry none. */
VoucherDraftSchema.index({ key: 1 }, { unique: true, partialFilterExpression: { key: IS_TEXT } });
photoKey(VoucherDraftSchema, 'attachments.assetId');
export const VoucherDraftModel: Model<AggregateDoc> =
	(models.VoucherDraft as Model<AggregateDoc>) ?? model<AggregateDoc>('VoucherDraft', VoucherDraftSchema);

/** G8: returns marked filed; `_id` is `<gstRegistrationId>:<returnType>:<month>`. */
const GstReturnSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, at: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.GstReturn },
);
photoKey(GstReturnSchema, 'acknowledgement.assetId');
export const GstReturnModel: Model<AggregateDoc> =
	(models.GstReturn as Model<AggregateDoc>) ?? model<AggregateDoc>('GstReturn', GstReturnSchema);

/** "Days to put right": an entry signed off with a reason; `_id` is `<kind>:<the entry's id>`, so it is signed once. */
const OldDaySignOffSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, at: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.OldDaySignOff },
);
export const OldDaySignOffModel: Model<AggregateDoc> =
	(models.OldDaySignOff as Model<AggregateDoc>) ?? model<AggregateDoc>('OldDaySignOff', OldDaySignOffSchema);

/** Tax invoices (accounts brief D1); a number is unique within its GSTIN, and a shipment has one invoice. */
const TaxInvoiceSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		gstin: { type: String, required: true },
		status: { type: String },
		locationId: { type: String },
		reportedIn: { type: String },
		taxIn: { type: String },
		// The day its order was made, kept as issued; absent on an invoice made before it was kept.
		orderDate: { type: String },
		// How its order had been paid when it was made, kept as issued; absent on an invoice made before it was kept.
		paid: { type: Schema.Types.Mixed },
		// An invoice on credit (days, due day, settled day), and the messages about it that went to its buyer: read and
		// written by the reminder round and "Send tax invoice". Both are absent on an invoice that has none.
		credit: { type: Schema.Types.Mixed },
		reminders: { type: [Schema.Types.Mixed], default: undefined },
	},
	{ ...loose, collection: COLLECTION_NAMES.TaxInvoice },
);
TaxInvoiceSchema.index({ gstin: 1, number: 1 }, { unique: true });
TaxInvoiceSchema.index({ shipmentId: 1 }, { unique: true, partialFilterExpression: { shipmentId: IS_TEXT } });
TaxInvoiceSchema.index({ orderId: 1 });
TaxInvoiceSchema.index({ date: -1, number: -1, _id: -1 });
// The few papers entered after their own month's return was closed, by the return that takes them.
TaxInvoiceSchema.index({ gstin: 1, reportedIn: 1 }, { partialFilterExpression: { reportedIn: IS_TEXT } });
TaxInvoiceSchema.index({ gstin: 1, taxIn: 1 }, { partialFilterExpression: { taxIn: IS_TEXT } });
/** Invoices on credit by the day their money is due: the payment reminder round reads them (not a "once per" rule). */
TaxInvoiceSchema.index({ 'credit.dueOn': 1 }, { partialFilterExpression: { 'credit.dueOn': { $type: 'string' } } });
export const TaxInvoiceModel: Model<AggregateDoc> =
	(models.TaxInvoice as Model<AggregateDoc>) ?? model<AggregateDoc>('TaxInvoice', TaxInvoiceSchema);

/** Accounts templates (T2): one document per template, its versions inside; `code` is unique. */
const AccountsTemplateSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, code: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.AccountsTemplate },
);
AccountsTemplateSchema.index({ code: 1 }, { unique: true });
export const AccountsTemplateModel: Model<AggregateDoc> =
	(models.AccountsTemplate as Model<AggregateDoc>) ?? model<AggregateDoc>('AccountsTemplate', AccountsTemplateSchema);

/** Which version of each template the books were installed from; `_id` is the template code. */
const TemplateInstallSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.TemplateInstall },
);
export const TemplateInstallModel: Model<AggregateDoc> =
	(models.TemplateInstall as Model<AggregateDoc>) ?? model<AggregateDoc>('TemplateInstall', TemplateInstallSchema);

/** Ledger settings, one document each by `_id` (`moneyLanding`: where money lands, AP-D1). */
const LedgerSettingSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.LedgerSetting },
);
export const LedgerSettingModel: Model<AggregateDoc> =
	(models.LedgerSetting as Model<AggregateDoc>) ?? model<AggregateDoc>('LedgerSetting', LedgerSettingSchema);

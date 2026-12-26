import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { IS_TEXT } from './is-text';

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/** Returns (accounts brief B2, B3); `_id` is the return id. */
const OrderReturnSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, orderId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.OrderReturn },
);
OrderReturnSchema.index({ orderId: 1 });
OrderReturnSchema.index({ number: 1 }, { unique: true });
export const OrderReturnModel: Model<AggregateDoc> =
	(models.OrderReturn as Model<AggregateDoc>) ?? model<AggregateDoc>('OrderReturn', OrderReturnSchema);

/** Credit notes (B4–B11): a number is unique within its GSTIN once issued; drafts have none. */
const CreditNoteSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, gstin: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.CreditNote },
);
CreditNoteSchema.index({ gstin: 1, number: 1 }, { unique: true, partialFilterExpression: { number: IS_TEXT } });
CreditNoteSchema.index({ orderId: 1 });
CreditNoteSchema.index({ invoiceId: 1 });
CreditNoteSchema.index({ date: -1, createdAt: -1, _id: -1 });
export const CreditNoteModel: Model<AggregateDoc> =
	(models.CreditNote as Model<AggregateDoc>) ?? model<AggregateDoc>('CreditNote', CreditNoteSchema);

/** Debit notes (B5, B9). */
const DebitNoteSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, gstin: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.DebitNote },
);
DebitNoteSchema.index({ gstin: 1, number: 1 }, { unique: true });
DebitNoteSchema.index({ orderId: 1 });
export const DebitNoteModel: Model<AggregateDoc> =
	(models.DebitNote as Model<AggregateDoc>) ?? model<AggregateDoc>('DebitNote', DebitNoteSchema);

/**
 * The index that kept one refund voucher per payment until 23 Dec 2026 (audit verdict RR-01, A-76). Building indexes
 * never removes one, so migration 0037 drops it by this name.
 */
export const REFUND_VOUCHER_OLD_PAYMENT_INDEX = 'paymentId_1';

/** One refund voucher per payment and refund event (`eventKey`): the once-per rule since 23 Dec 2026. */
export const REFUND_VOUCHER_EVENT_KEY = { paymentId: 1, eventKey: 1 } as const;

/**
 * The index that kept one RF number in the whole company until 23 Dec 2026. Each GST registration now counts its own
 * Refund voucher series (numbering review N4), so migration 0049 drops it by this name.
 */
export const REFUND_VOUCHER_OLD_NUMBER_INDEX = 'number_1';

/** One RF number per GST registration (N4); the register of issued numbers guards the series itself. */
export const REFUND_VOUCHER_NUMBER_KEY = { gstRegistrationId: 1, number: 1 } as const;

/** Refund vouchers (C, Rule 51): one per payment and refund event; an RF number is unique within its GST registration. */
const RefundVoucherSchema = new Schema<AggregateDoc>(
	{ _id: { type: String, required: true }, paymentId: { type: String, required: true } },
	{ ...loose, collection: COLLECTION_NAMES.RefundVoucher },
);
RefundVoucherSchema.index(REFUND_VOUCHER_NUMBER_KEY, { unique: true });
RefundVoucherSchema.index(REFUND_VOUCHER_EVENT_KEY, { unique: true });
RefundVoucherSchema.index({ orderId: 1 });
RefundVoucherSchema.index({ date: -1, number: -1, _id: -1 });
export const RefundVoucherModel: Model<AggregateDoc> =
	(models.RefundVoucher as Model<AggregateDoc>) ?? model<AggregateDoc>('RefundVoucher', RefundVoucherSchema);

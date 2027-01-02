import { type Model, Schema, model, models } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import type { AggregateDoc } from './purchasing.model';
import { IS_TEXT } from './is-text';
import { photoKey } from './photo-key';

const loose = { strict: false, strictQuery: false, versionKey: false, timestamps: false } as const;

/**
 * The indexes that kept one SI number and one PV number in the whole company until 23 Dec 2026. Each GST registration
 * now counts its own series (numbering review N4), so two registrations both issue number 1. Building indexes never
 * removes one, so migration 0049 drops them by this name.
 */
export const OLD_NUMBER_INDEX = 'number_1';

/** One number per GST registration (N4); the register of issued numbers guards the series itself. */
export const REGISTRATION_NUMBER_KEY = { gstRegistrationId: 1, number: 1 } as const;

/** Only issued self-invoices have a number. */
export const HAS_NUMBER = { number: IS_TEXT } as const;

/** Self-invoices (accounts brief D2, D3): an SI number is unique within its GST registration once issued; drafts have none. */
const SelfInvoiceSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		supplierId: { type: String, required: true },
		gstRegistrationId: String,
		status: String,
		date: String,
		// The day its tax counts on in the GST returns (audit C4-1.11).
		taxOn: String,
	},
	{ ...loose, collection: COLLECTION_NAMES.SelfInvoice },
);
SelfInvoiceSchema.index(REGISTRATION_NUMBER_KEY, { unique: true, partialFilterExpression: HAS_NUMBER });
SelfInvoiceSchema.index({ supplierId: 1, createdAt: 1 });
photoKey(SelfInvoiceSchema, 'attachments.assetId');
export const SelfInvoiceModel: Model<AggregateDoc> =
	(models.SelfInvoice as Model<AggregateDoc>) ?? model<AggregateDoc>('SelfInvoice', SelfInvoiceSchema);

/**
 * Payment vouchers and supplier payments (decision D5): one per payment. A PV number is unique within its GST
 * registration; an SP number, which the company counts, is kept with no registration and so is unique in the company.
 */
const PaymentVoucherSchema = new Schema<AggregateDoc>(
	{
		_id: { type: String, required: true },
		number: { type: String, required: true },
		// The GST we pay ourselves on what the voucher pays; null when we pay none.
		reverseChargeTaxINR: Number,
	},
	{ ...loose, collection: COLLECTION_NAMES.PaymentVoucher },
);
PaymentVoucherSchema.index(REGISTRATION_NUMBER_KEY, { unique: true });
PaymentVoucherSchema.index(
	{ supplierPaymentId: 1 },
	{ unique: true, partialFilterExpression: { supplierPaymentId: IS_TEXT } },
);
PaymentVoucherSchema.index({ 'against.kind': 1, 'against.id': 1 });
PaymentVoucherSchema.index({ supplierId: 1, date: 1 });
// The cash paid on a day, for the limit on cash to one person (A-70).
PaymentVoucherSchema.index({ mode: 1, date: 1 });
photoKey(PaymentVoucherSchema, 'remittance.form15cbMediaId');
export const PaymentVoucherModel: Model<AggregateDoc> =
	(models.PaymentVoucher as Model<AggregateDoc>) ?? model<AggregateDoc>('PaymentVoucher', PaymentVoucherSchema);

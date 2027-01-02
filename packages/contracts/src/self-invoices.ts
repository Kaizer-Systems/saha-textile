import { z } from 'zod';

import { TemplateCode } from './accounts-templates';
import { EnteredINR, Id, IsoDateTime, PriceINR } from './common';
import { RoleKey, VoucherAttachment } from './ledger';
import {
	BusinessSetOffShare,
	CashOverLimit,
	CashOverLimitPick,
	IsoDate,
	PaymentMode,
	TdsOnPayment,
} from './purchasing';

/**
 * Reverse charge (accounts brief D, Rules 47A and 52): something we bought on which we pay the GST ourselves: from a
 * supplier without a GSTIN, or a service the list puts on the buyer whoever supplies it. A self-invoice is made within
 * the days in force after receiving it, and each payment to the supplier gets a payment voucher. The "What" list is the
 * reverse-charge rule set (template RS-RCM), filtered by the kind of company and the day the supply was received; a
 * self-invoice keeps a copy of the rule it was made with.
 */

export const SelfInvoiceStatus = z.enum(['draft', 'issued', 'cancelled']);
export type SelfInvoiceStatus = z.infer<typeof SelfInvoiceStatus>;

/** One entry of the reverse-charge list, as offered on the form and copied onto the self-invoice. */
export const RcmChoice = z.object({
	/** The rule set and version it came from. */
	templateCode: TemplateCode,
	templateVersion: z.number().int().positive(),
	key: z.string(),
	name: z.string(),
	/** SAC. */
	code: z.string(),
	ratePercent: z.number().min(0).max(100),
	/** The role of the expense ledger it posts to. */
	expenseRole: RoleKey,
	source: z.string(),
	/** Whose supplies the rule is for; absent: only a supplier with no GST registration. */
	supplier: z.enum(['unregistered', 'any']).optional(),
	/** D6.4: the paper a registered supplier's supply takes; absent: a self-invoice, as every other. */
	registeredPaper: z.enum(['self_invoice', 'supplier_bill']).optional(),
});
export type RcmChoice = z.infer<typeof RcmChoice>;

/** What a self-invoice taxes at one rate under one service code (a bill from abroad may hold several). */
export const SelfInvoiceRateLine = z.object({
	/** SAC; empty when the bill's line has none. */
	code: z.string(),
	ratePercent: z.number().min(0).max(100),
	taxableINR: PriceINR,
	taxINR: PriceINR,
});
export type SelfInvoiceRateLine = z.infer<typeof SelfInvoiceRateLine>;

export const SelfInvoice = z.object({
	id: Id,
	/** SI/26-27/000002 once issued. */
	number: z.string().nullable(),
	/**
	 * D6.4, when the list says a registered supplier's own bill stands in for a self-invoice: that bill's number. The
	 * record then only carries the tax to the GST returns: it takes no number in our series, is never late and is not
	 * printed.
	 */
	supplierBillNumber: z.string().optional(),
	status: SelfInvoiceStatus,
	supplierId: Id,
	supplierName: z.string(),
	supplierAddress: z.string(),
	supplierStateCode: z.string(),
	/** The supplier's GSTIN on the day it was made, kept as issued on purpose; absent: not registered for GST. */
	supplierGstin: z.string().nullish(),
	rule: RcmChoice,
	/** The month the supply is for (YYYY-MM). */
	forMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
	receivedOn: IsoDate,
	/** The day it was issued. */
	date: IsoDate.nullable(),
	/**
	 * Audit C4-1.11: the day that puts its tax in a GST return, by the GST return rules (`rcm_tax_period`): its own day,
	 * or an earlier payment's while that period's return is not filed. Written with the issue and with each payment, in
	 * the same transaction, and kept once the return that holds it is filed. Missing on one issued before it was kept:
	 * its own day.
	 */
	taxOn: IsoDate.nullish(),
	locationId: Id,
	gstRegistrationId: Id.nullable(),
	/** Our State (place of supply), as its two-digit code. */
	placeOfSupply: z.string(),
	interState: z.boolean(),
	taxableINR: PriceINR,
	cgstINR: PriceINR,
	sgstINR: PriceINR,
	igstINR: PriceINR,
	taxINR: PriceINR,
	totalINR: PriceINR,
	paidINR: PriceINR,
	/** The payment vouchers issued with its payments (A7's Paid column). */
	paymentVouchers: z.array(z.object({ id: Id, number: z.string() })).default([]),
	/** Set-offs against what the same business owes us (counted in `paidINR`). */
	businessSetOffs: z.array(BusinessSetOffShare).optional(),
	/** Issued after Rule 47A's last day (`dueBy`). */
	late: z.boolean(),
	/**
	 * Rule 47A's last day (RS-GST `self_invoice_days` in force on the day received), worked out by the API when it lists
	 * self-invoices; null: no limit in force, or not worked out.
	 */
	dueBy: IsoDate.nullable().default(null),
	journalVoucherId: Id.nullable(),
	/**
	 * Brief 26 revision 10, H2: made by posting a bill from a supplier outside India: an import of services, reported in
	 * GSTR-3B 4(A)(2) rather than 4(A)(3). Its posting is the bill's voucher.
	 */
	importOfServices: z.boolean().optional(),
	/**
	 * R5-32: an import's services by code and rate, one line for each, adding up to `taxableINR` and `taxINR`. Worked out
	 * from the bill's lines as it is posted, and kept as issued on purpose: a posted bill's lines never change. Absent: one
	 * line, at `rule`'s code and rate.
	 */
	rateLines: z.array(SelfInvoiceRateLine).max(50).optional(),
	expenseBillId: Id.nullable().optional(),
	/** Revision 10, H6: the files kept with it (the supplier's bill, a statement), shown on its page, never printed. */
	attachments: z.array(VoucherAttachment).max(20).optional(),
	cancelReason: z.string().nullable(),
	version: z.number().int().nonnegative(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable(),
	issuedAt: IsoDateTime.nullable(),
	issuedBy: Id.nullable(),
	cancelledAt: IsoDateTime.nullable(),
	cancelledBy: Id.nullable(),
});
export type SelfInvoice = z.infer<typeof SelfInvoice>;

/** D2: the reverse-charge supply form. */
export const SelfInvoiceWrite = z.object({
	supplierId: Id,
	/** The reverse-charge list entry ("What"). */
	ruleKey: z.string().min(1),
	forMonth: SelfInvoice.shape.forMonth,
	receivedOn: IsoDate,
	taxableINR: EnteredINR.refine((value) => value > 0, { message: 'amount_positive' }),
	/**
	 * "Received at" (Users and Roles round 3; audit A-02: a self-invoice landed at the first location that had a GST
	 * registration): the location that RECEIVED the service or goods; for rent, the location of the building. A new
	 * one must name a location the person works at; the server refuses one that names none (`location_needed`), never
	 * picks one itself, and makes it under the GST registration that location falls under by the one location rule
	 * (its own, else the home registration), whose State decides CGST and SGST or IGST and whose Self-invoice series
	 * numbers it. A draft keeps its location when a save leaves this out. Optional in the shape only so older forms
	 * still compile.
	 */
	locationId: Id.nullable().optional(),
	/** The version the form was opened on; null for a new one. */
	version: z.number().int().nonnegative().nullable().default(null),
});
export type SelfInvoiceWrite = z.infer<typeof SelfInvoiceWrite>;

/** `locationId`: the location the self-invoice is for (its GST registration's State decides the tax shown). */
export const SelfInvoiceFormQuery = z.object({ receivedOn: IsoDate, locationId: Id.optional() });
export type SelfInvoiceFormQuery = z.infer<typeof SelfInvoiceFormQuery>;

/** What the D2 form offers: the suppliers, and the reverse-charge list for the day received. */
export const SelfInvoiceForm = z.object({
	/** `registered`: it has a GSTIN, so only the rules for any supplier are for it. */
	suppliers: z.array(
		z.object({ id: Id, name: z.string(), stateCode: z.string(), registered: z.boolean().optional() }),
	),
	choices: z.array(RcmChoice),
	/** Our State, for the place of supply. */
	placeOfSupply: z.string(),
	/** Rule 47A's last day for a supply received that day (RS-GST `self_invoice_days`); null: no limit in force. */
	dueBy: IsoDate.nullable().default(null),
});
export type SelfInvoiceForm = z.infer<typeof SelfInvoiceForm>;

/** Issue a draft: the version the page shows. */
export const SelfInvoiceIssue = z.object({
	version: z.number().int().nonnegative(),
	/**
	 * Why this is not the same supply again, when another issued self-invoice has the same supplier, rule and month (rent
	 * for two shops of one landlord). Left out, such a self-invoice is refused with the other one's number to show; the
	 * reason goes into the edit log word for word.
	 */
	sameMonthReason: z.string().trim().min(3).max(500).optional(),
});
export type SelfInvoiceIssue = z.infer<typeof SelfInvoiceIssue>;

/** "Issue" on a new one: the form, made and issued in one step. Refused, nothing of it is kept. */
export const SelfInvoiceIssueNew = SelfInvoiceWrite.extend({
	sameMonthReason: SelfInvoiceIssue.shape.sameMonthReason,
});
export type SelfInvoiceIssueNew = z.infer<typeof SelfInvoiceIssueNew>;

export const SelfInvoiceCancel = z.object({
	reason: z.string().trim().min(3).max(300),
	version: z.number().int().nonnegative(),
});
export type SelfInvoiceCancel = z.infer<typeof SelfInvoiceCancel>;

/** D3: pay the supplier of a self-invoice; a payment voucher is issued with it (Rule 52). */
export const SelfInvoicePayWrite = z.object({
	amountINR: EnteredINR.refine((value) => value > 0, { message: 'amount_positive' }),
	paidOn: IsoDate,
	mode: PaymentMode,
	reference: z.string().trim().max(80).nullable().default(null),
	/**
	 * The bank ledger paid from, when the books have more than one; for cash, the cash ledger it left (a store's cash
	 * box, or Cash), else the one playing "cash".
	 */
	paidFromLedgerId: Id.nullable().default(null),
	/** A-70: the answer for cash above the day's limit; left out, such a payment is refused with the figures to ask with. */
	cashOverLimit: CashOverLimitPick.nullable().optional(),
	version: z.number().int().nonnegative(),
	/** Brief 26 B2: TDS to deduct; `amountINR` is then what reaches the payee. */
	tds: TdsOnPayment.nullable().default(null),
	/**
	 * The late-document rule: the first open day the person accepted when the day the money left lies in a month shut
	 * for its part of the books. The payment and its voucher keep their own day; only the entry in the books takes this
	 * one. Left out, a payment in a shut month is refused with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
});
export type SelfInvoicePayWrite = z.infer<typeof SelfInvoicePayWrite>;

export const PaymentVoucherAgainst = z.object({
	/**
	 * Revision 10, H3: `supplierAdvance` is money paid before their bill, held until a bill is set against it.
	 * `openingBill` is a bill still unpaid when the books started.
	 */
	kind: z.enum(['selfInvoice', 'purchaseEntry', 'expenseBill', 'supplierAdvance', 'openingBill']),
	id: Id,
	number: z.string(),
	/** What it paid for, as A6's Against column shows it ("shop rent"). */
	detail: z.string().default(''),
});
export type PaymentVoucherAgainst = z.infer<typeof PaymentVoucherAgainst>;

/** A payment voucher (decision D5): every payment to a supplier gets one, with the reverse-charge block where it applies. */
/**
 * Brief 26 revision 10, H2: what is kept of a transfer abroad for the income-tax rules on remittances: Form 15CA's
 * acknowledgement number, the CA's 15CB certificate (from Media), or that neither was needed. Whether one is needed is the
 * CA's answer to D12.8.
 */
export const RemittanceRecord = z.object({
	form15caAck: z.string().trim().max(40).nullable(),
	form15cbMediaId: Id.nullable(),
	notNeeded: z.boolean(),
});
export type RemittanceRecord = z.infer<typeof RemittanceRecord>;

export const PaymentVoucher = z.object({
	id: Id,
	/** PV/26-27/000007, or SP/26-27/000007 for a supplier payment. */
	number: z.string().min(1),
	/**
	 * The paper it was issued on (numbering review, 23 Dec 2026, N4): `paymentVoucher`, the GST payment voucher for a
	 * payment under reverse charge (s.31(3)(g), rule 52), or `supplierPayment`, the ordinary paper for every other
	 * payment to a supplier. Copied value: kept as issued on purpose. Absent on one issued before the split, when every
	 * payment took the Payment voucher paper and its PV number, which it keeps.
	 */
	paper: z.enum(['paymentVoucher', 'supplierPayment']).optional(),
	/**
	 * The GST registration whose series counted `number`; null: the company's (a supplier payment, or a company with
	 * no registration). Copied value: kept as issued on purpose. One number per registration is a unique key.
	 */
	gstRegistrationId: Id.nullable().optional(),
	date: IsoDate,
	supplierId: Id,
	payeeName: z.string(),
	payeeAddress: z.string(),
	against: PaymentVoucherAgainst,
	amountINR: PriceINR,
	mode: PaymentMode,
	reference: z.string().nullable(),
	paidFromLedgerId: Id.nullable(),
	/**
	 * What that bank or cash ledger was called, printed as "Bank transfer, from …"; null when the payment names none.
	 * Copied value, kept as issued on purpose: written with the voucher in its own step, so a ledger renamed later changes
	 * no reprint. Absent on one made before it was kept, which prints the ledger's name of today.
	 */
	paidFromName: z.string().nullable().optional(),
	/** Reverse charge only: the tax we pay on this supply ourselves. */
	reverseChargeTaxINR: PriceINR.nullable(),
	/** Purchase entries: the supplier payment the purchases page recorded. */
	supplierPaymentId: Id.nullable(),
	/** Brief 26 B2: TDS deducted with this payment (the bill settled by the amount and this). */
	tdsINR: PriceINR.default(0),
	/** H2: a bill from abroad paid in its currency: how much, and the rate the bank or card charged (₹ per unit). */
	foreign: z
		.object({ currency: z.string(), amount: z.number().positive(), rateINR: z.number().positive() })
		.nullable()
		.optional(),
	/** H2: the bill's value of what was paid less the rupees paid: a gain above nothing, a loss below. */
	exchangeINR: z.number().optional(),
	remittance: RemittanceRecord.nullable().optional(),
	/** A-70: cash above the day's limit for one person: the exception picked, or paid anyway. */
	cashOverLimit: CashOverLimit.nullable().optional(),
	journalVoucherId: Id.nullable(),
	locationId: Id.nullable(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	/** Cancelled while its month was open: the bill is owed again and its posting reversed. */
	status: z.enum(['paid', 'cancelled']).default('paid'),
	cancelledAt: IsoDateTime.nullable().default(null),
	cancelledBy: Id.nullable().default(null),
	cancelReason: z.string().nullable().default(null),
	reversalVoucherId: Id.nullable().default(null),
});
export type PaymentVoucher = z.infer<typeof PaymentVoucher>;

export const PaymentVoucherCancel = z.object({ reason: z.string().trim().min(3).max(300) });
export type PaymentVoucherCancel = z.infer<typeof PaymentVoucherCancel>;

const ListPaging = {
	from: IsoDate,
	to: IsoDate,
	search: z.string().trim().max(80).default(''),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
};

/** A7's chips: drafts, those still inside the 30 days, issued and not fully paid, paid. */
export const SelfInvoiceListFilter = z.enum(['all', 'drafts', 'due_soon', 'unpaid', 'paid']);
export type SelfInvoiceListFilter = z.infer<typeof SelfInvoiceListFilter>;

/** Accounts › Self-invoices (A7): by the day received, with a search over number, supplier and what. */
export const SelfInvoiceListQuery = z.object({ ...ListPaging, filter: SelfInvoiceListFilter.default('all') });
export type SelfInvoiceListQuery = z.infer<typeof SelfInvoiceListQuery>;

export const SelfInvoiceList = z.object({
	items: z.array(SelfInvoice),
	total: z.number().int().nonnegative(),
	counts: z.record(SelfInvoiceListFilter, z.number().int().nonnegative()),
});
export type SelfInvoiceList = z.infer<typeof SelfInvoiceList>;

/** A6's chips: reverse charge (against a self-invoice), supplier bills (against a purchase entry), cancelled. */
export const PaymentVoucherListFilter = z.enum(['all', 'reverse_charge', 'supplier_bills', 'cancelled']);
export type PaymentVoucherListFilter = z.infer<typeof PaymentVoucherListFilter>;

/** Accounts › Payment vouchers (A6): by date, with a search over number, payee, what it paid and reference. */
export const PaymentVoucherListQuery = z.object({ ...ListPaging, filter: PaymentVoucherListFilter.default('all') });
export type PaymentVoucherListQuery = z.infer<typeof PaymentVoucherListQuery>;

export const PaymentVoucherList = z.object({
	items: z.array(PaymentVoucher),
	total: z.number().int().nonnegative(),
	counts: z.record(PaymentVoucherListFilter, z.number().int().nonnegative()),
});
export type PaymentVoucherList = z.infer<typeof PaymentVoucherList>;

/**
 * Brief 26 revision 10, H6: the files kept with an expense bill or a self-invoice, from the media library or this
 * computer (up to 20), replaced whole over the version the screen read.
 */
export const DocumentAttachmentsWrite = z.object({
	attachments: z.array(VoucherAttachment).max(20),
	version: z.number().int().nonnegative(),
});
export type DocumentAttachmentsWrite = z.infer<typeof DocumentAttachmentsWrite>;

/** H6: an attachment with a link to open it (null while its file isn't stored). */
export const AttachmentLink = VoucherAttachment.extend({ url: z.string().nullable() });
export type AttachmentLink = z.infer<typeof AttachmentLink>;

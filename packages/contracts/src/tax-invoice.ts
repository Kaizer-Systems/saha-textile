import { z } from 'zod';

import { Id, IsoDateTime, PriceINR } from './common';
import { GstLut } from './company';
import { PaymentGateway } from './order';
import { PaymentMethod } from './order-payment';
import { PaperReturnMonths } from './paper-returns';
import { PaymentMethodName } from './payment-methods';
import { IsoDate } from './purchasing';

/**
 * Tax invoices issued when goods leave (accounts brief D1, D3; owner-approved 2026-11-23). One invoice per dispatch,
 * numbered per GSTIN (TI/26-27/000001), with HSN and GST on every line, stored as its own document and printed as the
 * three Rule 48 copies. Until the CA confirms the rates (round 2, B2.4–B2.6, B2.9) invoices use today's rates and say so.
 */

export const TaxInvoiceLine = z.object({
	lineId: z.string(),
	sku: z.string(),
	title: z.string(),
	hsn: z.string(),
	quantity: z.number().positive(),
	unit: z.enum(['PCS', 'MTR']).default('PCS'),
	/** The price charged per unit, tax included (shop prices include GST). */
	unitPriceINR: z.number().nonnegative(),
	ratePercent: z.number().nonnegative(),
	taxableINR: z.number().nonnegative(),
	cgstINR: z.number().nonnegative().default(0),
	sgstINR: z.number().nonnegative().default(0),
	igstINR: z.number().nonnegative().default(0),
	totalINR: z.number().nonnegative(),
});
export type TaxInvoiceLine = z.infer<typeof TaxInvoiceLine>;

export const TaxInvoiceParty = z.object({
	name: z.string(),
	gstin: z.string().nullable().default(null),
	/** A buyer abroad's own tax ID (OD7); printed on the invoice, no GST input credit. Absent on older invoices. */
	taxId: z.string().nullable().optional(),
	address: z.string().default(''),
	stateCode: z.string().regex(/^\d{2}$/),
});
export type TaxInvoiceParty = z.infer<typeof TaxInvoiceParty>;

/**
 * One address of an invoice, whole, as its order held it when the invoice was made: who is named there, the street, the
 * place, the PIN and the State all come from the same address. The e-invoice and the printed invoice read it.
 */
export const InvoiceAddress = z.object({
	name: z.string(),
	line1: z.string(),
	line2: z.string().nullable().default(null),
	city: z.string(),
	postalCode: z.string(),
	/** The GST code of the address's own State; null when the address names no State the list holds. */
	stateCode: z
		.string()
		.regex(/^\d{2}$/)
		.nullable(),
});
export type InvoiceAddress = z.infer<typeof InvoiceAddress>;

export const TaxInvoiceStatus = z.enum(['issued', 'cancelled']);
export type TaxInvoiceStatus = z.infer<typeof TaxInvoiceStatus>;

/** How an export invoice goes out (decision 7): under the LUT without IGST, or paying IGST and claiming it back. */
export const InvoiceExportBasis = z.enum(['lut', 'igst']);
export type InvoiceExportBasis = z.infer<typeof InvoiceExportBasis>;

/**
 * An export invoice's details (locations and money brief §6): made only while Settings › Shipping › Orders abroad is
 * set to export, for goods going abroad. Under the GSTIN's LUT in force on the invoice day it carries no IGST; without
 * one it pays IGST. The currency and the rate are the order's; the rupee value is what goes to the returns.
 */
export const InvoiceExport = z.object({
	basis: InvoiceExportBasis,
	/** The LUT it went out under, as it was that day; null when it paid IGST. */
	lut: GstLut.nullable(),
	currency: z.string().length(3),
	/** Rupees per 1 unit of `currency`; null for an invoice in rupees. */
	rateINR: z.number().positive().nullable(),
});
export type InvoiceExport = z.infer<typeof InvoiceExport>;

/** What a message about a tax invoice was: the invoice itself (`first`, `again`), a reminder by its day, or one asked for by hand. */
export const InvoiceReminderStage = z.enum(['first', 'again', 'weekly', 'before', 'due', 'overdue', 'asked']);
export type InvoiceReminderStage = z.infer<typeof InvoiceReminderStage>;

/**
 * A message about a tax invoice that went to its buyer by email: the invoice itself ("Send tax invoice": `first` the
 * first time, `again:<day>` on a later day) and, for an invoice on credit, its payment reminders (`weekly:1`,
 * `weekly:2`…, `before:7`, `before:3`, `due`, `overdue:1`, `overdue:2`…, or `asked:<day>` for "Send a reminder now").
 * `key` names the one message; it is claimed on the invoice by one guarded write before the email is sent, so two API
 * copies, a second run or a double press send it once. One invoice gets at most one message a day: the same write
 * refuses a second message with the same `sentOn`.
 */
export const InvoiceReminder = z.object({
	key: z.string().min(1).max(64),
	stage: InvoiceReminderStage,
	/** The day the reminder was due to go (India); for one sent by hand, the day it was sent. */
	on: IsoDate,
	at: IsoDateTime,
	/** Who pressed "Send tax invoice" or "Send a reminder now"; null for the timed job. */
	by: Id.nullable().default(null),
	/** The India day it went: what keeps an invoice to one message a day. Absent on reminders sent before 24 Dec 2026. */
	sentOn: IsoDate.optional(),
	/**
	 * The address it went to, as the card says it ("sent on … to …"). Copied value: kept as sent on purpose (the
	 * address of that day; a later change to the buyer's email never rewrites what was sent).
	 */
	to: z.string().optional(),
});
export type InvoiceReminder = z.infer<typeof InvoiceReminder>;

/**
 * One payment as a paper's Payment line names it: the facts, never the sentence, so a paper in another language can say
 * them in its own words. Copied values, kept as issued on purpose: what becomes of the payment afterwards (given back,
 * bounced, entered wrongly) never changes a paper already made.
 */
export const PaperPayment = z.object({
	/** The payment it was read from. Absent on a counter bill, whose payments are saved after it in the same step. */
	paymentId: Id.optional(),
	method: PaymentMethod,
	/** The gateway it came through: PayPal is named, the rupee gateway reads "Online". */
	gateway: PaymentGateway.optional(),
	/** The method's printed name of that day (Settings › Payment methods), where the payment has one. */
	name: PaymentMethodName.optional(),
	/** The rupees it counted for on the order, less what had been given back before the paper was made. */
	amountINR: PriceINR,
	/** The money as it moved, for a payment in another currency of which nothing had been given back. */
	paidIn: z.object({ currency: z.string().length(3), amount: z.number().nonnegative() }).optional(),
	/** The reference the order page shows. Absent for a wallet, a gift card and held money, which have none to quote. */
	reference: z.string().max(120).optional(),
});
export type PaperPayment = z.infer<typeof PaperPayment>;

/** How an order had been paid when its tax invoice was made, for the invoice's Payment line. */
export const InvoicePaid = z.object({
	payments: z.array(PaperPayment),
	/** What the order still owed; 0 when it was paid in full or had nothing to pay. */
	dueINR: PriceINR,
	/** What it owed is collected when the parcel is handed over. */
	cashOnDelivery: z.literal(true).optional(),
});
export type InvoicePaid = z.infer<typeof InvoicePaid>;

export const TaxInvoice = z.object({
	id: Id,
	number: z.string().min(1),
	/** The day it was issued (India): its GST month, unless it was entered late (`reportedIn`, `taxIn`). */
	date: IsoDate,
	...PaperReturnMonths.shape,
	gstRegistrationId: Id,
	gstin: z.string(),
	locationId: Id,
	orderId: Id,
	orderNumber: z.string(),
	/**
	 * The day its order was made (India), printed as "Order date". Copied value, kept as issued on purpose: written with
	 * the invoice in its own transaction, and a later change to the order never reaches it. Absent on an invoice made
	 * before it was kept, which prints without it as it was issued, and on a stock transfer's invoice, which has no order.
	 */
	orderDate: IsoDate.optional(),
	shipmentId: Id.nullable().default(null),
	seller: TaxInvoiceParty,
	buyer: TaxInvoiceParty,
	/**
	 * The address the invoice is made out to, and the parcel's address when it goes to another one in India. Copied values,
	 * kept as issued on purpose: written with the invoice in its own transaction, and a later change to the order's
	 * addresses never reaches an invoice already made. `billedTo` is absent on an invoice made before both were kept and on
	 * one without an order address; `shippedTo` also when the parcel goes to the billed address or abroad.
	 */
	billedTo: InvoiceAddress.optional(),
	shippedTo: InvoiceAddress.optional(),
	/** Place of supply: the State the goods go to; another State than the seller's means IGST. */
	placeOfSupply: z.string().regex(/^\d{2}$/),
	interState: z.boolean(),
	lines: z.array(TaxInvoiceLine).min(1),
	shippingINR: z.number().nonnegative().default(0),
	/** Q1 (30 Nov): the part of `shippingINR` that is a split's extra delivery charge, billed with this parcel. */
	extraDeliveryINR: z.number().nonnegative().default(0),
	taxableINR: z.number().nonnegative(),
	cgstINR: z.number().nonnegative(),
	sgstINR: z.number().nonnegative(),
	igstINR: z.number().nonnegative(),
	roundOffINR: z.number(),
	totalINR: z.number().nonnegative(),
	/** Today's rates, not yet confirmed by the CA: the print says so. */
	ratesPendingCa: z.boolean().default(true),
	/**
	 * G2: issued by a GSTIN under composition: a bill of supply, with no tax shown or charged (the business pays its
	 * composition tax on turnover itself, with CMP-08).
	 */
	billOfSupply: z.boolean().default(false),
	/** Decision 7: an export invoice's details; absent on every other invoice. */
	export: InvoiceExport.nullable().optional(),
	status: TaxInvoiceStatus.default('issued'),
	cancellation: z.object({ at: IsoDateTime, by: Id.nullable(), reason: z.string() }).nullable().default(null),
	/** The voucher that posted it to the books. */
	voucherId: Id.nullable().default(null),
	/**
	 * A buyer on credit (Order to Invoice brief, picture 18; "Credit days count from the invoice date"): the days the
	 * business was allowed on the day the invoice was made, and the day the money is due, which is the invoice's date
	 * plus those days. Copied values, kept as issued on purpose: a later change to the business's credit days never
	 * moves the due day of an invoice already made. Absent on every invoice that is not for an order on account.
	 */
	credit: z
		.object({
			days: z.number().int().nonnegative(),
			dueOn: IsoDate,
			/**
			 * The day the reminder round found nothing left due on the invoice; from then the round reads it no more.
			 * Copied value: it follows the order's money by a queued refresh (the round itself); nothing reads it to
			 * decide money, and the order page works the dues out live.
			 */
			settledOn: IsoDate.optional(),
		})
		.nullable()
		.optional(),
	/**
	 * The Payment line's facts. Copied values, kept as issued on purpose: written with the invoice in its own transaction.
	 * Absent on an invoice made before they were kept, which prints without the line as it was issued, and on a stock
	 * transfer's invoice, which nobody pays.
	 */
	paid: InvoicePaid.optional(),
	/** The messages about it that went to its buyer (the invoice itself, then its reminders), oldest first; absent until one is sent. */
	reminders: z.array(InvoiceReminder).optional(),
	createdBy: Id.nullable().default(null),
	createdAt: IsoDateTime,
});
export type TaxInvoice = z.infer<typeof TaxInvoice>;

/**
 * Order to Invoice brief, picture 17: an invoice as the order page's Tax invoice card reads it, with the name of the
 * place it went from ("Issued 22 Dec 2026 · Barasat warehouse · 2 pieces · ₹4,600"). Not a copy: the name is read
 * from the place with each request and never stored, so a renamed place shows its new name.
 */
export const OrderTaxInvoice = TaxInvoice.extend({ locationName: z.string() });
export type OrderTaxInvoice = z.infer<typeof OrderTaxInvoice>;

/** Rule 48: the three copies of a tax invoice, in the order the rule gives them. */
export const InvoiceCopy = z.enum(['original', 'duplicate', 'triplicate']);
export type InvoiceCopy = z.infer<typeof InvoiceCopy>;
export const INVOICE_COPY_LABELS: Readonly<Record<InvoiceCopy, string>> = {
	original: 'Original for recipient',
	duplicate: 'Duplicate for transporter',
	triplicate: 'Triplicate for supplier',
};

export const TaxInvoiceCancel = z.object({ reason: z.string().trim().min(5).max(300) });
export type TaxInvoiceCancel = z.infer<typeof TaxInvoiceCancel>;

/**
 * Q5's "Checks it passed": what was true when the invoice was issued, each with the facts it shows. `cancel` is
 * never open here: an issued invoice is corrected by a credit note (D2; CA question B6.4 decides the rest).
 */
export const InvoiceCheckKey = z.enum([
	'period_open',
	'number_in_series',
	'place_of_supply',
	'stock_at_cost',
	'rates',
	'cancel',
]);
export type InvoiceCheckKey = z.infer<typeof InvoiceCheckKey>;
export const InvoiceCheck = z.object({
	key: InvoiceCheckKey,
	ok: z.boolean(),
	params: z.record(z.string(), z.string()).default({}),
});
export type InvoiceCheck = z.infer<typeof InvoiceCheck>;

/** Q5, the Accounting tab: the invoice's posted lines with their names, and its checks. */
export const TaxInvoiceAccounting = z.object({
	voucherId: Id.nullable(),
	voucherNumber: z.string().nullable(),
	lines: z.array(
		z.object({
			ledgerId: Id,
			ledgerName: z.string(),
			locationName: z.string(),
			debitPaise: z.number().int().nonnegative(),
			creditPaise: z.number().int().nonnegative(),
		}),
	),
	totalPaise: z.number().int().nonnegative(),
	checks: z.array(InvoiceCheck),
});
export type TaxInvoiceAccounting = z.infer<typeof TaxInvoiceAccounting>;

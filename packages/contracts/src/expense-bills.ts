import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';
import { RemittanceRecord, SelfInvoicePayWrite } from './self-invoices';

/**
 * Bills for services and expenses with their GST credit (brief 25 EB1, EB2; approved 2026-11-25): shop rent from a
 * registered landlord, software, the CA's fees, courier charges. Each line names its expense ledger, the SAC, the
 * taxable value and GST rate, and whether its credit can be claimed or is blocked (s.17(5)); posted, the expense (with
 * any blocked tax in its cost) and the claimable input tax are debited at the billed location and the supplier credited.
 */
export const ExpenseCredit = z.enum(['claim', 'blocked']);
export type ExpenseCredit = z.infer<typeof ExpenseCredit>;

export const ExpenseBillLine = z.object({
	expenseLedgerId: Id,
	what: z.string().trim().min(1).max(200),
	sac: z
		.string()
		.trim()
		.regex(/^(\d{4}|\d{6}|\d{8})?$/, { message: 'sac_shape' })
		.default(''),
	taxableINR: z.number().nonnegative().max(1e10),
	/** Up to 40%, the rate the GST Council's September 2025 change added; 12% and 28% stay for earlier bills. */
	gstRatePct: z.number().min(0).max(40),
	credit: ExpenseCredit.default('claim'),
	/** Blocked lines: the clause of s.17(5) (e.g. `b` for food and staff welfare). */
	blockedClause: z.string().trim().max(10).default(''),
	/**
	 * Brief 26 revision 10, H2: on a bill in another currency, the line's amount in that currency; its taxable value in
	 * rupees is then worked out on the server at the bill's rate.
	 */
	foreignAmount: z.number().nonnegative().max(1e10).nullable().optional(),
});
export type ExpenseBillLine = z.infer<typeof ExpenseBillLine>;

export const ExpenseBillStatus = z.enum(['draft', 'posted', 'cancelled']);
export type ExpenseBillStatus = z.infer<typeof ExpenseBillStatus>;

export const ExpenseBillWrite = z.object({
	supplierId: Id,
	billNumber: z.string().trim().min(1).max(40),
	billDate: IsoDate,
	/** Billed to: the location and through it the GSTIN whose credit this is. */
	locationId: Id,
	lines: z.array(ExpenseBillLine).min(1).max(50),
	note: z.string().trim().max(500).default(''),
	/** H2: the currency the bill is in (ISO 4217); absent, rupees. A supplier abroad bills in its own. */
	currency: z
		.string()
		.regex(/^[A-Z]{3}$/, { message: 'currency_shape' })
		.optional(),
	/** H2: rupees per unit of that currency, the bill date's rate filled in and changeable; needed for any but rupees. */
	rateINR: z.number().positive().max(1_000_000).nullable().optional(),
});
export type ExpenseBillWrite = z.infer<typeof ExpenseBillWrite>;

export const ExpenseBill = ExpenseBillWrite.extend({
	id: Id,
	/** The supplier's name as it was when the bill was saved, for lists and statements. */
	supplierName: z.string().default(''),
	/** The supplier's GSTIN when the bill was saved, for GSTR-2B and rule 37. */
	supplierGstin: z.string().nullable().default(null),
	/** The bill date plus the supplier's payment terms, worked out on save; null on bills saved before it. */
	dueOn: IsoDate.nullable().default(null),
	/** EB/26-27/000001, given when it is posted. */
	number: z.string().nullable().default(null),
	status: ExpenseBillStatus,
	/** Worked out on save: in-State bills split CGST and SGST, other States IGST. */
	interState: z.boolean(),
	/**
	 * H2: a supplier outside India: an import of services, so the GST is ours to pay under reverse charge (always IGST).
	 * The supplier is owed the taxable value only; posting makes the self-invoice.
	 */
	reverseCharge: z.boolean().optional(),
	/** H2: the self-invoice posting it made (SI/26-27/000003). */
	selfInvoiceId: Id.nullable().optional(),
	selfInvoiceNumber: z.string().nullable().optional(),
	/** H2: the bill's total in its own currency, as billed. */
	foreignTotal: z.number().nonnegative().nullable().optional(),
	taxableINR: z.number(),
	cgstINR: z.number(),
	sgstINR: z.number(),
	igstINR: z.number(),
	blockedTaxINR: z.number(),
	totalINR: z.number(),
	voucherId: Id.nullable().default(null),
	postedAt: IsoDateTime.nullable().default(null),
	postedBy: Id.nullable().default(null),
	/** Paid so far through payment vouchers (as purchase bills and self-invoices are paid). */
	paidINR: z.number().nonnegative().default(0),
	paymentVouchers: z.array(z.object({ id: Id, number: z.string() })).default([]),
	cancelledAt: IsoDateTime.nullable().default(null),
	cancelReason: z.string().nullable().default(null),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type ExpenseBill = z.infer<typeof ExpenseBill>;

/** What the expense bill form offers: where a bill can be billed to (with its GSTIN), and the expense ledgers. */
export const ExpenseBillForm = z.object({
	locations: z.array(
		z.object({
			id: Id,
			name: z.string(),
			stateCode: z.string(),
			gstin: z.string().nullable(),
			/** A composition GSTIN takes no input credit, so every line's tax joins its cost. */
			composition: z.boolean(),
		}),
	),
	ledgers: z.array(z.object({ id: Id, name: z.string() })),
	/** H2: Settings › Currencies with their rate today, to fill in a foreign bill's rate (null: type it). */
	currencies: z.array(z.object({ code: z.string(), inrPerUnit: z.number().positive().nullable() })).optional(),
});
export type ExpenseBillForm = z.infer<typeof ExpenseBillForm>;

/** Pay a posted expense bill: the same fields as paying a self-invoice; a payment voucher is issued with it. */
export const ExpenseBillPayWrite = SelfInvoicePayWrite.extend({
	/**
	 * Brief 26 revision 10, H2: on a bill in another currency, how much of it this pays in that currency; `amountINR` is
	 * then the rupees the bank or card charged, and the difference from the bill's own rate is exchange gain or loss.
	 */
	foreignAmount: z.number().positive().max(1e10).nullable().optional(),
	/** H2: Form 15CA / 15CB for a transfer abroad, or that neither was needed. */
	remittance: RemittanceRecord.nullable().optional(),
});
export type ExpenseBillPayWrite = z.infer<typeof ExpenseBillPayWrite>;

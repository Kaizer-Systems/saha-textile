import { z } from 'zod';

import { BOOKS_INR_MAX, EnteredINR, FormKey, hasAtMostTwoDecimals, Id, IsoDateTime } from './common';
import { DocumentUndo, DocumentUndone, VoucherAttachment } from './ledger';
import { BusinessSetOffShare, IsoDate, SavedDate } from './purchasing';
import { RcmChoice, RemittanceRecord, SelfInvoicePayWrite } from './self-invoices';

/**
 * Bills for services and expenses with their GST credit (brief 25 EB1, EB2; approved 2026-11-25): shop rent from a
 * registered landlord, software, the CA's fees, courier charges. Each line names its expense ledger, the SAC, the
 * taxable value and GST rate, and whether its credit can be claimed or is blocked (s.17(5)); posted, the expense (with
 * any blocked tax in its cost) and the claimable input tax are debited at the billed location and the supplier credited.
 */
export const ExpenseCredit = z.enum(['claim', 'blocked']);
export type ExpenseCredit = z.infer<typeof ExpenseCredit>;

export const ExpenseBillLine = z
	.object({
		/** The expense ledger; left empty on a line of equipment (H5), which is booked to its kind's ledger. */
		expenseLedgerId: z.string().trim().max(120),
		what: z.string().trim().min(1).max(200),
		sac: z
			.string()
			.trim()
			.regex(/^(\d{4}|\d{6}|\d{8})?$/, { message: 'sac_shape' })
			.default(''),
		taxableINR: EnteredINR.max(BOOKS_INR_MAX),
		/** Up to 40%, the rate the GST Council's September 2025 change added; 12% and 28% stay for earlier bills. */
		gstRatePct: z.number().min(0).max(40),
		credit: ExpenseCredit.default('claim'),
		/** Blocked lines: the clause of s.17(5) (e.g. `b` for food and staff welfare). */
		blockedClause: z.string().trim().max(10).default(''),
		/**
		 * Brief 26 revision 10, H2: on a bill in another currency, the line's amount in that currency; its taxable value in
		 * rupees is then worked out on the server at the bill's rate.
		 */
		foreignAmount: z
			.number()
			.nonnegative()
			.max(BOOKS_INR_MAX)
			.refine(hasAtMostTwoDecimals, { message: 'two_decimals' })
			.nullable()
			.optional(),
		/**
		 * Brief 26 revision 10, H5: equipment on the bill: the line is a fixed asset of this kind (Accounts › Fixed assets'
		 * categories), put to use on a day at a location (null: the billed location). Its ledger is the kind's, under Fixed
		 * assets; posting adds it to the register at its cost (the taxable value, and the tax when its credit is blocked).
		 */
		asset: z
			.object({
				categoryKey: z.string().trim().min(2).max(40),
				putToUseOn: IsoDate,
				locationId: Id.nullable().default(null),
			})
			.nullable()
			.optional(),
		/**
		 * Audit A-03, NB-09: on a bill from a supplier in India, what the person said of a line with no GST charged on it
		 * that the reverse-charge list may cover: the rule it falls under (`ruleKey`; we then pay the GST, and posting
		 * makes the self-invoice), or that it falls under none, and why. Absent: not asked, or not answered yet.
		 */
		reverseCharge: z
			.object({ ruleKey: z.string().min(1).max(80).nullable(), reason: z.string().trim().max(200).default('') })
			.refine((answer) => !!answer.ruleKey || answer.reason.length >= 3, {
				message: 'reverse_charge_reason_needed',
				path: ['reason'],
			})
			.nullable()
			.optional(),
	})
	.superRefine((line, ctx) => {
		// Found in the browser check: the form clears the ledger when a line becomes equipment.
		if (!line.asset && !line.expenseLedgerId)
			ctx.addIssue({ code: 'custom', message: 'expense_ledger_needed', path: ['expenseLedgerId'] });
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
	/** H4: their debit note, an extra charge on an earlier bill: a further bill linked to that one. */
	againstBillId: Id.nullable().optional(),
});
export type ExpenseBillWrite = z.infer<typeof ExpenseBillWrite>;

/** Purchases › Expense bills: the list's filters, by supplier, status and bill dates. */
export const ExpenseBillListQuery = z.object({
	supplierId: z.string().optional(),
	status: ExpenseBillStatus.optional(),
	from: IsoDate.optional(),
	to: IsoDate.optional(),
});
export type ExpenseBillListQuery = z.infer<typeof ExpenseBillListQuery>;

/** A draft bill's edit: the bill as written, with the version it was read at. */
export const ExpenseBillEditRequest = ExpenseBillWrite.extend({ version: z.number().int().nonnegative() });
export type ExpenseBillEditRequest = z.infer<typeof ExpenseBillEditRequest>;

/** Cancelling a posted bill, which reverses its voucher, and why. */
export const ExpenseBillCancelRequest = z.object({ reason: z.string().trim().min(3).max(300) });
export type ExpenseBillCancelRequest = z.infer<typeof ExpenseBillCancelRequest>;

/** H4: a supplier's credit note on a posted bill, as recorded: how much of which lines, its tax and its voucher. */
export const ExpenseBillCreditNote = z.object({
	id: Id,
	/** Their credit note's number. */
	number: z.string(),
	date: IsoDate,
	lines: z.array(z.object({ line: z.number().int().nonnegative(), taxableINR: z.number().positive() })),
	taxableINR: z.number(),
	cgstINR: z.number(),
	sgstINR: z.number(),
	igstINR: z.number(),
	blockedTaxINR: z.number(),
	totalINR: z.number(),
	journalVoucherId: Id,
});
export type ExpenseBillCreditNote = z.infer<typeof ExpenseBillCreditNote>;

export const ExpenseBill = ExpenseBillWrite.extend({
	id: Id,
	billDate: SavedDate,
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
	/**
	 * Audit A-03: the reverse-charge rule a bill from a supplier in India falls under, as it stood when the bill was
	 * saved (its lines say which of them). Its GST is ours to pay: the bill books what the supplier is owed, and the
	 * self-invoice posting it makes books the tax, on the day it is made. Absent on every other bill.
	 */
	reverseChargeRule: RcmChoice.nullable().optional(),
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
	/** H6: the files kept with it (their bill, a card statement), shown on its page and never printed. */
	attachments: z.array(VoucherAttachment).max(20).optional(),
	/** H5: the fixed assets its asset lines added to the register (FA tags), linked to this bill. */
	assets: z.array(z.object({ id: Id, tag: z.string(), line: z.number().int().nonnegative() })).optional(),
	/** H4: the supplier's credit notes on it, and their total (what is owed is the total less paid and credited). */
	creditNotes: z.array(ExpenseBillCreditNote).optional(),
	creditedINR: z.number().nonnegative().optional(),
	/**
	 * NB-01: credit notes recorded wrongly and undone. An undone note leaves `creditNotes` (so nothing that reads the
	 * bill's notes counts it) and is kept here with its mark; its entry was turned round.
	 */
	creditNotesUndone: z.array(ExpenseBillCreditNote.extend({ undone: DocumentUndone })).optional(),
	/** Revision 10, H3: what was set against the supplier's advance (counted in `paidINR`). */
	setOffs: z.array(z.object({ date: IsoDate, amountINR: z.number().positive(), journalVoucherId: Id })).optional(),
	/** Set-offs against what the same business owes us (counted in `paidINR`); an advance's are in `setOffs`. */
	businessSetOffs: z.array(BusinessSetOffShare).optional(),
	cancelledAt: IsoDateTime.nullable().default(null),
	cancelReason: z.string().nullable().default(null),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type ExpenseBill = z.infer<typeof ExpenseBill>;

/**
 * A-21: where a bill booked late sits in the books, worked out when the bill is read and never stored: the day its
 * entry is dated when that is not the bill's own date, and the day its input tax was claimed when the tax waited on
 * "GST input awaiting claim". Null on a bill booked on its own date with its tax.
 */
export const ExpenseBillBooked = z.object({ on: IsoDate, inputTaxClaimedOn: IsoDate.nullable() });
export type ExpenseBillBooked = z.infer<typeof ExpenseBillBooked>;

/** One bill as its page reads it: the bill, where a late one was booked, and whether paying it sends money abroad. */
export const ExpenseBillRead = ExpenseBill.extend({
	booked: ExpenseBillBooked.nullable().default(null),
	/**
	 * F-12: the supplier is outside India as its record stands today, whatever currency it bills in: the payment then
	 * says how the remittance rules were met, and carries no TDS. Read from the supplier each time, never kept on the bill.
	 */
	supplierAbroad: z.boolean().default(false),
});
export type ExpenseBillRead = z.infer<typeof ExpenseBillRead>;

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
	/** H3: the Prepaid expenses ledger a recharge billed at once goes to (offered on every bill's lines). */
	prepaidLedgerId: Id.nullable().optional(),
});
export type ExpenseBillForm = z.infer<typeof ExpenseBillForm>;

/** Audit A-03: the reverse-charge list as it stands for a bill of a date at a location (none where we pay no GST). */
export const ReverseChargeRulesQuery = z.object({ on: IsoDate, locationId: Id });
export type ReverseChargeRulesQuery = z.infer<typeof ReverseChargeRulesQuery>;
export const ReverseChargeRules = z.object({
	rules: z.array(
		z.object({
			key: z.string(),
			name: z.string(),
			/** SAC. */
			code: z.string(),
			ratePercent: z.number(),
			/** The expense ledgers such a service is booked to: a line with no SAC is asked about by its ledger. */
			ledgerIds: z.array(Id),
			/** Also for a supplier registered for GST; false: only for one with no GSTIN. */
			anySupplier: z.boolean().default(false),
		}),
	),
});
export type ReverseChargeRules = z.infer<typeof ReverseChargeRules>;

/** Pay a posted expense bill: the same fields as paying a self-invoice; a payment voucher is issued with it. */
export const ExpenseBillPayWrite = SelfInvoicePayWrite.extend({
	/**
	 * Brief 26 revision 10, H2: on a bill in another currency, how much of it this pays in that currency; `amountINR` is
	 * then the rupees the bank or card charged, and the difference from the bill's own rate is exchange gain or loss.
	 */
	foreignAmount: z
		.number()
		.positive()
		.max(BOOKS_INR_MAX)
		.refine(hasAtMostTwoDecimals, { message: 'two_decimals' })
		.nullable()
		.optional(),
	/** H2: Form 15CA / 15CB for a transfer abroad, or that neither was needed. */
	remittance: RemittanceRecord.nullable().optional(),
});
export type ExpenseBillPayWrite = z.infer<typeof ExpenseBillPayWrite>;

/** H3: set a posted bill against the supplier's advance held (a journal: the supplier debited, the advance credited). */
export const ExpenseBillSetOffWrite = z.object({
	amountINR: EnteredINR.positive().max(BOOKS_INR_MAX),
	date: IsoDate,
	version: z.number().int().nonnegative(),
});
export type ExpenseBillSetOffWrite = z.infer<typeof ExpenseBillSetOffWrite>;

/** R5-10: undo one set-off of a bill against the advance: the bill owes it again and the advance holds it again. */
export const ExpenseBillSetOffUndo = DocumentUndo.extend({ version: z.number().int().nonnegative() });
export type ExpenseBillSetOffUndo = z.infer<typeof ExpenseBillSetOffUndo>;

/** H3: money paid to a supplier before their bill (a recharge held as an advance): a payment voucher to the advance. */
export const SupplierAdvanceWrite = SelfInvoicePayWrite.omit({ version: true, tds: true }).extend({
	/** Made when the form opens and sent with every press: the advance is paid once. */
	requestKey: FormKey,
});
export type SupplierAdvanceWrite = z.infer<typeof SupplierAdvanceWrite>;

/** H3: "Used this month": what of a prepaid recharge was used, moved to the supplier's expense ledger. */
export const PrepaidUseWrite = z.object({
	amountINR: EnteredINR.positive().max(BOOKS_INR_MAX),
	date: IsoDate,
	note: z.string().trim().max(200).default(''),
	/** Made when the form opens and sent with every press: the use is booked once. */
	requestKey: FormKey,
});
export type PrepaidUseWrite = z.infer<typeof PrepaidUseWrite>;

/** H3: a supplier's money paid before their bills: advances held and set off, and prepaid recharges and their use. */
export const SupplierPrepayments = z.object({
	advanceHeldINR: z.number(),
	advances: z.array(
		z.object({ voucherId: Id, number: z.string(), date: IsoDate, amountINR: z.number(), status: z.string() }),
	),
	setOffs: z.array(z.object({ billId: Id, billNumber: z.string(), date: IsoDate, amountINR: z.number() })),
	/** The first day an advance was paid: none is used before it. Null: none, or some of it stood when the books started. */
	advancesFrom: IsoDate.nullable().default(null),
	/** Of what was paid ahead, the part that stood when the books started. */
	openingINR: z.number().default(0),
	/** What was set against purchase entries and opening bills, each with its own undo. */
	uses: z
		.array(
			z.object({
				useId: Id,
				kind: z.enum(['purchaseEntry', 'openingBill']),
				id: Id,
				number: z.string(),
				date: IsoDate,
				amountINR: z.number(),
			}),
		)
		.default([]),
	prepaidLedgerId: Id.nullable(),
	/** Put into Prepaid expenses by this supplier's bills, less what was used. */
	prepaidINR: z.number(),
	/** The day of the first bill that put money there: none is used before it. */
	prepaidFrom: IsoDate.nullable().default(null),
	used: z.array(z.object({ id: Id, date: IsoDate, amountINR: z.number(), note: z.string(), journalVoucherId: Id })),
});
export type SupplierPrepayments = z.infer<typeof SupplierPrepayments>;

/** H4: record a supplier's credit note on a posted bill: their number and date, and how much of each line it takes off. */
export const ExpenseBillCreditNoteWrite = z.object({
	number: z.string().trim().min(1).max(40),
	date: IsoDate,
	lines: z
		.array(z.object({ line: z.number().int().nonnegative(), taxableINR: EnteredINR.positive().max(BOOKS_INR_MAX) }))
		.min(1)
		.max(50),
	version: z.number().int().nonnegative(),
});
export type ExpenseBillCreditNoteWrite = z.infer<typeof ExpenseBillCreditNoteWrite>;

/** NB-01: undo a supplier's credit note recorded on a bill, over the bill's version as read. */
export const ExpenseBillCreditNoteUndo = DocumentUndo.extend({ version: z.number().int().nonnegative() });
export type ExpenseBillCreditNoteUndo = z.infer<typeof ExpenseBillCreditNoteUndo>;

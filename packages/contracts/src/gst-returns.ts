import { z } from 'zod';

import { TaxRuleEntry } from './accounts-templates';
import { Id, IsoDateTime } from './common';
import { GstOpeningCredit } from './company';
import { DocumentUndo, DocumentUndone, YearMonth } from './ledger';
import { IsoDate } from './purchasing';

/**
 * GST returns from the books (accounts brief G3, G4, G6): a return is prepared from the books for a GSTIN and month,
 * checked by the accountant, approved by the CA (or owner), then filed on the portal and its ARN entered, which locks
 * the month's sales for that GSTIN.
 */

export const GstDraftType = z.enum(['GSTR-1', 'GSTR-3B', 'IFF', 'PMT-06', 'CMP-08', 'GSTR-4', 'GSTR-6']);
export type GstDraftType = z.infer<typeof GstDraftType>;

export const GstDraftStatus = z.enum(['prepared', 'checked', 'approved', 'filed']);
export type GstDraftStatus = z.infer<typeof GstDraftStatus>;

/** One table of a return: how many records, and its taxable value and tax in rupees. */
export const GstReturnSummaryRow = z.object({
	table: z.string(),
	records: z.number().int().nonnegative(),
	taxable: z.number(),
	tax: z.number(),
});
export type GstReturnSummaryRow = z.infer<typeof GstReturnSummaryRow>;

export const GstReturnProblem = z.object({ table: z.string(), problem: z.string(), document: z.string() });
export type GstReturnProblem = z.infer<typeof GstReturnProblem>;

/** Tax by head, in paise. */
export const GstTaxHeads = z.object({ igst: z.number().int(), cgst: z.number().int(), sgst: z.number().int() });
export type GstTaxHeads = z.infer<typeof GstTaxHeads>;

/** Brief 26 B11: tax split by head, with the total, in paise. */
const GstSplit = z.object({
	cgst: z.number().int(),
	sgst: z.number().int(),
	igst: z.number().int(),
	total: z.number().int(),
});

/** B11: one month of a GSTIN's GST from the books (Accounts › GST › Input and output tax by month). */
export const GstMonthRow = z.object({
	month: YearMonth,
	output: GstSplit,
	input: GstSplit,
	reversed: GstSplit,
	paidInCashPaise: z.number().int(),
	carried: GstSplit,
	/** The credit the month's GSTR-2B allows (its accepted lines); null until one is imported. */
	in2b: GstSplit.nullable(),
});
export type GstMonthRow = z.infer<typeof GstMonthRow>;

export const GstMonthQuery = z
	.object({ gstRegistrationId: Id, from: YearMonth, to: YearMonth })
	.refine((q) => q.from <= q.to, { message: 'months_backwards' });
export type GstMonthQuery = z.infer<typeof GstMonthQuery>;

/** Q7: each credit's use against output tax (s.49, rule 88A), what is paid in cash and what is carried forward. */
export const GstSetOff = z.object({
	liability: GstTaxHeads,
	credit: GstTaxHeads,
	igstUsed: GstTaxHeads,
	cgstUsed: z.object({ cgst: z.number().int(), igst: z.number().int() }),
	sgstUsed: z.object({ sgst: z.number().int(), igst: z.number().int() }),
	cash: GstTaxHeads,
	carried: GstTaxHeads,
	/** Audit 2 C-14: output tax below nil, by head, carried to lower the next month's (GSTR-3B; none before it). */
	negativeCarried: GstTaxHeads.nullish(),
	/** Reverse-charge tax, always paid in cash. */
	reverseChargeCash: GstTaxHeads,
	/** QRMP: what the quarter's PMT-06 payments put in the cash ledger, used before a new challan. */
	deposited: GstTaxHeads.nullish(),
	/** Audit V-04: table 5.1's interest (suggested on rule 37's reversals, as changed), paid in cash with the challan. */
	interest: GstTaxHeads.nullish(),
	/**
	 * Audit C-16: the part of `liability` that is credit taken back beyond the credit the return claims, by head. It is
	 * paid like tax and is no output tax, so its payment is booked against the input ledger it came from. Missing on a
	 * return prepared before it was kept: read as nil.
	 */
	takenBack: GstTaxHeads.nullish(),
});
export type GstSetOff = z.infer<typeof GstSetOff>;

/**
 * A change the accountant makes to a GSTR-3B table (G6 "Can change here"), kept with its reason; 5.1 is interest. Audit
 * C-16: credit taken back (4B) and credit claimed again (4D1: added in 4(A)(5), shown in 4(D)(1)) name the ground it
 * was taken back on (`reversal`, a code of the GST return rules), which decides its row of table 4(B).
 */
export const Gstr3bAdjustment = GstTaxHeads.extend({
	table: z.enum(['3.1d', '4A', '4B', '4D1', '5.1']),
	reason: z.string().trim().min(1).max(200),
	reversal: z.string().trim().max(20).nullish(),
}).refine((a) => a.table !== '4D1' || (a.igst >= 0 && a.cgst >= 0 && a.sgst >= 0), {
	// Credit claimed again is only ever added; a claim typed by mistake is taken off the return.
	message: 'reclaim_amount',
	path: ['table'],
});
export type Gstr3bAdjustment = z.infer<typeof Gstr3bAdjustment>;

/** Audit C-16: a ground credit can be taken back on in a return period, and its row of GSTR-3B table 4(B). */
export const GstReversalGround = z.object({ code: z.string(), name: z.string(), row: z.number().int().positive() });
export type GstReversalGround = z.infer<typeof GstReversalGround>;

export const GstReversalGroundsQuery = z.object({ month: YearMonth });
export type GstReversalGroundsQuery = z.infer<typeof GstReversalGroundsQuery>;
export const GstReversalGrounds = z.object({ grounds: z.array(GstReversalGround) });
export type GstReversalGrounds = z.infer<typeof GstReversalGrounds>;

/** Tax by head as a filed return shows it: never below nil. In paise. */
const FiledHeads = z.object({
	igst: z.number().int().nonnegative(),
	cgst: z.number().int().nonnegative(),
	sgst: z.number().int().nonnegative(),
});

/**
 * What a return filed outside the app says, read off it, in paise. A GSTR-1 gives its totals, in which notes may beat
 * the supplies; a GSTR-3B its tables by head; a CMP-08 its turnover and tax.
 */
export const GstFiledFigures = z.discriminatedUnion('returnType', [
	z.object({ returnType: z.literal('GSTR-1'), taxable: z.number().int(), tax: GstTaxHeads }),
	z.object({
		returnType: z.literal('GSTR-3B'),
		/** 3.1(a) and (b): the value of the taxed supplies and exports, and their tax. */
		taxable: z.number().int().nonnegative(),
		outputTax: FiledHeads,
		/** 3.1(d): reverse charge. */
		reverseCharge: FiledHeads,
		/** 4(A), 4(B)(1), 4(B)(2) and 4(D)(1). */
		credit: FiledHeads,
		reversedForGood: FiledHeads,
		reversedMayReturn: FiledHeads,
		reclaimed: FiledHeads,
		/** 6.1: tax paid in cash, reverse charge and interest apart; 5.1: interest. */
		cash: FiledHeads,
		interest: FiledHeads,
		/** The electronic credit ledger's balance after the return. */
		carried: FiledHeads,
	}),
	z.object({
		returnType: z.literal('CMP-08'),
		turnover: z.number().int().nonnegative(),
		cgst: z.number().int().nonnegative(),
		sgst: z.number().int().nonnegative(),
		reverseCharge: FiledHeads,
	}),
]);
export type GstFiledFigures = z.infer<typeof GstFiledFigures>;

/**
 * Why a GSTR-3B moved the credit of a supplier's document: a bill claimed from GSTR-2B, a supplier's credit or debit
 * note, a claimed bill cancelled or entered again with less tax, a bill unpaid past rule 37's limit, or one paid since.
 * `blocked` and `note_blocked` are the part of a bill's or a note's tax that is never credit (s.17(5)): the return puts
 * it in 4(A)(5) with the rest, as GSTR-2B gives it, and takes it out again in 4(B)(1), so it moves no credit.
 */
export const GstCreditReason = z.enum(['claimed', 'note', 'changed', 'unpaid', 'paid', 'blocked', 'note_blocked']);
export type GstCreditReason = z.infer<typeof GstCreditReason>;

/** What a GSTR-3B did to the credit of one supplier's document, in paise: plus is credit taken, minus credit given back. */
export const GstReturnCredit = z.object({
	why: GstCreditReason,
	/** The document as the supplier numbers it; our bill for it when the return was worked out. */
	supplierGstin: z.string(),
	supplierName: z.string(),
	number: z.string(),
	date: z.string(),
	billId: Id.nullable(),
	tax: GstTaxHeads,
});
export type GstReturnCredit = z.infer<typeof GstReturnCredit>;

/** A supplier's bill's credit as the approved GSTR-3Bs claimed it: the return, and what still stands of it (none: null, 0). */
export const GstBillCredit = z.object({ claimedIn: YearMonth.nullable(), taxINR: z.number().nonnegative() });
export type GstBillCredit = z.infer<typeof GstBillCredit>;

/**
 * Credit in the books that a GSTR-3B does not claim, listed on the return without stopping it. `late_bill_not_in_2b`: a
 * bill booked late that no 2B shows yet; `late_bill_not_accepted`: one whose 2B line is not available, differs or was not
 * accepted; `credit_not_as_filed`: a return filed outside whose credit differs from what the books and the 2B give;
 * `charge_without_invoice`: GST in a provider's charges (a gateway's, card machine's, courier's or bank's) whose invoice
 * has not come; `input_tax_not_listed`: input tax a posting put in the books that no bill here claims.
 */
export const GstCreditWaiting = z.object({
	why: z.enum([
		'late_bill_not_in_2b',
		'late_bill_not_accepted',
		'credit_not_as_filed',
		'charge_without_invoice',
		'input_tax_not_listed',
	]),
	/** The supplier; for a charge with no invoice, the provider or the account it was taken from. */
	supplierName: z.string(),
	/** The bill's number; the charge's month (`YYYY-MM`); the voucher's number for tax no bill claims. */
	number: z.string(),
	billId: Id.nullable(),
	tax: GstTaxHeads,
});
export type GstCreditWaiting = z.infer<typeof GstCreditWaiting>;

/** The challan a GSTR-3B's cash was paid with. */
export const GstChallan = z.object({
	number: z.string(),
	paidOn: IsoDate,
	bankAccountId: Id,
	amountPaise: z.number().int().nonnegative(),
	setOffNumber: z.string().nullable(),
	challanNumber: z.string().nullable(),
});
export type GstChallan = z.infer<typeof GstChallan>;

export const GstReturnDraft = z.object({
	id: Id,
	gstRegistrationId: Id,
	gstin: z.string(),
	returnType: GstDraftType,
	month: YearMonth,
	status: GstDraftStatus,
	summary: z.array(GstReturnSummaryRow),
	problems: z.array(GstReturnProblem),
	/** The file the GST portal takes, as prepared. */
	portal: z.record(z.string(), z.unknown()),
	preparedBy: Id.nullable(),
	preparedAt: IsoDateTime,
	checkedBy: Id.nullable().default(null),
	checkedAt: IsoDateTime.nullable().default(null),
	approvedBy: Id.nullable().default(null),
	approvedAt: IsoDateTime.nullable().default(null),
	/** Who took each step, by name, as G4's subtitle says it. */
	preparedByName: z.string().default(''),
	checkedByName: z.string().default(''),
	approvedByName: z.string().default(''),
	/** Once filed on the portal: its ARN and day, from the filing (G8). */
	arn: z.string().nullable().default(null),
	filedOn: IsoDate.nullable().default(null),
	/** GSTR-3B only: the set-off and cash to pay (Q7), and the accountant's changes with their reasons. */
	setOff: GstSetOff.nullable().default(null),
	adjustments: z.array(Gstr3bAdjustment).default([]),
	/**
	 * Audit 2 C-14: a payable return (GSTR-3B, PMT-06, CMP-08) whose set-off posts nothing — no credit used, no cash, no
	 * reverse-charge tax. It is settled as prepared: no voucher, and never an open set-off. Missing on a draft prepared
	 * before it existed: read as false.
	 */
	nothingToSetOff: z.boolean().optional(),
	/**
	 * The return was filed outside the app (GSTR-1, GSTR-3B and CMP-08): its figures as filed, typed by the person in
	 * `approvedBy`; the tables, portal file and set-off are worked out from them. Missing on a return worked out here.
	 */
	filedOutside: GstFiledFigures.optional(),
	/**
	 * GSTR-3B only: what the return did to the credit of each supplier's document. Kept as issued on purpose: once the
	 * return is approved the list never follows a change to its bills; the next open return takes the difference
	 * (core `match2b`). Missing on a return worked out before the list was kept.
	 */
	credit: z.array(GstReturnCredit).optional(),
	/** GSTR-3B only: credit in the books this return does not claim; worked out again with the return's figures. */
	waiting: z.array(GstCreditWaiting).optional(),
	/** GSTR-3B only: the set-off journal and the challan's payment, once posted (Q7 Post the set-off). */
	setOffVoucherId: Id.nullable().default(null),
	challanVoucherId: Id.nullable().default(null),
	/** GSTR-3B only: the challan paid (PMT-06), once posted. */
	challan: GstChallan.nullish(),
	/** GSTR-6 only: the journal that moved the credit from the ISD to each recipient GSTIN, once posted. */
	distributionVoucherId: Id.nullish(),
	/** GSTR-6 only: the GSTR-6A file it was prepared from, and each recipient's share as approved. */
	inward6a: z.record(z.string(), z.unknown()).nullish(),
	isdShares: z
		.array(
			z.object({
				registrationId: Id,
				gstin: z.string(),
				ratioPercent: z.number(),
				credit: GstTaxHeads,
				from: GstTaxHeads,
				invoiceNumber: z.string(),
			}),
		)
		.nullish(),
	/** CMP-08 only: the quarter's composition tax booked as an expense, once posted. */
	expenseVoucherId: Id.nullish(),
	/**
	 * NB-01: how many times the return's postings (set-off, challan, composition tax, ISD distribution) were undone.
	 * A posting after an undo carries this number in its keys, so it is a new entry and still posts once. Missing on
	 * a draft never undone: read as 0.
	 */
	postingRun: z.number().int().nonnegative().optional(),
	/** NB-01: each undo of the return's postings, oldest first. */
	postingsUndone: z.array(DocumentUndone).optional(),
	version: z.number().int().nonnegative().default(0),
});
export type GstReturnDraft = z.infer<typeof GstReturnDraft>;

/** A return's page: the draft with what can be done about its filing now, worked out at each read and never stored. */
export const GstReturnView = GstReturnDraft.extend({
	filing: z.object({
		/** Why it can't be marked filed now (a refusal's code, with the month it names after a colon), or null. */
		waits: z.string().nullable(),
		/** Filed, and nothing filed since stands on it: an Administrator can take the filing back. */
		canTakeBack: z.boolean(),
		/** It can be recorded as filed outside the app now, with the figures that were filed (`GstReturnFiledOutside`). */
		canRecordOutside: z.boolean(),
	}),
});
export type GstReturnView = z.infer<typeof GstReturnView>;

/** Q7 Post the set-off: the challan paid on the portal and the bank account it was paid from. */
export const GstSetOffPost = z.object({
	bankAccountId: Id,
	paidOn: IsoDate,
	/** The challan's CPIN or CIN, as the portal shows it. */
	challan: z
		.string()
		.trim()
		.transform((value) => value.toUpperCase().replace(/\s+/g, ''))
		.pipe(z.string().regex(/^[A-Z0-9]{6,20}$/, { message: 'challan_shape' })),
	/**
	 * The first open day the person accepted ("Book it on <day>?") when the tax was paid in a shut month. The challan
	 * keeps the day it was paid; only its entries in the books move. Left out, a shut month refuses it with the day.
	 */
	bookOn: IsoDate.nullable().optional(),
	version: z.number().int().nonnegative(),
});
export type GstSetOffPost = z.infer<typeof GstSetOffPost>;

/** NB-01: undo a return's postings, over the draft's version as read. */
export const GstPostingsUndo = DocumentUndo.extend({ version: z.number().int().nonnegative() });
export type GstPostingsUndo = z.infer<typeof GstPostingsUndo>;

/** GSTR-6 Post the distribution: the ISD's credit moved to each recipient GSTIN, as the approved return says. */
export const GstDistributionPost = z.object({ version: z.number().int().nonnegative() });
export type GstDistributionPost = z.infer<typeof GstDistributionPost>;
export type GstSetOffPostInput = z.input<typeof GstSetOffPost>;

/** Prepare (or prepare again, before approval) a return from the books; a GSTR-3B carries the accountant's changes. */
export const GstReturnPrepare = z.object({
	gstRegistrationId: Id,
	returnType: GstDraftType,
	/** The month; for a quarterly return the quarter's last month; for GSTR-4 the year's last month (March). */
	month: YearMonth,
	adjustments: z.array(Gstr3bAdjustment).max(30).default([]),
	/** PMT-06: 35% of the last quarter's cash (fixed sum), or the month's own tax less its credit (self-assessment). */
	pmt06Method: z.enum(['fixed_sum', 'self_assessment']).default('self_assessment'),
	/** GSTR-6: the ISD's GSTR-6A as downloaded from the portal (JSON); kept from the last prepare when left out. */
	inward6a: z.record(z.string(), z.unknown()).optional(),
});
export type GstReturnPrepare = z.infer<typeof GstReturnPrepare>;
export type GstReturnPrepareInput = z.input<typeof GstReturnPrepare>;

/**
 * A return filed outside the app (on the portal's own forms, by another program), recorded with its figures. It becomes
 * the period's approved return, so the next one starts from the credit it left.
 */
export const GstReturnFiledOutside = z.object({
	gstRegistrationId: Id,
	month: YearMonth,
	filed: GstFiledFigures,
});
export type GstReturnFiledOutside = z.infer<typeof GstReturnFiledOutside>;
/** The returns another one stands on, so marking them filed asks for their figures: approved here, or filed outside. */
export const GST_FIGURES_NEEDED = ['GSTR-1', 'GSTR-3B', 'CMP-08'] as const satisfies readonly GstDraftType[];

/**
 * Copy check 6, brief round 4 G4a (owner, 19 Dec 2026): a document of the return's period issued or cancelled after the
 * draft was prepared, with the return's tables it touches (GSTR-1's table codes; none for the other returns).
 */
export const GstReturnChange = z.object({
	number: z.string(),
	kind: z.enum(['invoice', 'creditNote', 'debitNote']),
	change: z.enum(['issued', 'cancelled']),
	at: IsoDateTime,
	tables: z.array(z.string()),
});
export type GstReturnChange = z.infer<typeof GstReturnChange>;

/** Whether the books still give a draft's figures (G4a), checked when the return opens and when it is moved on. */
export const GstReturnChanges = z.object({ changed: z.boolean(), documents: z.array(GstReturnChange) });
export type GstReturnChanges = z.infer<typeof GstReturnChanges>;

/** The next step: the accountant has checked it, or the CA approves it. */
export const GstReturnStep = z.object({
	to: z.enum(['checked', 'approved']),
	version: z.number().int().nonnegative(),
});
export type GstReturnStep = z.infer<typeof GstReturnStep>;

export const GstCalendarChip = z.enum(['due', 'filed', 'all']);
export type GstCalendarChip = z.infer<typeof GstCalendarChip>;

export const GstCalendarQuery = z.object({ gstRegistrationId: Id, chip: GstCalendarChip.default('due') });
export type GstCalendarQuery = z.infer<typeof GstCalendarQuery>;

export const GstCalendarRow = z.object({
	returnType: z.enum(['GSTR-1', 'GSTR-3B', 'GSTR-9', 'IFF', 'PMT-06', 'CMP-08', 'GSTR-4', 'GSTR-6']),
	/** `YYYY-MM` (a quarter's last month for a quarterly return), or the financial year (`2025-26`) for GSTR-9 and 4. */
	period: z.string(),
	dueOn: IsoDate,
	status: z.enum(['not_started', 'prepared', 'checked', 'approved', 'filed']),
	arn: z.string().nullable(),
	draftId: Id.nullable(),
});
export type GstCalendarRow = z.infer<typeof GstCalendarRow>;

export const GstCalendar = z.object({
	gstin: z.string(),
	rows: z.array(GstCalendarRow),
	counts: z.record(GstCalendarChip, z.number().int().nonnegative()),
	/** This GSTIN's filed returns whose kept ARN isn't in the portal's shape (an import, a change by hand), to correct. */
	wrongArns: z
		.array(z.object({ returnType: GstCalendarRow.shape.returnType, month: YearMonth, arn: z.string() }))
		.default([]),
});
export type GstCalendar = z.infer<typeof GstCalendar>;

/**
 * Owner lock 12 Dec 2026: the GST rates a bill line can carry, read from the RS-GST rule set (the admin keeps no list
 * of its own). With `on`, the rates in force that day; without, every rate the set lists.
 */
export const GstRatesQuery = z.object({ on: IsoDate.optional() });
export type GstRatesQuery = z.infer<typeof GstRatesQuery>;

export const GstRates = z.object({ rates: z.array(z.number().min(0).max(100)) });
export type GstRates = z.infer<typeof GstRates>;

/**
 * Owner lock 12 Dec 2026: the GST rate of each HSN (or SAC) and price band in force on a day, from the RS-HSN-RATES
 * rule set, so the purchase forms work a line's rate out with core `hsnRateOn` as the API does (they keep no bands of
 * their own). Asked with the supplier's bill date.
 */
export const GstHsnRatesQuery = z.object({ on: IsoDate });
export type GstHsnRatesQuery = z.infer<typeof GstHsnRatesQuery>;

export const GstHsnRates = z.object({ entries: z.array(TaxRuleEntry) });
export type GstHsnRates = z.infer<typeof GstHsnRates>;

/**
 * Audit 2 C-07 (s.16(4)): credit the books took on a bill that can no longer be claimed — never claimed in a GSTR-3B
 * filed by the day its claim ended, or claimed in one filed after it — by GSTIN and GST year (`year`, as RS-YEARS
 * labels it: `2025-26`); every year from the books start when left out.
 */
export const GstLapsedCreditQuery = z.object({
	gstRegistrationId: Id,
	year: z.string().trim().min(4).max(9).optional(),
});
export type GstLapsedCreditQuery = z.infer<typeof GstLapsedCreditQuery>;

/** What booked the credit: a purchase entry, an expense bill, a provider's fee invoice, a petty cash bill or a branch invoice. */
export const GstLapsedBillKind = z.enum(['purchase', 'expense', 'fee_invoice', 'petty', 'branch_invoice']);
export type GstLapsedBillKind = z.infer<typeof GstLapsedBillKind>;

export const GstLapsedCreditRow = z.object({
	billId: Id,
	kind: GstLapsedBillKind,
	/** Our number for the bill (PE…, EB…, PC…); empty for a fee invoice or a branch invoice, which keep the sender's. */
	number: z.string(),
	billNumber: z.string(),
	billDate: IsoDate,
	supplierGstin: z.string(),
	supplierName: z.string(),
	gstYear: z.string(),
	/** The last day the credit could be claimed, and the day it was lost: the day after, or the day the goods came when
	 *  that is later. */
	endsOn: IsoDate,
	lapsedOn: IsoDate,
	reason: z.enum(['not_claimed', 'claimed_late']),
	/** The return period whose GSTR-3B claimed it late, and the day that return was filed. */
	claimedIn: YearMonth.nullable(),
	claimFiledOn: IsoDate.nullable(),
	locationId: Id,
	/** The credit lost, in paise. */
	tax: GstTaxHeads,
	/** The journal that wrote it off, once posted. */
	voucherId: Id.nullable(),
	voucherNumber: z.string().nullable(),
});
export type GstLapsedCreditRow = z.infer<typeof GstLapsedCreditRow>;

export const GstLapsedCredit = z.object({
	gstin: z.string(),
	rows: z.array(GstLapsedCreditRow),
	/** Each GST year's bills and lost credit (paise), and how much of it is written off. */
	years: z.array(
		z.object({
			year: z.string(),
			bills: z.number().int().nonnegative(),
			tax: GstTaxHeads,
			writtenOff: z.number().int().nonnegative(),
		}),
	),
});
export type GstLapsedCredit = z.infer<typeof GstLapsedCredit>;

/** Write one bill's lost credit off (once; a second call gives the first journal). */
export const GstLapsedCreditPost = z.object({ gstRegistrationId: Id, kind: GstLapsedBillKind, billId: Id });
export type GstLapsedCreditPost = z.infer<typeof GstLapsedCreditPost>;

/* The credit a GSTIN's first GSTR-3B here starts from (audit V-01). */

/** What was recorded for a GSTIN: `GstRegistration.openingCredit` (kept with the registration, in company.ts). */
export const GstOpeningQuery = z.object({ gstRegistrationId: Id, month: YearMonth });
export type GstOpeningQuery = z.infer<typeof GstOpeningQuery>;

export const GstOpeningView = z.object({
	/** The return of this month is the GSTIN's first here: no earlier GSTR-3B was approved or filed from the app. */
	first: z.boolean(),
	/** The Input ledgers on the eve of the books, by head (paise), and that day; null when the books start another month. */
	books: GstTaxHeads.nullable(),
	booksOn: IsoDate.nullable(),
	record: GstOpeningCredit.nullable(),
	/** An approved or filed GSTR-3B has used it: it can't change. */
	used: z.boolean(),
});
export type GstOpeningView = z.infer<typeof GstOpeningView>;

export const GstOpeningWrite = GstOpeningCredit.pick({
	basis: true,
	lastPeriod: true,
	credit: true,
	toReclaim: true,
})
	.extend({
		gstRegistrationId: Id,
		month: YearMonth,
		/** The `at` of the record the pop-up was filled from, null while there is none; an older one is refused. */
		expectedUpdatedAt: IsoDateTime.nullable(),
	})
	.refine((write) => write.basis === 'none' || (!!write.lastPeriod && write.lastPeriod < write.month), {
		message: 'opening_last_period',
		path: ['lastPeriod'],
	})
	// No return was filed before: the credit ledger starts empty.
	.refine(
		(write) => write.basis === 'last_return' || (!write.credit.igst && !write.credit.cgst && !write.credit.sgst),
		{
			message: 'opening_none_has_credit',
			path: ['credit'],
		},
	);
export type GstOpeningWrite = z.infer<typeof GstOpeningWrite>;

/* GSTR-2B against our purchases (G5). */

export const ImsAction = z.enum(['accept', 'reject', 'pending', 'held']);
export type ImsAction = z.infer<typeof ImsAction>;

export const Gstr2bResult = z.enum(['matched', 'different', 'only_2b', 'only_books', 'note']);
export type Gstr2bResult = z.infer<typeof Gstr2bResult>;

export const Gstr2bChip = z.enum(['all', 'matched', 'different', 'only_2b', 'only_books', 'note']);
export type Gstr2bChip = z.infer<typeof Gstr2bChip>;

/** Taxable value and tax by head, in paise. */
const Gstr2bMoney = GstTaxHeads.extend({ taxable: z.number().int() });

/** A supplier's document as GSTR-2B shows it (paise). */
export const Gstr2bLine = Gstr2bMoney.extend({
	key: z.string(),
	kind: z.enum(['invoice', 'credit', 'debit']),
	supplierGstin: z.string(),
	supplierName: z.string(),
	number: z.string(),
	date: IsoDate,
	supplierPeriod: YearMonth.nullable(),
	filedOn: IsoDate.nullable(),
	reverseCharge: z.boolean(),
	itcAvailable: z.boolean(),
	reason: z.string().nullable(),
	/**
	 * Audit 2 C-15, C4-1.04: an amended invoice (2B's B2BA) or note (CDNRA) names the number it amends; null or missing on
	 * every other line. `amendsDate`: the amended document's own day, when the file gives it.
	 */
	amends: z.string().nullish(),
	amendsDate: IsoDate.nullish(),
});
export type Gstr2bLine = z.infer<typeof Gstr2bLine>;

/** An imported 2B for a GSTIN and month, with what was done on the portal for each line (IMS). */
export const Gstr2bImport = z.object({
	id: Id,
	gstRegistrationId: Id,
	gstin: z.string(),
	month: YearMonth,
	generatedOn: IsoDate.nullable(),
	lines: z.array(Gstr2bLine),
	notRead: z.array(z.object({ section: z.string(), count: z.number().int().nonnegative() })),
	decisions: z.record(z.string(), z.enum(['accept', 'reject', 'pending'])),
	/**
	 * Audit C-15: how much credit an accepted supplier's credit note (or an amendment that lowers a claimed bill) takes
	 * back, by line key, as stated on the portal; a line with none here takes back its whole tax.
	 */
	giveBacks: z.record(z.string(), GstTaxHeads).optional(),
	/** The bill of ours a person said a supplier's note is on, by line key; null for none of ours. */
	noteBills: z.record(z.string(), Id.nullable()).optional(),
	importedBy: Id.nullable(),
	importedByName: z.string(),
	importedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type Gstr2bImport = z.infer<typeof Gstr2bImport>;

/** Import: the 2B file as downloaded from the portal (JSON), for a GSTIN; its month is read from the file. */
export const Gstr2bImportWrite = z.object({ gstRegistrationId: Id, file: z.record(z.string(), z.unknown()) });
export type Gstr2bImportWrite = z.infer<typeof Gstr2bImportWrite>;

export const Gstr2bQuery = z.object({ gstRegistrationId: Id, month: YearMonth, chip: Gstr2bChip.default('all') });
export type Gstr2bQuery = z.infer<typeof Gstr2bQuery>;

export const Gstr2bRow = z.object({
	key: z.string(),
	result: Gstr2bResult,
	kind: z.enum(['invoice', 'credit', 'debit']),
	supplierGstin: z.string(),
	supplierName: z.string(),
	number: z.string(),
	date: IsoDate,
	reverseCharge: z.boolean(),
	itcAvailable: z.boolean(),
	books: Gstr2bMoney.nullable(),
	twoB: Gstr2bMoney.nullable(),
	entryId: Id.nullable(),
	entryNumber: z.string().nullable(),
	action: ImsAction,
	/** Audit C4-1.04: the number of the document this line amends; missing on every other line. */
	amends: z.string().nullish(),
	/** The earlier month whose 2B the line came in, when nothing was recorded for it there. */
	fromMonth: YearMonth.nullish(),
	/** What earlier returns already took for the bill or note this line amends (paise). */
	before: GstTaxHeads.nullish(),
	/** What the line does to the month's credit when accepted: more, or less with a minus (paise). */
	effect: GstTaxHeads.nullish(),
	/** The part of its tax that is never credit (s.17(5)), which the return claims and takes back at once (paise). */
	blocked: GstTaxHeads.nullish(),
	/**
	 * The most credit the line takes back, by head, when the portal lets us say how much (null when it doesn't), and what
	 * was stated (null: the whole of it).
	 */
	mostBack: GstTaxHeads.nullish(),
	giveBack: GstTaxHeads.nullish(),
	/**
	 * The first day the credit of its bill may be claimed (the later of the bill's day and the day its goods came,
	 * s.16(2)(b)), when that is in a later month: the line can't be accepted yet and waits for that month.
	 */
	creditFrom: IsoDate.nullish(),
	/**
	 * Audit C-15: a supplier's credit note beside the bill it is on and our own note to the supplier it settled, with the
	 * credit claimed on that bill so far; null when nothing in our books names it.
	 */
	pair: z
		.object({
			billNumber: z.string(),
			entryId: Id,
			entryNumber: z.string(),
			/** Our purchase return note (PR/…) or debit note it settled; null for a note entered on an expense bill. */
			ourNote: z.string().nullable(),
			claimed: GstTaxHeads.nullable(),
		})
		.nullish(),
	/**
	 * A supplier's note nothing in our books ties to a bill: the bill it is on as a person said (`said`; null: none of
	 * ours) or as the only one it fits (`only`: its entry was voided), and the bills it can be on. `asks`: nobody has
	 * answered yet, and the month's GSTR-3B waits for it.
	 */
	tie: z
		.object({
			billId: Id.nullable(),
			how: z.enum(['said', 'only']).nullable(),
			asks: z.boolean(),
			choices: z.array(
				z.object({
					billId: Id,
					number: z.string(),
					date: z.string(),
					/** Its entry was voided or cancelled after a return claimed it. */
					gone: z.boolean(),
				}),
			),
		})
		.nullish(),
});
export type Gstr2bRow = z.infer<typeof Gstr2bRow>;

export const Gstr2bView = z.object({
	gstin: z.string(),
	month: YearMonth,
	/** Null until a 2B is imported for the month. */
	importId: Id.nullable(),
	importedAt: IsoDateTime.nullable(),
	importedByName: z.string(),
	generatedOn: IsoDate.nullable(),
	notRead: z.array(z.object({ section: z.string(), count: z.number().int().nonnegative() })),
	counts: z.record(Gstr2bChip, z.number().int().nonnegative()),
	rows: z.array(Gstr2bRow),
	/** Credit GSTR-3B may claim from the accepted lines (4A(5)). */
	claim: GstTaxHeads,
	/** True once the month's GSTR-3B is filed: nothing more can change. */
	locked: z.boolean(),
	version: z.number().int().nonnegative(),
});
export type Gstr2bView = z.infer<typeof Gstr2bView>;

/** What was done on the portal (IMS) for one line. */
export const Gstr2bDecision = z.object({
	gstRegistrationId: Id,
	month: YearMonth,
	key: z.string().min(1).max(120),
	action: z.enum(['accept', 'reject', 'pending']),
	/** With accept, on a line that takes credit back: how much, as stated on the portal; left out, the whole of it. */
	giveBack: z
		.object({
			igst: z.number().int().nonnegative(),
			cgst: z.number().int().nonnegative(),
			sgst: z.number().int().nonnegative(),
		})
		.optional(),
	/** For a supplier's note our books tie to no bill: the bill it is on, one of the row's `choices`; null for none. */
	onBill: Id.nullable().optional(),
	version: z.number().int().nonnegative(),
});
export type Gstr2bDecision = z.infer<typeof Gstr2bDecision>;

/* GSTR-9 against the books, and the monthly books-to-returns check (G9, G7). */

/** A financial year, `2025-26`. */
export const FinancialYear = z
	.string()
	.regex(/^\d{4}-\d{2}$/, { message: 'year_shape' })
	.refine((year) => (Number(year.slice(0, 4)) + 1) % 100 === Number(year.slice(5)), { message: 'year_shape' });

/** A GST financial year: its name (`2026-27`) and its first and last day. */
export const GstYear = z.object({ label: z.string(), from: IsoDate, to: IsoDate });
export type GstYear = z.infer<typeof GstYear>;

/**
 * GST's financial years as the screens offer them: the one today falls in and the three before it, newest first.
 * The API reads them from the law years rule set (RS-YEARS `gst_financial_year_start`); no screen works a year out.
 */
export const GstYears = z.object({ current: GstYear, past: z.array(GstYear) });
export type GstYears = z.infer<typeof GstYears>;

export const GstAnnualQuery = z.object({ gstRegistrationId: Id, year: FinancialYear });
export type GstAnnualQuery = z.infer<typeof GstAnnualQuery>;

export const GstAnnualRow = z.object({
	table: z.enum(['4', '5', '6', '7', '17']),
	/** Paise, or a count for table 17 (HSN codes). */
	returns: z.number().int(),
	books: z.number().int(),
	unit: z.enum(['paise', 'count']),
	/** Why the two differ, as the accountant wrote it. */
	note: z.string(),
});
export type GstAnnualRow = z.infer<typeof GstAnnualRow>;

/** A month's returns against the books (paise); a return's figures are null until it is filed. */
export const GstMonthCheck = z.object({
	month: YearMonth,
	gstr1Tax: z.number().int().nullable(),
	gstr3bTax: z.number().int().nullable(),
	booksTax: z.number().int(),
	gstr3bCredit: z.number().int().nullable(),
	booksCredit: z.number().int(),
});
export type GstMonthCheck = z.infer<typeof GstMonthCheck>;

export const GstAnnual = z.object({
	gstin: z.string(),
	year: FinancialYear,
	rows: z.array(GstAnnualRow),
	months: z.array(GstMonthCheck),
	/**
	 * SB-16, read each time: whether the return itself is marked filed for the GSTIN, under the year's last month. `null`
	 * ARN and day while it isn't; `canMark` once the year is over, for a GSTIN that was a regular one in it.
	 */
	filing: z.object({
		month: YearMonth,
		arn: z.string().nullable(),
		filedOn: IsoDate.nullable(),
		canMark: z.boolean(),
		canTakeBack: z.boolean(),
	}),
	version: z.number().int().nonnegative(),
});
export type GstAnnual = z.infer<typeof GstAnnual>;

/** Why a GSTR-9 table differs from the books (G9's "Explained"). */
export const GstAnnualNoteWrite = z.object({
	gstRegistrationId: Id,
	year: FinancialYear,
	table: z.enum(['4', '5', '6', '7', '17']),
	note: z.string().trim().max(300),
	version: z.number().int().nonnegative(),
});
export type GstAnnualNoteWrite = z.infer<typeof GstAnnualNoteWrite>;

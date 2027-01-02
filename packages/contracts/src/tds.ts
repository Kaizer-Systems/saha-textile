import { z } from 'zod';

import { RuleEntryRef } from './accounts-templates';
import { EnteredINR, Id, IsoDateTime, PriceINR } from './common';
import { DocumentUndone, VoucherAttachment, YearMonth } from './ledger';
import { IsoDate, SavedDate } from './purchasing';

/**
 * Brief 26 B2, B3: tax deducted at source on payments to suppliers (supplier bills, expense bills, self-invoices such
 * as rent). The section, its rate and its limits come from the TDS sections rule set (RS-TDS) in force on the day, for
 * this company's kind; 20% applies without the payee's PAN (206AA). TDS is worked on the bill before GST and rounded
 * to the rupee; the payee's account is settled in full, the bank pays the rest, and TDS payable holds the tax until a
 * challan pays it to the government.
 */

/** One section as the pop-up offers it: its rate and every limit it counts against. */
export const TdsChoice = z.object({
	key: z.string(),
	name: z.string(),
	/** 194C, 194J… (393 under the Income-tax Act 2025). */
	code: z.string(),
	ratePercent: z.number().min(0).max(100),
	limits: z.array(z.object({ per: z.enum(['payment', 'month', 'year']), limitINR: z.number().nonnegative() })),
	/** 194Q: tax only on the part of the year's purchases above the limit (the rule entry's `tds.onExcess`). */
	onExcess: z.boolean(),
	/**
	 * MC-01 (audit, 12 Dec 2026): whether the company has to deduct under the section this year and why (its deductor
	 * class and the rule's test: `turnover_not_above` = last year's turnover under the limit, deducting is a choice).
	 */
	duty: z.object({ liable: z.boolean(), basis: z.string() }).optional(),
	/** MC-01: deducted once, in the income-tax year's last month or when the tenancy ends (194-IB). */
	deductAt: z.enum(['payment_or_credit', 'year_or_tenancy_end']).optional(),
	/** The rate when the payee has no PAN (206AA, or the section's own: 194Q's 5%); null when no rule gives one. */
	noPanRatePercent: z.number().min(0).max(100).nullable().optional(),
});
export type TdsChoice = z.infer<typeof TdsChoice>;

/**
 * A section a customer can have deducted under from what it paid us, on the day it paid (revision 10, H7): the entry of
 * the TDS sections rule set, its words and the section its certificate names.
 */
export const TdsSectionFromUs = TdsChoice.pick({ key: true, name: true, code: true });
export type TdsSectionFromUs = z.infer<typeof TdsSectionFromUs>;

export const TdsQuoteQuery = z.object({
	key: z.string().trim().min(1).max(60),
	baseINR: z.coerce.number().nonnegative(),
	supplierId: Id,
	day: IsoDate,
	/** MC-01, 194-IB: this payment is the tenancy's last month, when its TDS is deducted. */
	tenancyEnds: z.stringbool().optional(),
	/** The bill, purchase entry or self-invoice being paid: what TDS was worked on with its earlier payments is said. */
	paperId: Id.optional(),
});
export type TdsQuoteQuery = z.infer<typeof TdsQuoteQuery>;

/** What the pop-up shows: whether TDS applies, at what rate, on what, and the year's payments so far. */
export const TdsQuote = z.object({
	applies: z.boolean(),
	/** The limit this payment crosses, or none crossed. */
	crossed: z.enum(['payment', 'month', 'year']).nullable(),
	ratePercent: z.number(),
	taxedINR: PriceINR,
	amountINR: PriceINR,
	noPan: z.boolean(),
	/** Paid to the payee before this payment, before GST, on every supplier record under their PAN. */
	paidThisYearINR: PriceINR,
	paidThisMonthINR: PriceINR,
	/**
	 * V-06 (audit, 12 Dec 2026): the company has no TAN yet. TDS may still be deducted (rule 114A gives a month from the
	 * end of the month of the first deduction to apply), but no challan or Form 16 can be made without one.
	 */
	tanMissing: z.boolean().optional(),
	/**
	 * MC-01 (audit, 12 Dec 2026): whether deducting is required this year, and why: not required for a proprietor whose
	 * preceding year's turnover was under the section's limits (the year, the turnover confirmed for it and the limits are
	 * given for the words "not required this year: last year's turnover ₹X is under ₹1 crore"); deducting stays allowed.
	 * A person who pays without seeing the books is given the reason and the year alone: turnover null, no limits.
	 */
	duty: z
		.object({
			required: z.boolean(),
			basis: z.string(),
			financialYear: z.string().nullable(),
			turnover: z.object({ businessINR: PriceINR, professionINR: PriceINR }).nullable(),
			limits: z.array(z.object({ code: z.string(), limitINR: PriceINR })),
		})
		.optional(),
	/** MC-01, 194-IB: nothing now; the year's TDS is deducted in its last month or when the tenancy ends. */
	deferred: z.boolean().optional(),
	/**
	 * Audit A-69: this payment crosses the year's limit and earlier payments of the year carried no TDS under the section:
	 * how much they came to before GST, and what the TDS would be on them and this payment together. Said, never taken:
	 * the TDS worked out stays on this payment, and the person types a larger amount when their CA wants the whole.
	 */
	earlierUntaxed: z.object({ amountINR: PriceINR, wholeINR: PriceINR, wholeTdsINR: PriceINR }).optional(),
	/** What TDS was worked on already with this paper's earlier payments, so it is never offered again; absent when none. */
	workedOnPaperINR: PriceINR.optional(),
});
export type TdsQuote = z.infer<typeof TdsQuote>;

/** One deduction, kept for TDS payable, the challan and the quarter's 26Q. */
export const TdsDeduction = z.object({
	id: Id,
	date: IsoDate,
	/** Who it was deducted from: the supplier's record, or the partner's in Settings › Company (`partnerShare`). */
	supplierId: Id,
	partyName: z.string(),
	/** Empty when the payee gave none (20% under 206AA). */
	partyPan: z.string(),
	key: z.string(),
	code: z.string(),
	name: z.string(),
	baseINR: PriceINR,
	/**
	 * What the rate was applied to when that is not `baseINR`: the part above the year's limit (194Q), or the whole year's
	 * rent deducted on once (194-IB). Absent when it is.
	 */
	taxedINR: PriceINR.optional(),
	ratePercent: z.number(),
	amountINR: PriceINR,
	noPan: z.boolean(),
	source: z.object({
		/**
		 * `businessSetOff`: kept under the set-off's id (what we owe settled against what the business owes us).
		 * `partnerShare`: a firm's partner, kept under the year, the run of its closing entries and the partner
		 * (`2026-27:1:prt_1`), with the year as its number.
		 */
		type: z.enum(['supplierPayment', 'selfInvoicePayment', 'expenseBillPayment', 'businessSetOff', 'partnerShare']),
		id: Id,
		number: z.string(),
	}),
	challanId: Id.nullable().default(null),
	reversed: z.boolean().default(false),
	/**
	 * When, by whom and why the deduction was undone with its payment: what a correction statement of a quarter already
	 * filed is made from. Absent on one undone before this was kept.
	 */
	undone: DocumentUndone.pick({ at: true, by: true, reason: true }).optional(),
	/**
	 * The TDS sections entry (RS-TDS) the deduction was worked out under: the rule set's version and the entry in it.
	 * Kept as issued on purpose: a later version of the rule set never changes what a deduction recorded, and what a
	 * newer version would change is listed from here before anyone installs it. Absent on a deduction kept before the
	 * reference was (its entry is then read from the installed version by its key, code and day).
	 */
	rule: RuleEntryRef.nullable().optional(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
});
export type TdsDeduction = z.infer<typeof TdsDeduction>;

/**
 * A deduction as the quarter's 26Q lists it: with the challan that paid it (audit C-12), read from the challan each
 * time; null while no challan covers it.
 */
export const TdsQuarterRow = TdsDeduction.extend({
	challan: z.object({ cin: z.string(), paidOn: IsoDate }).nullable(),
	/** The section code the return quotes for it (RS-TDS-CHALLANS); null where the section itself is quoted. */
	line: z.string().nullable(),
});
export type TdsQuarterRow = z.infer<typeof TdsQuarterRow>;

/**
 * Whose TDS a challan pays: company payees, or everyone else. The tax portal takes them on separate challans from the
 * tax year the rule data names (RS-TDS-CHALLANS); null where one challan pays both.
 */
export const TdsPayee = z.enum(['company', 'others']);
export type TdsPayee = z.infer<typeof TdsPayee>;

/** B3: a challan paying a month's TDS of one section to the government, for one line of it and one class of payee. */
export const TdsChallanWrite = z.object({
	/** A real month (audit 2 DT-05: `2027-99` was taken). */
	month: YearMonth,
	code: z.string().trim().min(1).max(20),
	/**
	 * The line of the section it pays, by its section code (RS-TDS-CHALLANS), and the payees it is for, as the row of TDS
	 * payable names them. Left out, the month and section must have one row only.
	 */
	line: z.string().trim().min(1).max(20).nullable().optional(),
	payee: TdsPayee.nullable().optional(),
	amountINR: EnteredINR.refine((value) => value > 0, { message: 'amount_positive' }),
	paidOn: IsoDate,
	/** The challan identification number (BSR code, date and serial). */
	cin: z.string().trim().min(5).max(40),
	paidFromLedgerId: Id,
	/**
	 * F-19 / V-06 (audit, 12 Dec 2026): interest paid on the same challan for paying late (the rate is the TDS sections
	 * rule set's `interest` entry in force); it goes to its own expense ledger, not TDS payable.
	 */
	interestINR: EnteredINR.optional(),
	/**
	 * The first open day the person accepted ("Book it on <day>?") when the tax was paid in a month shut for the books.
	 * The challan keeps the day it was paid; only its entry takes this one. Left out, a shut month refuses it with the
	 * day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
});
export type TdsChallanWrite = z.infer<typeof TdsChallanWrite>;

export const TdsChallan = TdsChallanWrite.omit({ bookOn: true }).extend({
	id: Id,
	/** As it was saved: a month such as `2026-13` was taken once, and the challan still has to be read to be undone. */
	month: z.string().regex(/^\d{4}-\d{2}$/, { message: 'month_shape' }),
	paidOn: SavedDate,
	/**
	 * The CIN as it is compared (core `challanCinKey`: letters and digits only, capitals), written with the challan and
	 * never changed after: a challan stands once for its month, section, line, payees and this key (`once-per.ts`), so a
	 * second click, a retry or a second copy of the API records nothing more. One bank challan paying several lines is
	 * recorded once for each. Absent on a challan recorded before the key was
	 * kept, until release step 0056 fills it.
	 */
	cinKey: z.string().max(40).optional(),
	voucherId: Id,
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
	/**
	 * NB-01: a challan recorded wrongly and undone: its entry was turned round and the deductions it paid are free
	 * again. An undone challan pays nothing and stays on record.
	 */
	undone: DocumentUndone.nullable().default(null),
});
export type TdsChallan = z.infer<typeof TdsChallan>;

/**
 * B3: a month's TDS of one section, one line of it and one class of payee: deducted, due, and the challans that paid it.
 */
export const TdsPayableRow = z.object({
	month: z.string(),
	code: z.string(),
	/** The section code of the line and its words (RS-TDS-CHALLANS); null where the section has none. */
	line: z.object({ code: z.string(), name: z.string() }).nullable(),
	payee: TdsPayee.nullable(),
	/**
	 * True on the row that holds what challans recorded for the whole section have left, when it can't be said which
	 * line it pays: nothing is deducted on it, and the challan is undone and recorded again for its line.
	 */
	unplaced: z.boolean(),
	deductedINR: PriceINR,
	dueOn: IsoDate,
	paidINR: PriceINR,
	challans: z.array(
		z.object({
			/** The challan's id, for its own undo (NB-01); absent on a row worked out without one. */
			id: Id.nullable().optional(),
			cin: z.string(),
			paidOn: IsoDate,
			amountINR: PriceINR,
		}),
	),
});
export type TdsPayableRow = z.infer<typeof TdsPayableRow>;

/**
 * B3: the 26Q working of a return period: each deduction, for the CA's return. `2026-Q3` is the third return period of
 * the income-tax year that starts in 2026; which months that is comes from the TDS return rules (RS-TDS-DUE), so the
 * number runs as far as a year has periods.
 */
export const TdsQuarterName = z.string().regex(/^\d{4}-Q([1-9]|1[0-2])$/);
export const Tds26qQuery = z.object({ quarter: TdsQuarterName });
export type Tds26qQuery = z.infer<typeof Tds26qQuery>;

/**
 * A TDS return period as the TDS page offers it: its name for the 26Q working, its first and last day, and whether
 * today falls in it. The API reads the year from the law years rule set (RS-YEARS) and the periods from the TDS return
 * rules (RS-TDS-DUE); the screen keeps neither.
 */
export const TdsQuarter = z.object({
	quarter: z.string(),
	from: IsoDate,
	to: IsoDate,
	current: z.boolean(),
	/** The period's return as the law names it for those days ("26Q", "140": RS-TDS-FORMS); null where no entry does. */
	form: z.string().nullable(),
});
export type TdsQuarter = z.infer<typeof TdsQuarter>;

/**
 * A quarter's TDS return, or a correction of it, as it was filed on the income-tax portal: the receipt, the day, and
 * the deductions and challans it held. Kept as issued on purpose: what is entered or undone later never changes it, and
 * is what the next correction is for.
 */
export const TdsFiledReturn = z.object({
	receipt: z.string().trim().min(10).max(20),
	filedOn: IsoDate,
	acknowledgement: VoucherAttachment.nullable(),
	count: z.number().int().nonnegative(),
	amountINR: PriceINR,
	deductionIds: z.array(Id),
	challanIds: z.array(Id),
	by: Id.nullable(),
	/** The name of the day it was marked, kept as issued on purpose. */
	byName: z.string(),
	at: IsoDateTime,
});
export type TdsFiledReturn = z.infer<typeof TdsFiledReturn>;

/** A quarter marked as filed: its return, then each correction, oldest first. Its days are those of the day it was filed. */
export const TdsFiling = z.object({
	quarter: TdsQuarterName,
	from: IsoDate,
	to: IsoDate,
	returns: z.array(TdsFiledReturn).min(1),
});
export type TdsFiling = z.infer<typeof TdsFiling>;

/**
 * Marking a quarter's return, or its next correction, as filed. `filed` is how many were marked when the page was
 * read (none for the return itself), and the count and amount are what the window showed: another click, another person
 * or a payment entered meanwhile is then seen, never filed unread.
 */
export const TdsFilingWrite = z.object({
	quarter: TdsQuarterName,
	filed: z.number().int().nonnegative(),
	receipt: TdsFiledReturn.shape.receipt,
	filedOn: IsoDate,
	acknowledgement: VoucherAttachment.nullable().default(null),
	count: z.number().int().nonnegative(),
	amountINR: PriceINR,
});
export type TdsFilingWrite = z.infer<typeof TdsFilingWrite>;

/** What changed in a quarter after its return was filed: a payment entered later, or a deduction or a challan undone. */
export const TdsFiledChange = z.object({
	/** The deduction's or the challan's. */
	id: Id,
	kind: z.enum(['deduction', 'deduction_undone', 'challan_undone']),
	/** The moment it was entered or undone. */
	at: IsoDateTime,
	/** The payment's number and day; for a challan its CIN and the day it was paid. */
	number: z.string(),
	day: IsoDate,
	/** None for a challan, which pays several. */
	partyName: z.string().nullable(),
	amountINR: PriceINR,
	/** Who entered or undid it, by name; empty when nobody was signed in. */
	by: z.string(),
});
export type TdsFiledChange = z.infer<typeof TdsFiledChange>;

/** The quarter to read, and the day the return or the correction was filed, today when none is given. */
export const TdsFilingQuery = Tds26qQuery.extend({ on: IsoDate.optional() });
export type TdsFilingQuery = z.infer<typeof TdsFilingQuery>;

/** Where a quarter's TDS return stands: what one filed on the day asked for holds, and what came after the last one. */
export const TdsFilingState = z.object({
	/** The quarter is over and has a deduction to file. */
	mayFile: z.boolean(),
	count: z.number().int().nonnegative(),
	amountINR: PriceINR,
	/** How many were marked filed: the return, then each correction. */
	filed: z.number().int().nonnegative(),
	/** What stands on the portal: the last correction, else the return. Null until the return is filed. */
	filing: TdsFiledReturn.pick({ filedOn: true, receipt: true, count: true, amountINR: true })
		.extend({
			by: z.string(),
			/** The last day a correction is taken, by the law years rule set (RS-YEARS); null where it holds no limit. */
			correctUntil: IsoDate.nullable(),
			after: z.array(TdsFiledChange),
		})
		.nullable(),
});
export type TdsFilingState = z.infer<typeof TdsFilingState>;

/**
 * The interest the law sets on TDS deducted or paid late, a month or part of a month, as the TDS sections rule set
 * (RS-TDS `interest_late_payment`, `interest_late_deduction`) has it in force on a day; null where it has none. The
 * challan pop-up shows it beside the interest a person types from the challan; the app works no interest out.
 */
export const TdsInterestRates = z.object({
	day: IsoDate,
	latePaymentPercent: z.number().min(0).max(100).nullable(),
	lateDeductionPercent: z.number().min(0).max(100).nullable(),
});
export type TdsInterestRates = z.infer<typeof TdsInterestRates>;

/** B2: the day a payment is made, for the sections in force then. */
export const TdsDayQuery = z.object({ day: IsoDate });
export type TdsDayQuery = z.infer<typeof TdsDayQuery>;

/**
 * Brief 26 revision 10, H7: TDS a customer deducted from what they paid us (194Q, 194C…): the invoice is settled in
 * full, the bank got the rest, and the tax is ours to claim against our own (TDS receivable). "In 26AS" is ticked from
 * a 26AS or AIS file or by hand; a deduction 26AS doesn't show is the list to chase. When it is claimed waits for the
 * CA (A3.7).
 */
export const TdsReceivable = z.object({
	id: Id,
	date: IsoDate,
	businessId: Id,
	partyName: z.string(),
	/** The section they deducted under, as their certificate names it ("194Q", "194C"). */
	section: z.string(),
	/**
	 * The entry of the TDS sections rule set it was picked as: from 1 April 2026 every section is 393, and this is what
	 * tells goods from contract work. Kept as issued; a row from before it was kept has none.
	 */
	key: z.string().optional(),
	amountINR: PriceINR,
	/** What it was deducted from: the receipt, or the set-off between the business's two accounts, and its number. */
	receiptId: Id,
	receiptNumber: z.string(),
	in26as: z.boolean().default(false),
	in26asOn: IsoDate.nullable().default(null),
	reversed: z.boolean().default(false),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
});
export type TdsReceivable = z.infer<typeof TdsReceivable>;

/** H7: ticking (or unticking) that a deduction shows in our 26AS. */
export const TdsReceivableMark = z.object({ in26as: z.boolean(), on: IsoDate.nullable().default(null) });
export type TdsReceivableMark = z.infer<typeof TdsReceivableMark>;

/**
 * H7: our TDS statement, the 26AS text file TRACES exports (unzipped) or the AIS's CSV from the income-tax portal, read
 * in the browser and sent as text; it ticks "In 26AS" on what it shows. Kept under the API's 1 MB request limit.
 */
export const TdsStatementImport = z.object({
	fileName: z.string().trim().min(1).max(200),
	content: z.string().min(1).max(1_000_000),
});
export type TdsStatementImport = z.infer<typeof TdsStatementImport>;

/**
 * Why a statement row ticked nothing: 26AS hasn't booked it (U, O), nothing of ours matches it, it is ticked, or its day
 * or an amount can't be read (`line` says where it stands in the file).
 */
export const TdsStatementMiss = z.enum(['not_final', 'not_ours', 'already_ticked', 'unreadable']);
export type TdsStatementMiss = z.infer<typeof TdsStatementMiss>;

export const TdsStatementImportResult = z.object({
	format: z.enum(['26as', 'ais']),
	/** The deductions the file listed. */
	rows: z.number().int().nonnegative(),
	ticked: z.array(
		z.object({
			receivableId: Id,
			partyName: z.string(),
			section: z.string(),
			date: IsoDate,
			amountINR: z.number(),
		}),
	),
	missed: z.array(
		z.object({
			deductor: z.string(),
			tan: z.string().nullable(),
			section: z.string(),
			/** Null when it can't be read. */
			date: IsoDate.nullable(),
			taxINR: z.number().nullable(),
			status: z.string().nullable(),
			reason: TdsStatementMiss,
			/** The line of the file, for one that can't be read. */
			line: z.number().int().positive().optional(),
		}),
	),
});
export type TdsStatementImportResult = z.infer<typeof TdsStatementImportResult>;

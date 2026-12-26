import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { EditLogEntry } from './ledger';
import { IsoDate } from './purchasing';

/**
 * Accounts › Government corrections (brief "Refunds, fees and draft entries", round 3: E7, E7b, E9, E10; approved 19
 * Dec 2026). One record per correction filed with, or demanded by, the government for a period already filed or a year
 * already closed: what was wrong, the period it belongs to, who found it, the form or order, and the demand split into
 * tax, interest, late fee and penalty. Payments (challans), the appeal and its decision post in the open year, each line
 * naming the year it belongs to; the old year's books never change. Amounts are paise.
 */

/** The tax the correction is about: GST, income tax, or TDS. */
export const GovCorrectionTax = z.enum(['gst', 'income_tax', 'tds']);
export type GovCorrectionTax = z.infer<typeof GovCorrectionTax>;

/** The form used, or the order received (an assessment or demand order carries its date and reference). */
export const GovCorrectionForm = z.enum([
	'gstr1_amendment',
	'drc03',
	'revised_itr',
	'tds_correction',
	'assessment_order',
	'demand_order',
]);
export type GovCorrectionForm = z.infer<typeof GovCorrectionForm>;

export const GovCorrectionFoundBy = z.enum(['us', 'department']);
export type GovCorrectionFoundBy = z.infer<typeof GovCorrectionFoundBy>;

/**
 * Where it stands. `paid` is set when payments meet the demand; `closed` when nothing is left to pay or to come back;
 * `under_appeal` from the day the appeal is filed until its decision is recorded.
 */
export const GovCorrectionStatus = z.enum(['open', 'correction_filed', 'paid', 'under_appeal', 'closed']);
export type GovCorrectionStatus = z.infer<typeof GovCorrectionStatus>;

/** The return the mistake sat in, when there is one ("Oct 2025 · GSTR-1"). */
export const GovCorrectionReturn = z.enum(['GSTR-1', 'GSTR-3B', 'GSTR-9', 'TDS return', 'Income-tax return']);
export type GovCorrectionReturn = z.infer<typeof GovCorrectionReturn>;

/** A financial year's name: `2023-24`, or `2026` for a year starting in January. */
const YearLabel = z.string().regex(/^\d{4}(-\d{2})?$/, { message: 'year_shape' });

/** The same as it is written: a name of two years names two that follow each other, so 2026-99 is none. */
const YearWrite = YearLabel.refine(
	(year) => year.length === 4 || (Number(year.slice(0, 4)) + 1) % 100 === Number(year.slice(5)),
	{ message: 'year_shape' },
);

const periodNamed = (year: typeof YearLabel) =>
	z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('year'), year }),
		z.object({ kind: z.literal('quarter'), year, quarter: z.number().int().min(1).max(4) }),
		z.object({
			kind: z.literal('month'),
			month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month_shape' }),
		}),
	]);

/** The period it belongs to: a financial year, a quarter of one, or a month. */
export const GovCorrectionPeriod = periodNamed(YearLabel);
export type GovCorrectionPeriod = z.infer<typeof GovCorrectionPeriod>;

const Paise = z.number().int().nonnegative().max(10_000_000_000_000);

/** An amount split into tax, interest, late fee and penalty. */
export const GovCorrectionSplit = z.object({
	taxPaise: Paise.default(0),
	interestPaise: Paise.default(0),
	lateFeePaise: Paise.default(0),
	penaltyPaise: Paise.default(0),
});
export type GovCorrectionSplit = z.infer<typeof GovCorrectionSplit>;

/** A part of a split. */
export type GovCorrectionPart = keyof GovCorrectionSplit;

/** An assessment or demand order: its date and reference (a DIN, say). */
export const GovCorrectionOrder = z.object({ date: IsoDate, reference: z.string().trim().max(120).default('') });
export type GovCorrectionOrder = z.infer<typeof GovCorrectionOrder>;

/** The appeal against an order: the day it was filed and a note. */
export const GovCorrectionAppeal = z.object({ filedOn: IsoDate, note: z.string().trim().max(200).default('') });
export type GovCorrectionAppeal = z.infer<typeof GovCorrectionAppeal>;

/** One line of an entry as it was posted: the ledger, the role it played, the location, debit or credit. */
export const GovCorrectionLine = z.object({
	ledgerId: Id,
	role: z.string(),
	locationId: Id,
	debitPaise: z.number().int().nonnegative(),
	creditPaise: z.number().int().nonnegative(),
});
export type GovCorrectionLine = z.infer<typeof GovCorrectionLine>;

/**
 * What a payment is: paying the demand (or what is left after the decision), paying under protest to appeal, or a
 * refund coming back after the decision (with any interest the department adds).
 */
export const GovCorrectionPaymentKind = z.enum(['settle', 'protest', 'refund']);
export type GovCorrectionPaymentKind = z.infer<typeof GovCorrectionPaymentKind>;

export const GovCorrectionPayment = z.object({
	id: Id,
	kind: GovCorrectionPaymentKind,
	/** Paid before the decision (towards the demand, or under protest), or after it (what it left, or a refund). */
	against: z.enum(['demand', 'decision']),
	split: GovCorrectionSplit,
	/** Interest the department adds to a refund (income). */
	refundInterestPaise: Paise.default(0),
	/** The challan (CIN, CPIN, or BSR code and serial), or the refund's reference. */
	challan: z.string().trim().min(1).max(80),
	paidOn: IsoDate,
	bankLedgerId: Id,
	journalVoucherId: Id,
	journalNumber: z.string(),
	/**
	 * The entry's narration, number and lines as posted, naming the period it belongs to and the correction's number.
	 * Copies that never drift: the entry is this register's own document posting, which the voucher page does not edit
	 * or reverse (E3), so it changes only through the register.
	 */
	narration: z.string(),
	lines: z.array(GovCorrectionLine),
	at: IsoDateTime,
	by: z.string().nullable(),
});
export type GovCorrectionPayment = z.infer<typeof GovCorrectionPayment>;

export const GovCorrectionOutcome = z.enum(['upheld', 'won', 'partly']);
export type GovCorrectionOutcome = z.infer<typeof GovCorrectionOutcome>;

/** The appeal's decision and the entry it posted (none when nothing was paid and nothing is owed). */
export const GovCorrectionDecision = z.object({
	outcome: GovCorrectionOutcome,
	decidedOn: IsoDate,
	reference: z.string().trim().max(120).default(''),
	/** What the decision keeps of the amount disputed, part by part. */
	upheld: GovCorrectionSplit,
	journalVoucherId: Id.nullable(),
	journalNumber: z.string().nullable(),
	narration: z.string(),
	lines: z.array(GovCorrectionLine),
	at: IsoDateTime,
	by: z.string().nullable(),
});
export type GovCorrectionDecision = z.infer<typeof GovCorrectionDecision>;

export const GovCorrection = z.object({
	id: Id,
	/** GC/26-27/0001, its own series. */
	number: z.string(),
	tax: GovCorrectionTax,
	form: GovCorrectionForm,
	period: GovCorrectionPeriod,
	returnType: GovCorrectionReturn.nullable(),
	foundBy: GovCorrectionFoundBy,
	order: GovCorrectionOrder.nullable(),
	whatWasWrong: z.string().trim().min(1).max(500),
	demand: GovCorrectionSplit,
	status: GovCorrectionStatus,
	appeal: GovCorrectionAppeal.nullable(),
	/** Where its entries post (and the GSTIN they carry). */
	locationId: Id,
	payments: z.array(GovCorrectionPayment).default([]),
	decision: GovCorrectionDecision.nullable().default(null),
	version: z.number().int().nonnegative(),
	createdAt: IsoDateTime,
	createdBy: z.string().nullable(),
	updatedAt: IsoDateTime,
	updatedBy: z.string().nullable(),
});
export type GovCorrection = z.infer<typeof GovCorrection>;

/** Add a correction, or change one (with the version read). A person sets every status but `paid`. */
export const GovCorrectionWrite = z.object({
	tax: GovCorrectionTax,
	form: GovCorrectionForm,
	period: periodNamed(YearWrite),
	returnType: GovCorrectionReturn.nullable().default(null),
	foundBy: GovCorrectionFoundBy,
	order: GovCorrectionOrder.nullable().default(null),
	whatWasWrong: z.string().trim().min(1).max(500),
	demand: GovCorrectionSplit,
	status: z.enum(['open', 'correction_filed', 'under_appeal', 'closed']).default('open'),
	appeal: GovCorrectionAppeal.nullable().default(null),
	locationId: Id,
	version: z.number().int().nonnegative().nullable().default(null),
});
export type GovCorrectionWrite = z.input<typeof GovCorrectionWrite>;
export type GovCorrectionWriteParsed = z.infer<typeof GovCorrectionWrite>;

/** Add a payment: what it is, its split, the challan, the day and the bank it went from or came into. */
export const GovCorrectionPaymentWrite = z.object({
	kind: GovCorrectionPaymentKind,
	split: GovCorrectionSplit,
	refundInterestPaise: Paise.default(0),
	challan: z.string().trim().min(1).max(80),
	paidOn: IsoDate,
	/** The bank ledger; may be left out when the books have only one. */
	bankLedgerId: Id.nullable().default(null),
	version: z.number().int().nonnegative(),
});
export type GovCorrectionPaymentWrite = z.input<typeof GovCorrectionPaymentWrite>;

/** Record the decision: the outcome, its day and reference, and (partly) what it keeps of each part. */
export const GovCorrectionDecisionWrite = z.object({
	outcome: GovCorrectionOutcome,
	decidedOn: IsoDate,
	reference: z.string().trim().max(120).default(''),
	upheld: GovCorrectionSplit.default({ taxPaise: 0, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 }),
	version: z.number().int().nonnegative(),
});
export type GovCorrectionDecisionWrite = z.input<typeof GovCorrectionDecisionWrite>;

/** The list's chips: Open holds open, correction filed and paid. */
export const GovCorrectionListFilter = z.enum(['all', 'open', 'under_appeal', 'closed']);
export type GovCorrectionListFilter = z.infer<typeof GovCorrectionListFilter>;

export const GovCorrectionListQuery = z.object({
	filter: GovCorrectionListFilter.default('all'),
	search: z.string().trim().max(80).default(''),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
/** What the list asks for (each left out takes its default). */
export interface GovCorrectionListQuery {
	filter?: GovCorrectionListFilter;
	search?: string;
	page?: number;
	pageSize?: number;
}

/** The figures a correction stands at, part by part where it has parts. */
export const GovCorrectionFigures = z.object({
	demand: GovCorrectionSplit,
	/** Paid towards the demand before any decision. */
	settled: GovCorrectionSplit,
	/** Paid under protest, to appeal. */
	protest: GovCorrectionSplit,
	/** Still disputed and not paid: the contingent liability while the appeal runs. */
	disputed: GovCorrectionSplit,
	/** Left to pay before any decision, outside an appeal. */
	leftPaise: z.number().int().nonnegative(),
	/** After the decision: what is still to pay, and what is still to come back. */
	payablePaise: z.number().int().nonnegative(),
	refundDuePaise: z.number().int().nonnegative(),
});
export type GovCorrectionFigures = z.infer<typeof GovCorrectionFigures>;

/** A correction with the name of the period it belongs to ("FY 2023-24", "Q2 2026-27", "Oct 2025") and its figures. */
export const GovCorrectionRow = GovCorrection.extend({ belongsTo: z.string(), figures: GovCorrectionFigures });
export type GovCorrectionRow = z.infer<typeof GovCorrectionRow>;

export const GovCorrectionList = z.object({
	items: z.array(GovCorrectionRow),
	total: z.number().int().nonnegative(),
	counts: z.record(GovCorrectionListFilter, z.number().int().nonnegative()),
});
export type GovCorrectionList = z.infer<typeof GovCorrectionList>;

/** One entry it posted, as the page shows it: its voucher, day, narration and lines with names. */
export const GovCorrectionEntry = z.object({
	journalVoucherId: Id,
	number: z.string(),
	date: IsoDate,
	/** The financial year the entry sits in ("2026-27"). */
	year: z.string(),
	narration: z.string(),
	lines: z.array(
		z.object({
			ledgerName: z.string(),
			locationName: z.string(),
			debitPaise: z.number().int().nonnegative(),
			creditPaise: z.number().int().nonnegative(),
		}),
	),
});
export type GovCorrectionEntry = z.infer<typeof GovCorrectionEntry>;

/** One correction's page: the row, whether its year is finalised or closed, its entries and its history. */
export const GovCorrectionView = GovCorrectionRow.extend({
	/** `finalised`: its year lies before these books start; `closed`: its year is closed in these books. */
	yearState: z.enum(['finalised', 'closed']).nullable(),
	locationName: z.string(),
	entries: z.array(GovCorrectionEntry),
	history: z.array(EditLogEntry),
});
export type GovCorrectionView = z.infer<typeof GovCorrectionView>;

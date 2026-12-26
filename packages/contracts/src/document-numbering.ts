import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { PaperReturnMonth } from './paper-returns';

/**
 * Document numbers across the system (`DEC-NUMBERING`; the brief's table accepted by the owner on
 * 2026-11-20 for every row except the order number).
 *
 * - GST documents follow Rule 46: one series per type, at most 16 characters, letters, digits, "-"
 *   and "/", unique in the financial year, consecutive. The year in the number makes the 1 April
 *   restart safe.
 * - A number is given only when the document is final, inside the same save, so drafts and failed
 *   saves never use one up. A cancelled document keeps its number.
 * - Every format is a setting, checked when set: at most 16 characters for GST types, still unique
 *   once separators are removed (the form an SMS carries), and locked once its first number is issued.
 * - Parcels, returns and payment requests hang off the order number (`ST-48213-90761/P1`).
 * - The order number is `ST-YYMM-NNNNNN` (OD18 Final, 2026-11-20): the IST year and month, then six random
 *   digits. It stays a setting and is never locked, because it is not a GST document.
 */

/** Every numbered document type the system issues or keeps beside its own. */
export const NumberedDocumentType = z.enum([
	'taxInvoice',
	'creditNote',
	'debitNote',
	'receipt',
	'refundVoucher',
	'deliveryChallan',
	'paymentVoucher',
	'selfInvoice',
	'purchaseOrder',
	'purchaseEntry',
	'purchaseReturnNote',
	'journal',
	'stockAdjustment',
	'stockCount',
	'openingStock',
	/** Cash (accounts brief O4, O12). */
	'pettyExpense',
	'expenseClaim',
	/** Stock transfers between locations (accounts brief N3). */
	'stockTransfer',
	/** Payslips, numbered when their run is paid (brief 25 PS-D2). */
	'payslip',
	/** Bills for services and expenses (brief 25 EB1). */
	'expenseBill',
	/** Corrections filed with, or demanded by, the government (brief "Refunds, fees and draft entries", E7). */
	'govCorrection',
	/** The stock-out note an order's pieces are checked on before its tax invoice (Order to Invoice brief). Not GST. */
	'stockOutNote',
	/**
	 * Money received that is not an advance (numbering review, 23 Dec 2026, N4): against an invoice already issued, at
	 * the counter with its invoice, on a business's account. `receipt` is the GST receipt voucher (s.31(3)(d), rule 50).
	 */
	'moneyReceipt',
	/**
	 * A payment to a supplier that is not under reverse charge (N4): a stock bill, an expense bill, an advance.
	 * `paymentVoucher` is the GST payment voucher (s.31(3)(g), rule 52).
	 */
	'supplierPayment',
	/**
	 * A credit note issued after the last day section 34(2) gives to declare one (date rules, QG): it lowers what the
	 * buyer owes and no GST, so it is an ordinary paper beside `creditNote`; and the paper that undoes one.
	 */
	'commercialCreditNote',
	'commercialDebitNote',
]);
export type NumberedDocumentType = z.infer<typeof NumberedDocumentType>;

/**
 * Which of these papers is a GST paper (counted by each GST registration, in GST's financial year, within 16
 * characters) and which an ordinary one (counted for the company, in its books year) is one table in core:
 * `PAPER_KINDS` (`packages/core-domain/src/orders/numbering.ts`). Nothing here keeps a second list.
 */

/** Rule 46: a GST document number is at most 16 characters. */
export const GST_NUMBER_MAX_LENGTH = 16;

export const NumberSeparator = z.enum(['/', '-']);
export type NumberSeparator = z.infer<typeof NumberSeparator>;

/** A series: prefix, the financial year (`26-27`) or not, a padded count, and when the count restarts. */
export const SeriesFormat = z.object({
	prefix: z
		.string()
		.trim()
		.regex(/^[A-Z][A-Z0-9]{0,5}$/, { message: 'prefix_shape' }),
	separator: NumberSeparator.default('/'),
	includeFinancialYear: z.boolean().default(true),
	digits: z.number().int().min(3).max(8),
	/** `fy`: restarts at 1 each 1 April. `never`: one count for ever. */
	reset: z.enum(['fy', 'never']).default('fy'),
});
export type SeriesFormat = z.infer<typeof SeriesFormat>;

/** Child documents of an order: the order number, a separator, a letter, a count (`/P1`). */
export const OrderChildFormat = z.object({
	letter: z.string().regex(/^[A-Z]$/),
	separator: NumberSeparator.default('/'),
});
export type OrderChildFormat = z.infer<typeof OrderChildFormat>;

/**
 * The order number (OD18, still open). Three shapes from the brief:
 * - `randomGroups`: `ST-48213-90761`, random digits in fixed-width groups, never restarts;
 * - `financialYearSequence`: `SO/26-27/000001`;
 * - `runningNumber`: `ST10001`, one count from a starting number.
 */
export const OrderNumberFormat = z.discriminatedUnion('kind', [
	/** OD18 Final (owner, 2026-11-20): `ST-2611-482190`, the IST year and month, then random digits; never restarts. */
	z.object({
		kind: z.literal('yearMonthRandom'),
		prefix: z
			.string()
			.trim()
			.regex(/^[A-Z][A-Z0-9]{0,5}$/, { message: 'prefix_shape' }),
		separator: NumberSeparator.default('-'),
		randomDigits: z.number().int().min(4).max(10).default(6),
	}),
	z.object({
		kind: z.literal('randomGroups'),
		prefix: z
			.string()
			.trim()
			.regex(/^[A-Z][A-Z0-9]{0,5}$/, { message: 'prefix_shape' }),
		separator: NumberSeparator.default('-'),
		groups: z.array(z.number().int().min(3).max(8)).min(1).max(3),
	}),
	z.object({
		kind: z.literal('financialYearSequence'),
		prefix: z
			.string()
			.trim()
			.regex(/^[A-Z][A-Z0-9]{0,5}$/, { message: 'prefix_shape' }),
		separator: NumberSeparator.default('/'),
		digits: z.number().int().min(4).max(8),
	}),
	z.object({
		kind: z.literal('runningNumber'),
		prefix: z
			.string()
			.trim()
			.regex(/^[A-Z][A-Z0-9]{0,5}$/, { message: 'prefix_shape' }),
		start: z.number().int().min(1).max(99_999_999),
		digits: z.number().int().min(3).max(8),
	}),
]);
export type OrderNumberFormat = z.infer<typeof OrderNumberFormat>;

/**
 * The series as accepted on 2026-11-20; petty cash (PC) and expense claims (EC) added with cash, 2026-11-24. Purchase
 * orders, purchase entries and stock counts count in six digits like every other series (numbering review, 23 Dec
 * 2026; they always printed six, from the purchase settings' own formats, which are no longer read). The purchase
 * return note (PR, owner 23 Dec 2026: "Their own series") counts in six too; money receipts (MR) and supplier
 * payments (SP) are the ordinary papers split from the GST receipt and payment vouchers (N4). Commercial credit notes
 * (CC) and the debit notes undoing them (CD) came with the date rules (QG, 26 Dec 2026).
 */
export const DEFAULT_SERIES: Record<NumberedDocumentType, z.infer<typeof SeriesFormat>> = {
	taxInvoice: { prefix: 'TI', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	creditNote: { prefix: 'CN', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	debitNote: { prefix: 'DN', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	receipt: { prefix: 'RC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	refundVoucher: { prefix: 'RF', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	deliveryChallan: { prefix: 'DC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	paymentVoucher: { prefix: 'PV', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	selfInvoice: { prefix: 'SI', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	purchaseOrder: { prefix: 'PO', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	purchaseEntry: { prefix: 'PE', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	purchaseReturnNote: { prefix: 'PR', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	journal: { prefix: 'JV', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	stockAdjustment: { prefix: 'SA', separator: '/', includeFinancialYear: true, digits: 4, reset: 'fy' },
	stockCount: { prefix: 'SC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	openingStock: { prefix: 'OS', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	pettyExpense: { prefix: 'PC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	expenseClaim: { prefix: 'EC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	stockTransfer: { prefix: 'TR', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	payslip: { prefix: 'PS', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	expenseBill: { prefix: 'EB', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	govCorrection: { prefix: 'GC', separator: '/', includeFinancialYear: true, digits: 4, reset: 'fy' },
	stockOutNote: { prefix: 'SN', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	moneyReceipt: { prefix: 'MR', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	supplierPayment: { prefix: 'SP', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	commercialCreditNote: { prefix: 'CC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	commercialDebitNote: { prefix: 'CD', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
};

export const DocumentNumberingSettings = z.object({
	/** OD18 Final: `ST-YYMM-NNNNNN`. Still a setting, never locked (an order number is not a GST document). */
	order: OrderNumberFormat,
	parcel: OrderChildFormat,
	return: OrderChildFormat,
	paymentRequest: OrderChildFormat,
	/** A type added after the settings were saved takes its default series. */
	series: z.preprocess(
		(value) => ({ ...DEFAULT_SERIES, ...(value && typeof value === 'object' ? value : {}) }),
		z.record(NumberedDocumentType, SeriesFormat),
	),
	/** Types whose first number has been issued; their format can no longer change. */
	lockedTypes: z.array(NumberedDocumentType).default([]),
	/**
	 * Go-live (numbering review, 23 Dec 2026, N6): the Administrator's answer that the opening numbers are as they
	 * should be, either "every series starts at 1" or "the opening numbers saved are the last numbers the earlier
	 * system issued". Null until answered: the worklist's "Setup to finish" asks for it.
	 */
	openingConfirmed: z
		.object({
			answer: z.enum(['starts_at_one', 'opening_numbers']),
			by: z.string().nullable(),
			at: IsoDateTime,
		})
		.nullable()
		.default(null),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: z.string().nullable().default(null),
});
export type DocumentNumberingSettings = z.infer<typeof DocumentNumberingSettings>;

/** The brief's table, as accepted on 2026-11-20, with the owner's order number (OD18 Final). */
export const DEFAULT_DOCUMENT_NUMBERING: DocumentNumberingSettings = {
	order: { kind: 'yearMonthRandom', prefix: 'ST', separator: '-', randomDigits: 6 },
	parcel: { letter: 'P', separator: '/' },
	return: { letter: 'R', separator: '/' },
	paymentRequest: { letter: 'Q', separator: '/' },
	series: DEFAULT_SERIES,
	lockedTypes: [],
	openingConfirmed: null,
	revision: 0,
	updatedAt: null,
	updatedBy: null,
};

/** Why a format can't be saved. */
export const NumberFormatProblem = z.enum([
	'too_long_for_gst',
	'not_unique_without_separators',
	'locked_after_first_issue',
	'prefix_clash',
	/**
	 * GL-3: the count restarts each year and the number carries no year, so next year would print this year's numbers
	 * again. Our rule (the register keeps a printed number unique for ever); rule 46(b) only asks for the year.
	 */
	'repeats_each_year',
	/** B-24: the running order number would start at or below a number this format has already printed. */
	'order_start_below_issued',
]);
export type NumberFormatProblem = z.infer<typeof NumberFormatProblem>;

export const DocumentNumberingWrite = DocumentNumberingSettings.omit({
	lockedTypes: true,
	openingConfirmed: true,
	updatedAt: true,
	updatedBy: true,
});
export type DocumentNumberingWrite = z.infer<typeof DocumentNumberingWrite>;

/** One row of the numbering settings screen: the format, an example, and whether it is locked. */
export const DocumentNumberingRow = z.object({
	type: z.union([NumberedDocumentType, z.enum(['order', 'parcel', 'return', 'paymentRequest'])]),
	example: z.string(),
	resetsEachYear: z.boolean(),
	locked: z.boolean(),
	gst: z.boolean(),
	/** Who counts the series: the company as a whole, or each GST registration for itself (fixed by the type). */
	scope: z.enum(['company', 'gstRegistration']).default('company'),
});
export type DocumentNumberingRow = z.infer<typeof DocumentNumberingRow>;

/* ---------------------------------------------------------------------------------------------- */
/* The register of issued numbers, and opening numbers (numbering review, 23 Dec 2026)             */
/* ---------------------------------------------------------------------------------------------- */

/**
 * A series of the register: a document type, the order number when its format counts, or a paper invoice book, whose
 * leaves carry the numbers printed on them (`scope` is the book, `count` the leaf, and no counter of ours moves).
 */
export const NumberSeries = z.union([NumberedDocumentType, z.literal('order'), z.literal('paperBook')]);
export type NumberSeries = z.infer<typeof NumberSeries>;

/** One counter: the series, who counts it, and the year its count belongs to. */
export const NumberSeriesKey = z.object({
	series: NumberSeries,
	/** `company`, the id of the GST registration that issues the paper, or a paper invoice book's id. */
	scope: z.string().min(1).max(80),
	/** The year's name (`2026-27`, or `2026` for a year that starts in January); `all` for a count that never restarts. */
	year: z.string().regex(/^(all|\d{4}(-\d{2})?)$/),
});
export type NumberSeriesKey = z.infer<typeof NumberSeriesKey>;

/** The record a number was printed on, as its own module names it (`purchaseOrder`, `payment`, `transfer`). */
export const NumberHolder = z.object({ kind: z.string().min(1).max(40), id: z.string().min(1).max(120) });
export type NumberHolder = z.infer<typeof NumberHolder>;

/**
 * One line of the register of issued numbers (`issuedNumbers`): every number the system gives out is written here in
 * the same transaction as its counter, so a document that is refused or fails leaves no line and uses up no number.
 * One line per series, scope, year and count (the unique key in `once-per.ts`), and one per printed number of a
 * series and scope (the line's id), so no store that keeps a number has to guard the series by itself.
 */
export const IssuedNumber = NumberSeriesKey.extend({
	count: z.number().int().positive(),
	/** The number as printed. */
	number: z.string().min(1).max(40),
	/** The document's own date, which decided the year (India day); null on a line found by the release step. */
	day: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.nullable(),
	holder: NumberHolder.nullable(),
	/**
	 * The GSTR-1 whose table 13 lists a paper entered after its own month's was closed. Copied value, kept as issued on
	 * purpose: written with the line, in the paper's own transaction.
	 */
	reportedIn: PaperReturnMonth.optional(),
	issuedBy: z.string().nullable(),
	issuedAt: IsoDateTime,
	/** `issued`: written with its counter. `found`: written by the release step from a paper already numbered. */
	source: z.enum(['issued', 'found']),
});
export type IssuedNumber = z.infer<typeof IssuedNumber>;

/**
 * An opening number (go-live in the middle of a year): the last number another system issued in this series, scope
 * and year; ours is the next. Set with who and when, and corrected in either direction only until the series issues
 * its first number in that year; a series with none starts at 1.
 */
export const OpeningNumber = NumberSeriesKey.extend({
	series: NumberedDocumentType,
	lastNumber: z.number().int().positive(),
	note: z.string().max(300),
	setBy: z.string().nullable(),
	setAt: IsoDateTime,
});
export type OpeningNumber = z.infer<typeof OpeningNumber>;

export const OpeningNumberWrite = z.object({
	type: NumberedDocumentType,
	/** The registration that issues the paper; required for a registration series, left out for a company one. */
	gstRegistrationId: Id.nullable().default(null),
	/** The year the opening number is for, as its series names it (`2026-27`); `all` for a count that never restarts. */
	year: NumberSeriesKey.shape.year,
	/** The last number the other system issued: the count only, without prefix or year. */
	lastNumber: z.number().int().min(1).max(99_999_999),
	note: z.string().trim().max(300).default(''),
	/**
	 * To correct an opening number before the series issues its first number in that year: the number saved now, which
	 * this one replaces, higher or lower (lead's decision, 23 Dec 2026). After the first issue it can never change.
	 */
	replaces: z.number().int().min(1).nullable().default(null),
});
export type OpeningNumberWrite = z.infer<typeof OpeningNumberWrite>;

/** Why an opening number is refused. */
export const OpeningNumberProblem = z.enum([
	'registration_required',
	'registration_not_used',
	'registration_unknown',
	'opening_year_unknown',
	'opening_number_too_long',
	'opening_already_set',
	'series_already_issued',
]);
export type OpeningNumberProblem = z.infer<typeof OpeningNumberProblem>;

/** What the opening-number route answers: the saved opening number and the first number the series will print. */
export const OpeningNumberSaved = z.object({ opening: OpeningNumber, nextNumber: z.string() });
export type OpeningNumberSaved = z.infer<typeof OpeningNumberSaved>;

/* ---------------------------------------------------------------------------------------------- */
/* Settings › Document numbering: what the screen reads (numbering review, 23 Dec 2026, N6)          */
/* ---------------------------------------------------------------------------------------------- */

/** An opening number with the name of the person who set it. */
export const OpeningNumberView = OpeningNumber.extend({ setByName: z.string().nullable() });
export type OpeningNumberView = z.infer<typeof OpeningNumberView>;

/**
 * Where one series stands for one scope and year: the last number it issued there, the number its next paper would
 * get, and its opening number when one was set. One row per series, per GST registration for a series registrations
 * count, and per year an opening number may be set for (last year, this year and next year as the series names them).
 */
export const NumberSeriesStanding = z.object({
	type: NumberedDocumentType,
	/** The registration that counts it; null for a series the company counts (and for a company with no registration). */
	gstRegistrationId: Id.nullable(),
	year: NumberSeriesKey.shape.year,
	/** The year a paper dated today is numbered in. */
	current: z.boolean(),
	lastNumber: z.string().nullable(),
	lastIssuedAt: IsoDateTime.nullable(),
	nextNumber: z.string(),
	opening: OpeningNumberView.nullable(),
	/** The series has issued a number in this year: its opening number can no longer be set or corrected. */
	started: z.boolean(),
});
export type NumberSeriesStanding = z.infer<typeof NumberSeriesStanding>;

/** What Settings › Document numbering shows. */
export const DocumentNumberingView = z.object({
	settings: DocumentNumberingSettings,
	rows: z.array(DocumentNumberingRow),
	openingNumbers: z.array(OpeningNumber),
	standings: z.array(NumberSeriesStanding),
	/** The company's GST registrations, for the series each one counts for itself. */
	registrations: z.array(z.object({ id: Id, gstin: z.string(), stateCode: z.string() })),
	/** The reader holds the Administrator role: only it sets opening numbers and answers the go-live question. */
	administrator: z.boolean(),
	/** The go-live answer with the name of the person who gave it; null until answered. */
	openingConfirmed: z
		.object({
			answer: z.enum(['starts_at_one', 'opening_numbers']),
			by: z.string().nullable(),
			byName: z.string().nullable(),
			at: IsoDateTime,
		})
		.nullable(),
});
export type DocumentNumberingView = z.infer<typeof DocumentNumberingView>;

/**
 * The go-live answer: every series starts at 1, or the opening numbers saved are right. `revision` is the settings'
 * revision the Administrator read, so two answers at once cannot both be saved.
 */
export const NumberingGoLiveConfirm = z.object({
	answer: z.enum(['starts_at_one', 'opening_numbers']),
	revision: z.number().int().nonnegative(),
});
export type NumberingGoLiveConfirm = z.infer<typeof NumberingGoLiveConfirm>;

/** A format as it is being typed, to be shown as it would print and checked by the server's own rules. Saves nothing. */
export const SeriesFormatPreview = z.object({ type: NumberedDocumentType, format: SeriesFormat });
export type SeriesFormatPreview = z.infer<typeof SeriesFormatPreview>;

/** The first number the format would print this year, and why it could not be saved (none: it could). */
export const SeriesFormatPreviewResult = z.object({ example: z.string(), problems: z.array(NumberFormatProblem) });
export type SeriesFormatPreviewResult = z.infer<typeof SeriesFormatPreviewResult>;

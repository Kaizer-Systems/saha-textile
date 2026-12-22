import { z } from 'zod';

import { IsoDateTime } from './common';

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
]);
export type NumberedDocumentType = z.infer<typeof NumberedDocumentType>;

/** Documents numbered under GST rules (Rule 46 and the rules naming each voucher). */
export const GST_DOCUMENT_TYPES: readonly NumberedDocumentType[] = [
	'taxInvoice',
	'creditNote',
	'debitNote',
	'receipt',
	'refundVoucher',
	'deliveryChallan',
	'paymentVoucher',
	'selfInvoice',
];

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

/** The series as accepted on 2026-11-20; petty cash (PC) and expense claims (EC) added with cash, 2026-11-24. */
export const DEFAULT_SERIES: Record<NumberedDocumentType, z.infer<typeof SeriesFormat>> = {
	taxInvoice: { prefix: 'TI', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	creditNote: { prefix: 'CN', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	debitNote: { prefix: 'DN', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	receipt: { prefix: 'RC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	refundVoucher: { prefix: 'RF', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	deliveryChallan: { prefix: 'DC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	paymentVoucher: { prefix: 'PV', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	selfInvoice: { prefix: 'SI', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	purchaseOrder: { prefix: 'PO', separator: '/', includeFinancialYear: true, digits: 4, reset: 'fy' },
	purchaseEntry: { prefix: 'PE', separator: '/', includeFinancialYear: true, digits: 5, reset: 'fy' },
	purchaseReturnNote: { prefix: 'PR', separator: '/', includeFinancialYear: true, digits: 4, reset: 'fy' },
	journal: { prefix: 'JV', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	stockAdjustment: { prefix: 'SA', separator: '/', includeFinancialYear: true, digits: 4, reset: 'fy' },
	stockCount: { prefix: 'SC', separator: '/', includeFinancialYear: true, digits: 3, reset: 'fy' },
	openingStock: { prefix: 'OS', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	pettyExpense: { prefix: 'PC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	expenseClaim: { prefix: 'EC', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	stockTransfer: { prefix: 'TR', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	payslip: { prefix: 'PS', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	expenseBill: { prefix: 'EB', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
	govCorrection: { prefix: 'GC', separator: '/', includeFinancialYear: true, digits: 4, reset: 'fy' },
	stockOutNote: { prefix: 'SN', separator: '/', includeFinancialYear: true, digits: 6, reset: 'fy' },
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
]);
export type NumberFormatProblem = z.infer<typeof NumberFormatProblem>;

export const DocumentNumberingWrite = DocumentNumberingSettings.omit({
	lockedTypes: true,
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
});
export type DocumentNumberingRow = z.infer<typeof DocumentNumberingRow>;

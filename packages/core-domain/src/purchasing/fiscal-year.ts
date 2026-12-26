/**
 * Indian financial years and document numbers (P7; CA: consecutive, unique in the financial year,
 * at most 16 characters, reset on 1 April, a cancelled number never reused).
 */

import { addDays } from '../days/days';

export { addDays, daysBetween, istDay, istDayBounds } from '../days/days';

/**
 * `2026-27` for any day from 1 April 2026 to 31 March 2027.
 *
 * Document numbers no longer read this (numbering review, 23 Dec 2026): a number's year comes from data, GST's
 * financial year from the rule set RS-YEARS (`gstYearOf`) and the books year from the company's own setting
 * (`financialYearOfDay`), chosen per paper type by `seriesYearOf` in `orders/numbering.ts`. The callers left are the
 * books' year records; each is to move to `financialYearOfDay` with the company's month in its own area.
 */
export function fiscalYearOf(day: string): string {
	const [yearText, monthText] = day.split('-');
	const year = Number(yearText);
	const month = Number(monthText);
	const start = month >= 4 ? year : year - 1;
	return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** A financial year: its first and last day, and the name it goes by. */
export interface FinancialYearBounds {
	/** The first day, `YYYY-MM-DD`. */
	from: string;
	/** The last day. */
	to: string;
	/** `2026-27` for a year across two calendar years, `2026` for one that starts in January. */
	label: string;
}

/**
 * The financial year a day falls in, for a year that starts on the 1st of `startMonth` (1–12). The month is the
 * company's own setting (Settings › Company, "Financial year starts in"), so none is assumed here. MC-03 (CGST rule
 * 46(b)): a supplier's bill number has to be unique only within such a year.
 */
export function financialYearOfDay(day: string, startMonth: number): FinancialYearBounds {
	const year = Number(day.slice(0, 4));
	const start = Number(day.slice(5, 7)) >= startMonth ? year : year - 1;
	const month = String(startMonth).padStart(2, '0');
	return {
		from: `${start}-${month}-01`,
		to: addDays(`${start + 1}-${month}-01`, -1),
		label: startMonth === 1 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`,
	};
}

/** The short form printed in numbers: `26-27`. */
export function shortFiscalYear(fiscalYear: string): string {
	const [start, end] = fiscalYear.split('-');
	// split always gives a first part, even for text with no dash.
	return `${(start as string).slice(2)}-${end ?? ''}`;
}

/**
 * Fills a number format: `{fy}` → `26-27`, `{seqN}` → the sequence padded to N digits.
 * `PE/{fy}/{seq6}` with sequence 14 in 2026-27 → `PE/26-27/000014`.
 *
 * No longer used to issue a number (numbering review, 23 Dec 2026): purchase papers are numbered by the one allocator
 * from Settings › Document numbering's series. Kept for the purchase settings' saved formats (end-of-project clean-up).
 */
export function formatDocumentNumber(format: string, fiscalYear: string, sequence: number): string {
	return format
		.replace('{fy}', shortFiscalYear(fiscalYear))
		.replace(/\{seq(\d)\}/, (_, digits: string) => String(sequence).padStart(Number(digits), '0'));
}

/** Rule 46: a GST document number is at most 16 characters. */
export const MAX_DOCUMENT_NUMBER_LENGTH = 16;

/** Whether a format can ever produce a number over 16 characters (checked with a 6-digit year). */
export function numberFormatProblem(format: string): 'missing_sequence' | 'too_long' | null {
	if (!/\{seq\d\}/.test(format)) return 'missing_sequence';
	if (formatDocumentNumber(format, '2099-00', 999_999).length > MAX_DOCUMENT_NUMBER_LENGTH) return 'too_long';
	return null;
}

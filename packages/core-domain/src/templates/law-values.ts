import type { BusinessKind, DocumentFieldRule, TaxRuleEntry, YearEndWindow } from '@saha-textile/contracts';

import { entriesInForce, entryInForce } from './rule-lookup';

/**
 * Readers of dated law values (owner lock 12 Dec 2026: "no hard coding … a law change must be a data change"). Each
 * takes entries a caller read from the API (`ruleSetEntries`, `rulesOn`) and the DOCUMENT's own date; none of them knows
 * a figure, a day or a section.
 */

const lastDayOf = (year: number, monthIndex: number) => new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

/**
 * A `due` counted from the end of the document's financial year (s.16(4), s.34(2)): the entry's `day` (or the month's
 * last day, if shorter) of the month `monthsAfter` months after the year's last month. The year starts in
 * `yearStartMonth`, which the caller reads from the law years rule set (RS-YEARS); none is assumed here. Null when the
 * entry has no `due`.
 */
export function yearEndLimitDay(
	entry: Pick<TaxRuleEntry, 'due'>,
	documentDay: string,
	yearStartMonth: number,
): string | null {
	if (!entry.due) return null;
	const [year, month] = documentDay.split('-').map(Number) as [number, number];
	const startYear = month >= yearStartMonth ? year : year - 1;
	// The year's last month is the month before its first, a year on (March for an April year).
	const lastMonthIndex = yearStartMonth - 2 + 12;
	const at = new Date(Date.UTC(startYear, lastMonthIndex + entry.due.monthsAfter, 1));
	const day = Math.min(entry.due.day, lastDayOf(at.getUTCFullYear(), at.getUTCMonth()));
	return `${at.toISOString().slice(0, 7)}-${String(day).padStart(2, '0')}`;
}

/** The day an entry's `days` after a day ends (rule 37: a bill's date plus 180 days), or null without `days`. */
export function daysAfter(entry: Pick<TaxRuleEntry, 'days'>, day: string): string | null {
	if (!entry.days) return null;
	return new Date(Date.parse(`${day}T00:00:00Z`) + entry.days * 86_400_000).toISOString().slice(0, 10);
}

/** A window entry's window (RS-STOCK's `count_window`), or null without one. */
export function countWindowFrom(entry: Pick<TaxRuleEntry, 'window'>): YearEndWindow | null {
	return entry.window ? { ...entry.window } : null;
}

/** The figures CARO's applicability reads for a financial year (para 1(2)), from the year's books. */
export interface CaroFacts {
	kind: BusinessKind;
	/** The financial year's last day: the limits in force on it apply. */
	yearEnd: string;
	paidUpCapitalINR: number;
	/** Paid-up capital plus reserves and surplus on the balance sheet day. */
	paidUpAndReservesINR: number;
	/** The most borrowed from banks and financial institutions at any time in the year. */
	borrowingsMaxINR: number;
	/** Total revenue as Schedule III discloses it (with discontinuing operations). */
	revenueINR: number;
	/** The turnover the small-company test reads (the preceding year's, s.2(85)). */
	smallCompanyTurnoverINR: number;
}

/** Why CARO applies to a year, or why not (RS-CARO keys). */
export type CaroBasis = 'not_a_company' | 'excluded_kind' | 'small_company' | 'private_within_limits' | 'applies';

/**
 * Whether CARO 2020 applies to a company's year, read from RS-CARO's entries in force on the year's last day. A kind
 * whose effects say CARO may not apply is never asked (`caroMayApply`); the OPC exclusion and every limit are data.
 */
export function caroApplies(
	entries: readonly TaxRuleEntry[],
	facts: CaroFacts,
	caroMayApply: boolean,
): { applies: boolean; basis: CaroBasis } {
	if (!caroMayApply) return { applies: false, basis: 'not_a_company' };
	const scope = { kind: facts.kind };
	const limit = (key: string) => entryInForce(entries, key, facts.yearEnd, scope)?.limitINR ?? null;
	const within = (key: string, figure: number) => {
		const value = limit(key);
		return value !== null && figure <= value;
	};
	if (entryInForce(entries, 'caro_not_applicable', facts.yearEnd, scope))
		return { applies: false, basis: 'excluded_kind' };
	if (
		within('small_company_paid_up', facts.paidUpCapitalINR) &&
		within('small_company_turnover', facts.smallCompanyTurnoverINR)
	)
		return { applies: false, basis: 'small_company' };
	if (
		within('caro_private_paid_up_reserves', facts.paidUpAndReservesINR) &&
		within('caro_private_borrowings', facts.borrowingsMaxINR) &&
		within('caro_private_revenue', facts.revenueINR)
	)
		return { applies: false, basis: 'private_within_limits' };
	return { applies: true, basis: 'applies' };
}

/**
 * The GST rate for an HSN code and a unit's price on a day of supply, from RS-HSN-RATES: the longest HSN prefix with
 * an entry in force, then the band the price falls in (above `aboveINR`, up to and including `upToINR`). Null when no
 * entry covers the code or the price, or the code is not 4, 6 or 8 digits.
 */
export function hsnRateOn(
	entries: readonly TaxRuleEntry[],
	hsn: string | null | undefined,
	unitPriceINR: number,
	day: string,
): number | null {
	const code = hsn ?? '';
	if (!/^\d{4}(\d{2}){0,2}$/.test(code)) return null;
	const matching = entriesInForce(entries, day).filter((entry) => entry.code && code.startsWith(entry.code));
	const longest = Math.max(0, ...matching.map((entry) => entry.code.length));
	const fits = matching
		.filter((entry) => entry.code.length === longest)
		.find((entry) => {
			const above = entry.hsnRate?.aboveINR ?? null;
			const upTo = entry.hsnRate?.upToINR ?? null;
			return (above === null || unitPriceINR > above) && (upTo === null || unitPriceINR <= upTo);
		});
	return fits ? fits.ratePercent : null;
}

/** The lines a family of documents must print or may offer on a day (RS-DOC-FIELDS). */
export function documentFieldsOn(
	entries: readonly TaxRuleEntry[],
	documents: DocumentFieldRule['documents'],
	day: string,
): Pick<DocumentFieldRule, 'line' | 'print'>[] {
	return entriesInForce(entries, day).flatMap((entry) =>
		entry.field && entry.field.documents === documents
			? [{ line: entry.field.line, print: entry.field.print }]
			: [],
	);
}

/** A law's year a day falls in: its first and last day and its label (`2025-26`), for a year starting in `month`. */
export function yearFrom(day: string, month: number): { label: string; from: string; to: string } {
	const [year, dayMonth] = day.split('-').map(Number) as [number, number];
	const start = dayMonth >= month ? year : year - 1;
	const mm = String(month).padStart(2, '0');
	const end = new Date(Date.UTC(start + 1, month - 1, 0)).toISOString().slice(0, 10);
	const label = month === 1 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
	return { label, from: `${start}-${mm}-01`, to: end };
}

/** The year a law key's entry (RS-YEARS) counts a day in, or null with no entry in force. */
export function lawYearOf(
	entries: readonly TaxRuleEntry[],
	key: string,
	day: string,
): { label: string; from: string; to: string } | null {
	const month = entryInForce(entries, key, day)?.month;
	return month ? yearFrom(day, month) : null;
}

/** Income tax's year (previous year, then tax year) a day falls in: TDS, payroll, Form 16, the turnover tests. */
export const incomeTaxYearOf = (entries: readonly TaxRuleEntry[], day: string) =>
	lawYearOf(entries, 'income_tax_year_start', day);

/** GST's financial year a day falls in: s.16(4), s.34(2), GSTR-9, turnover checks, rule 46(b), GST number series. */
export const gstYearOf = (entries: readonly TaxRuleEntry[], day: string) =>
	lawYearOf(entries, 'gst_financial_year_start', day);

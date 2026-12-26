import type { GstRegistration, TaxRuleEntry } from '@saha-textile/contracts';

import { termsOn } from '../company/company-rules';

import { daysAfter, yearEndLimitDay } from '../templates/law-values';
import { entriesInForce, entryInForce } from '../templates/rule-lookup';
import { financialYear } from './gst-calendar';
import { monthEnd, monthPlus } from '../days/days';

/**
 * GST's law values as dated rule data (owner lock 12 Dec 2026: no law value in code). They are the RS-GST rule set's
 * entries (builder K, `lawValues`), each with the dates the law was in force and its source; every reader here takes the
 * entries the API read and the date the LAW tests — the supplier's invoice date for s.16(4) and rule 37, the original
 * invoice's date for s.34(2), the time of supply for a rate — and knows no figure, day or heading of its own. A change in
 * law is a new entry, never a change here.
 */

/** The rule set's code. */
export const GST_LAW_SET = 'RS-GST';
/**
 * The rule set the GST financial year comes from (`gst_financial_year_start`). Readers here take RS-GST's and RS-YEARS'
 * entries together (their keys never meet).
 */
export const GST_YEAR_SET = 'RS-YEARS';
/**
 * The rule set that says which numbered paper GSTR-1 table 13 lists in which row (`gstr1_documents_issued`, read with
 * `documentsIssued`).
 */
export const DOCUMENTS_ISSUED_SET = 'RS-GSTR1-DOCS';
/**
 * The rule set of what the GST returns read of the form and the portal: table 4(B)'s row for each reason credit is taken
 * back, what the portal allows for a supplier's note, and which day puts reverse-charge tax in a return.
 */
export const GST_RETURNS_SET = 'RS-GST-RETURNS';
/** The rule set of GST rates by HSN (or SAC) and price band (`gst_rate_by_hsn`, read with `hsnRateOn`). */
export const HSN_RATE_SET = 'RS-HSN-RATES';

/** How a GSTIN files GSTR-3B: each month, or each quarter under QRMP. */
export type ReturnScheme = 'monthly' | 'qrmp';
const isQuarterEnd = (month: string) => Number(month.slice(5, 7)) % 3 === 0;
/** A limit, or the annual return's filing day when that came first. */
const earlier = (limit: string, annualFiledOn: string | null): string =>
	annualFiledOn && annualFiledOn < limit ? annualFiledOn : limit;

/** The month the GST financial year starts in, by RS-YEARS on a day, or null with no entry in force. */
const yearStartMonth = (day: string, entries: readonly TaxRuleEntry[]): number | null =>
	entryInForce(entries, 'gst_financial_year_start', day)?.month ?? null;

/** A `due` counted from the end of the document's GST financial year, or null without the entry or the year. */
function afterGstYear(key: string, day: string, entries: readonly TaxRuleEntry[]): string | null {
	const entry = entryInForce(entries, key, day);
	const start = yearStartMonth(day, entries);
	return entry && start ? yearEndLimitDay(entry, day, start) : null;
}

/** s.16(4): the day by which credit on a bill of `billDate` must be claimed, or null when no entry is in force. */
export function itcClaimDeadline(billDate: string, entries: readonly TaxRuleEntry[]): string | null {
	return afterGstYear('itc_claim_deadline', billDate, entries);
}

/**
 * The day credit on a bill can last be claimed: s.16(4)'s day, or the day the annual return (GSTR-9) of the bill's
 * financial year was filed, if earlier. Null when no entry is in force (no limit is known).
 */
export function itcClaimEndsOn(
	billDate: string,
	entries: readonly TaxRuleEntry[],
	annualFiledOn: string | null = null,
): string | null {
	const deadline = itcClaimDeadline(billDate, entries);
	return deadline ? earlier(deadline, annualFiledOn) : null;
}

/** How a GSTIN files GSTR-3B for a month: QRMP when its terms on the month's first day say so, else monthly. */
export function schemeOn(registration: Pick<GstRegistration, 'terms'> | null, month: string): ReturnScheme {
	return registration && termsOn(registration, `${month}-01`)?.scheme === 'qrmp' ? 'qrmp' : 'monthly';
}

/**
 * The annual returns (GSTR-9) a GSTIN recorded as filed, by financial year (`2025-26`) → the day filed. A GSTR-9 is
 * recorded under its year's last month.
 */
export function annualFiledOn(
	filings: readonly { gstRegistrationId: string; returnType: string; month: string; filedOn: string }[],
	gstRegistrationId: string,
	entries: readonly TaxRuleEntry[],
): Map<string, string> {
	return new Map(
		filings
			.filter((f) => f.gstRegistrationId === gstRegistrationId && f.returnType === 'GSTR-9')
			.flatMap((f) => {
				const year = financialYear(f.month, entries);
				return year ? [[year.label, f.filedOn] as const] : [];
			}),
	);
}

/** s.16(4) for a bill of a GSTIN: its claim's last day, the GSTIN's GSTR-9 of the bill's year counted (null: none). */
export function billClaimEndsOn(
	billDate: string,
	entries: readonly TaxRuleEntry[],
	annual: ReadonlyMap<string, string>,
): string | null {
	const year = financialYear(billDate.slice(0, 7), entries);
	return itcClaimEndsOn(billDate, entries, (year && annual.get(year.label)) ?? null);
}

/** The return period a month's 2B is claimed in: the month itself, or under QRMP its quarter (named by its last month). */
export function claimPeriodOf(month: string, scheme: ReturnScheme): string {
	if (scheme === 'monthly') return month;
	let period = month;
	while (!isQuarterEnd(period)) period = monthPlus(period, 1);
	return period;
}

/**
 * The last return period whose GSTR-3B can still claim credit that ends on `endsOn` (audit 2 C-07): a return is filed
 * only once its period is over, so the last period that ended before that day — for a monthly filer the month before
 * (October for 30 November), under QRMP the last quarter that ended before it (July–September).
 */
export function lastClaimPeriod(endsOn: string, scheme: ReturnScheme): string {
	let period = monthPlus(endsOn.slice(0, 7), -1);
	if (scheme === 'qrmp') while (!isQuarterEnd(period)) period = monthPlus(period, -1);
	return period;
}

/** Whether a month's return may still claim a bill whose credit ends on `endsOn` (null: no limit known). */
export function claimableIn(month: string, scheme: ReturnScheme, endsOn: string | null): boolean {
	return endsOn === null || claimPeriodOf(month, scheme) <= lastClaimPeriod(endsOn, scheme);
}

/**
 * The first day of the oldest financial year whose bills may still be claimed on `day` (s.16(4)): how far back the 2B
 * match, rule 37 and the year's books credit read. At least the day's own year.
 */
export function oldestOpenYearStart(day: string, entries: readonly TaxRuleEntry[]): string {
	let year = financialYear(day.slice(0, 7), entries);
	if (!year) return day;
	for (;;) {
		const before = financialYear(monthPlus(year.firstMonth, -1), entries);
		const deadline = before ? itcClaimDeadline(monthEnd(before.lastMonth), entries) : null;
		if (!before || !deadline || deadline < day) break;
		year = before;
	}
	return `${year.firstMonth}-01`;
}

/**
 * s.34(2): the last day a credit note on an invoice of `invoiceDate` may be declared — the entry's day after the
 * invoice's financial year, or the annual return's filing day, if earlier. Null when no entry is in force.
 */
export function creditNoteDeadline(
	invoiceDate: string,
	entries: readonly TaxRuleEntry[],
	annualFiledOn: string | null = null,
): string | null {
	const deadline = afterGstYear('credit_note_deadline', invoiceDate, entries);
	return deadline ? earlier(deadline, annualFiledOn) : null;
}

/**
 * The last day a sale left out of a filed return can still go into a later one: s.37(3) for GSTR-1
 * (`sales_correction_deadline`), s.39(9) for the return its tax is paid with (`return_correction_deadline`). By the
 * sale's own GST year; the GSTIN's annual return of that year ends it earlier (`annualFiledOn`). Null when no entry is in
 * force.
 */
export function correctionEndsOn(
	key: 'sales_correction_deadline' | 'return_correction_deadline',
	day: string,
	entries: readonly TaxRuleEntry[],
	annual: ReadonlyMap<string, string>,
): string | null {
	const deadline = afterGstYear(key, day, entries);
	const year = financialYear(day.slice(0, 7), entries);
	const annualFiled = (year && annual.get(year.label)) ?? null;
	return deadline ? earlier(deadline, annualFiled) : null;
}

/** Rule 37: the day a bill's unpaid limit ends (its date plus the entry's days), or null when no entry is in force. */
export function unpaidLimitDay(billDate: string, entries: readonly TaxRuleEntry[]): string | null {
	const entry = entryInForce(entries, 'itc_unpaid_days', billDate);
	return entry ? daysAfter(entry, billDate) : null;
}

/** Whether goods of an HSN code were outside GST on a day: an entry in force whose heading the code starts with. */
export function nonGstOn(code: string, day: string, entries: readonly TaxRuleEntry[]): boolean {
	return entriesInForce(entries, day).some(
		(entry) => entry.key === 'non_gst_goods' && !!entry.code && code.startsWith(entry.code),
	);
}

/** The GST rates a bill of a day can carry, lowest first; with no day, every rate the set lists. */
export function gstRatesOn(day: string | null, entries: readonly TaxRuleEntry[]): number[] {
	const rates = (day ? entriesInForce(entries, day) : entries)
		.filter((entry) => entry.key === 'gst_rate')
		.map((entry) => entry.ratePercent);
	return [...new Set(rates)].sort((a, b) => a - b);
}

/**
 * A bill line's GST rate that RS-GST does not put in force on the supplier's invoice date (their time of supply):
 * the rate, the day and the rates that would work; null when the rate is in force. Shared by purchase entries and
 * expense bills, so each refuses such a line with the same words (owner lock item 4, coordinator's choice c).
 */
export function rateNotInForce(
	ratePercent: number,
	day: string,
	entries: readonly TaxRuleEntry[],
): { rate: number; day: string; inForce: number[] } | null {
	const inForce = gstRatesOn(day, entries);
	return inForce.includes(ratePercent) ? null : { rate: ratePercent, day, inForce };
}

/** The refusal's English sentence for a rate not in force (`gst_rate_not_in_force`). */
export function rateNotInForceWords(problem: { rate: number; day: string; inForce: readonly number[] }): string {
	return `${problem.rate}% isn't a GST rate on ${problem.day}. Rates in force that day: ${problem.inForce.map((r) => `${r}%`).join(', ') || 'none'}.`;
}

/** A rupee limit of the set in force on a day (`b2cl_invoice_limit`, `iff_month_limit`), or null. */
export function gstLimitINR(key: string, day: string, entries: readonly TaxRuleEntry[]): number | null {
	return entryInForce(entries, key, day)?.limitINR ?? null;
}

/** A percentage of the set in force on a day (`pmt06_fixed_sum_percent`, `interest_wrong_itc`…), or null. */
export function gstPercent(key: string, day: string, entries: readonly TaxRuleEntry[]): number | null {
	return entryInForce(entries, key, day)?.ratePercent ?? null;
}

import type {
	DocumentNumberingSettings,
	NumberedDocumentType,
	NumberFormatProblem,
	NumberSeriesKey,
	OpeningNumberProblem,
	OrderChildFormat,
	OrderNumberFormat,
	SeriesFormat,
	TaxRuleEntry,
} from '@saha-textile/contracts';

import { financialYearOfDay } from '../purchasing/fiscal-year';
import { gstYearOf } from '../templates/law-values';

/**
 * `DocumentNumberingPolicy` (`DEC-NUMBERING`; table accepted 2026-11-20 except the order row; the one allocator and
 * the register of issued numbers, numbering review of 23 Dec 2026).
 *
 * Pure: renders numbers from a format, says which counter a document takes (its series, who counts it and which
 * year), checks formats and opening numbers when they are set, and gives the forms an SMS and a search use. Counters
 * and the register live behind `NumberAllocatorPort` and are written inside the posting transaction, so drafts and
 * failed saves never use a number up. Numbers belong to the business and the law; a message provider's limits are
 * handled by the message form, never by the format.
 */

/** Rule 46. */
const GST_MAX = 16;
const GST_TYPES: ReadonlySet<NumberedDocumentType> = new Set([
	'taxInvoice',
	'creditNote',
	'debitNote',
	'receipt',
	'refundVoucher',
	'deliveryChallan',
	'paymentVoucher',
	'selfInvoice',
]);

export const isGstDocument = (type: NumberedDocumentType): boolean => GST_TYPES.has(type);

/**
 * The series each GST registration counts for itself (numbering review, 23 Dec 2026); every other series the company
 * counts as a whole. Fixed here per document type and never chosen by a caller, so a paper of a registration series
 * cannot be numbered without saying which registration issues it. Receipts, refund vouchers, payment vouchers and
 * self-invoices count for the company until they are split from the ordinary money papers (chunk N4).
 */
export const REGISTRATION_SERIES = [
	'taxInvoice',
	'creditNote',
	'debitNote',
	'deliveryChallan',
] as const satisfies readonly NumberedDocumentType[];
export type RegistrationSeriesType = (typeof REGISTRATION_SERIES)[number];

/** Who counts a series: each GST registration for itself, or the company as a whole. */
export const seriesScopeKind = (type: NumberedDocumentType): 'company' | 'gstRegistration' =>
	(REGISTRATION_SERIES as readonly NumberedDocumentType[]).includes(type) ? 'gstRegistration' : 'company';

/** The scope of a series the company counts as a whole, as the register and the counters name it. */
export const COMPANY_NUMBER_SCOPE = 'company';

/**
 * `26-27` from `2026-27`; `26` from `2026`, the name of a year that starts in January (a books year only: GST's
 * year comes from its rule data).
 */
const shortYear = (year: string): string => {
	const [start, end] = year.split('-');
	// split always gives a first part, even for text with no dash.
	const short = (start as string).slice(2);
	return end ? `${short}-${end}` : short;
};

/** What decides the year a paper is numbered in: both come from data, never from a month written here. */
export interface NumberingYears {
	/** RS-YEARS' entries as the company has them installed (`gst_financial_year_start`). */
	gstYears: readonly TaxRuleEntry[];
	/** The month the company's books year starts in (Settings › Company, "Financial year starts in"). */
	booksStartMonth: number;
}

/**
 * The name of the year a paper of this type is numbered in, by its own date (India day): GST's financial year for a
 * GST paper, the company's books year for every other. Null when no GST year is in force on that day (a date before
 * GST): the caller refuses the number rather than guess a year.
 */
export function seriesYearOf(type: NumberedDocumentType, day: string, years: NumberingYears): string | null {
	if (isGstDocument(type)) return gstYearOf(years.gstYears, day)?.label ?? null;
	return financialYearOfDay(day, years.booksStartMonth).label;
}

/** The year an order number that counts is numbered in: an order is not a GST paper, so the company's books year. */
export function orderYearOf(day: string, years: NumberingYears): string {
	return financialYearOfDay(day, years.booksStartMonth).label;
}

/**
 * The scope a paper is counted in. A registration series takes the id of the registration that issues it; null there
 * means the company has no GST registration at all, and the series then counts for the company. A company series
 * never takes a registration.
 */
export function seriesScope(type: NumberedDocumentType, gstRegistrationId: string | null): string {
	return seriesScopeKind(type) === 'gstRegistration' && gstRegistrationId ? gstRegistrationId : COMPANY_NUMBER_SCOPE;
}

/** The counter a paper takes: its series, its scope, and its year (or `all` for a count that never restarts). */
export function seriesKey(
	type: NumberedDocumentType,
	format: Pick<SeriesFormat, 'reset'>,
	scope: string,
	year: string,
): NumberSeriesKey {
	return { series: type, scope, year: format.reset === 'fy' ? year : 'all' };
}

/** `TI/26-27/000123`. */
export function renderSeriesNumber(format: SeriesFormat, financialYear: string, sequence: number): string {
	const count = String(sequence).padStart(format.digits, '0');
	const parts = format.includeFinancialYear
		? [format.prefix, shortYear(financialYear), count]
		: [format.prefix, count];
	return parts.join(format.separator);
}

/** Whether a count still fits the digits of its format (a count past them would print a longer number). */
export const countFits = (format: Pick<SeriesFormat, 'digits'>, count: number): boolean =>
	String(count).length <= format.digits;

/**
 * A printed series number read back: its prefix, the year as printed (`26-27`, or null with none) and its count. Null
 * for text that is not a series number (a number typed by hand, an imported one). The release step that fills the
 * register from papers already numbered reads them with it.
 */
export function parseSeriesNumber(number: string): { prefix: string; year: string | null; count: number } | null {
	const parts = number.includes('/') ? number.split('/') : number.split('-');
	const [prefix, ...rest] = parts;
	const digits = rest.pop();
	if (!prefix || !/^[A-Z][A-Z0-9]{0,5}$/.test(prefix) || !digits || !/^\d+$/.test(digits)) return null;
	const year = rest.join('-');
	if (year && !/^\d{2}(-\d{2})?$/.test(year)) return null;
	const count = Number(digits);
	return count > 0 ? { prefix, year: year || null, count } : null;
}

/**
 * The full name of a year printed short in a number (`26-27` → `2026-27`), taking the century from the paper's own
 * date: a number carries only two digits of its year.
 */
export function yearNamedBy(printed: string, day: string): string {
	return `${day.slice(0, 2)}${printed}`;
}

/** Letters and digits only, upper case: the form an SMS variable carries (MSG91 #alphanumeric#). */
export function messageForm(number: string): string {
	return number.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

/** What search compares: the message form, so `ST-48213-90761` and `4821390761` both find the order. */
export function normalizeForSearch(text: string): string {
	return messageForm(text);
}

/**
 * Problems with a series format. GST documents must fit 16 characters at the largest count and a
 * long financial year; every series must stay unique once separators are stripped (no two prefixes
 * where one plus digits could equal the other, the order number's prefix included); a count that restarts each year
 * must carry the year (GL-3: it would print last year's numbers again); a format that has issued a number is locked.
 */
export function seriesFormatProblems(
	type: NumberedDocumentType,
	format: SeriesFormat,
	settings: DocumentNumberingSettings,
	current: SeriesFormat | null,
): NumberFormatProblem[] {
	const problems: NumberFormatProblem[] = [];
	const locked = settings.lockedTypes.includes(type);
	if (locked && current && JSON.stringify(current) !== JSON.stringify(format)) {
		problems.push('locked_after_first_issue');
	}
	const longest = renderSeriesNumber(format, '2099-00', 10 ** format.digits - 1);
	if (isGstDocument(type) && longest.length > GST_MAX) problems.push('too_long_for_gst');
	// A series locked on such a format before this rule cannot change here; it is listed for the owner instead.
	if (!locked && format.reset === 'fy' && !format.includeFinancialYear) problems.push('repeats_each_year');
	const others = [
		...Object.entries(settings.series)
			.filter(([other]) => other !== type)
			.map(([, otherFormat]) => otherFormat.prefix),
		settings.order.prefix,
	];
	if (others.includes(format.prefix)) problems.push('prefix_clash');
	// With separators stripped (the SMS form), `TI` + `2627…` must never read as another prefix's number.
	else if (others.some((prefix) => prefix.startsWith(format.prefix) || format.prefix.startsWith(prefix))) {
		problems.push('not_unique_without_separators');
	}
	return problems;
}

/**
 * B-24: problems with a running order number's start. The first number the new format would print (`next` is the
 * count the order counter gives next) must be above the highest number ever printed after the same prefix
 * (`highestPrinted`, from the register; null when none), not merely unused: a start moved back by a thousand would
 * otherwise pass today and repeat a number a thousand orders later.
 */
export function orderFormatProblems(
	format: OrderNumberFormat,
	next: number,
	highestPrinted: number | null,
): NumberFormatProblem[] {
	if (format.kind !== 'runningNumber' || highestPrinted === null) return [];
	return format.start - 1 + next > highestPrinted ? [] : ['order_start_below_issued'];
}

/**
 * The years an opening number may be set for, as this series names them: last year, this year and next year by the
 * series' own year rule (a paper dated in March can still be made in April); just `all` for a count that never restarts.
 */
export function seriesYearsOpen(
	type: NumberedDocumentType,
	format: Pick<SeriesFormat, 'reset'>,
	today: string,
	years: NumberingYears,
): string[] {
	if (format.reset === 'never') return ['all'];
	const sameDayIn = (shift: number): string => `${Number(today.slice(0, 4)) + shift}${today.slice(4)}`;
	return [sameDayIn(-1), today, sameDayIn(1)].flatMap((day) => seriesYearOf(type, day, years) ?? []);
}

/** What is known of a series when an opening number is asked for. */
export interface OpeningNumberFacts {
	type: NumberedDocumentType;
	format: SeriesFormat;
	/** The registration named in the request, or null. */
	gstRegistrationId: string | null;
	/** Whether that registration is one of the company's. */
	registrationKnown: boolean;
	/** The year named in the request. */
	year: string;
	/** The names of last year, this year and next year for this series (or just `all` for a count that never restarts). */
	yearsOpen: readonly string[];
	/** The last number the other system issued. */
	lastNumber: number;
}

/**
 * Go-live: why an opening number cannot be set, before the write is tried. A registration series names one of the
 * company's registrations and a company series names none; the year is last year, this year or next year as the
 * series names it; and the number after the opening number still fits the format's digits.
 */
export function openingNumberProblem(facts: OpeningNumberFacts): OpeningNumberProblem | null {
	if (seriesScopeKind(facts.type) === 'gstRegistration') {
		if (!facts.gstRegistrationId) return 'registration_required';
		if (!facts.registrationKnown) return 'registration_unknown';
	} else if (facts.gstRegistrationId) return 'registration_not_used';
	if (!facts.yearsOpen.includes(facts.year)) return 'opening_year_unknown';
	if (!countFits(facts.format, facts.lastNumber + 1)) return 'opening_number_too_long';
	return null;
}

/** `ST-2611-482190` (OD18 Final): the IST year and month, then random digits (crypto random at the caller). */
export function renderYearMonthOrderNumber(
	format: Extract<OrderNumberFormat, { kind: 'yearMonthRandom' }>,
	at: Date,
	randomDigit: () => number,
): string {
	const ist = new Date(at.getTime() + 330 * 60_000);
	const yymm = `${String(ist.getUTCFullYear()).slice(2)}${String(ist.getUTCMonth() + 1).padStart(2, '0')}`;
	let digits = '';
	for (let i = 0; i < format.randomDigits; i++) digits += String(Math.floor(randomDigit()) % 10);
	return [format.prefix, yymm, digits].join(format.separator);
}

/** `ST-48213-90761`: random digits in fixed-width groups (an earlier recommended shape, kept as an option). */
export function renderRandomOrderNumber(
	format: Extract<OrderNumberFormat, { kind: 'randomGroups' }>,
	randomDigit: () => number,
): string {
	const groups = format.groups.map((width) => {
		let digits = '';
		for (let i = 0; i < width; i++) {
			const digit = Math.floor(randomDigit()) % 10;
			// The first digit of a group is never 0, so the number reads the same when spoken.
			digits += i === 0 && digit === 0 ? '1' : String(digit);
		}
		return digits;
	});
	return [format.prefix, ...groups].join(format.separator);
}

/** Order numbers from a counter (`SO/26-27/000001`, `ST10001`). */
export function renderSequencedOrderNumber(
	format: Extract<OrderNumberFormat, { kind: 'financialYearSequence' | 'runningNumber' }>,
	financialYear: string,
	sequence: number,
): string {
	if (format.kind === 'financialYearSequence') {
		return [format.prefix, shortYear(financialYear), String(sequence).padStart(format.digits, '0')].join(
			format.separator,
		);
	}
	return `${format.prefix}${String(format.start - 1 + sequence).padStart(format.digits, '0')}`;
}

/** The counter an order format needs (the company counts orders), or null for random numbers. */
export function orderSeriesKey(format: OrderNumberFormat, year: string): NumberSeriesKey | null {
	if (format.kind === 'randomGroups' || format.kind === 'yearMonthRandom') return null;
	return {
		series: 'order',
		scope: COMPANY_NUMBER_SCOPE,
		year: format.kind === 'financialYearSequence' ? year : 'all',
	};
}

/** A parcel, return or payment request number: the order number plus `/P1`. */
export function renderChildNumber(orderNumber: string, format: OrderChildFormat, sequence: number): string {
	return `${orderNumber}${format.separator}${format.letter}${sequence}`;
}

/**
 * An example of every row, for the settings screen. `yearOf` names the year each row is shown in: one name for all,
 * or each type's own (GST papers and books papers can be in different years).
 */
export function numberingExamples(
	settings: DocumentNumberingSettings,
	yearOf: string | ((type: NumberedDocumentType | 'order') => string),
): Record<string, string> {
	const year = typeof yearOf === 'string' ? () => yearOf : yearOf;
	const out: Record<string, string> = {};
	const fixedDigits = (() => {
		const digits = [4, 8, 2, 1, 9, 0, 7, 6, 1, 3];
		let at = 0;
		return () => digits[at++ % digits.length] as number;
	})();
	const sample = new Date('2026-11-15T06:30:00Z');
	const order =
		settings.order.kind === 'yearMonthRandom'
			? renderYearMonthOrderNumber(settings.order, sample, fixedDigits)
			: settings.order.kind === 'randomGroups'
				? renderRandomOrderNumber(settings.order, fixedDigits)
				: renderSequencedOrderNumber(settings.order, year('order'), 1);
	out.order = order;
	out.parcel = renderChildNumber(order, settings.parcel, 1);
	out.return = renderChildNumber(order, settings.return, 1);
	out.paymentRequest = renderChildNumber(order, settings.paymentRequest, 1);
	for (const [type, format] of Object.entries(settings.series) as Array<[NumberedDocumentType, SeriesFormat]>)
		out[type] = renderSeriesNumber(format, year(type), 1);
	return out;
}

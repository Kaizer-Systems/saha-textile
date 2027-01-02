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

import { addMonths, istDay } from '../days/days';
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

/** Rule 46(b): a GST document's number has at most 16 characters. */
export const GST_MAX = 16;

/** A GST paper (its series is each GST registration's own, in GST's financial year), or an ordinary one. */
export type PaperKind = 'gst' | 'ordinary';

/**
 * Which day is a paper's one date (numbering review, 23 Dec 2026, N7; fix F10): the date printed on it as its date,
 * and the date that decides the year of its number. A paper never has two.
 *
 * - `own`: the document's own date, as its record keeps it: a tax invoice's, a note's, a challan's or a self-invoice's
 *   date, a journal's or a bill's books date.
 * - `issued`: the India day the paper is issued (its number taken). The day the money was received or paid, when it
 *   was typed as another day, prints beside it ("received on", "paid on") and never decides the year.
 */
export type PaperDate = 'own' | 'issued';

/**
 * THE table of the numbered papers (numbering review, 23 Dec 2026, N4 and N7): for each, whether it is a GST paper,
 * and which day is its one date.
 *
 * `kind`: a GST paper is counted by each GST registration for itself, in GST's financial year, within 16 characters,
 * and is listed in GSTR-1 table 13; an ordinary paper is counted for the company, in its books year. Everything that
 * asks either question reads this one table (`isGstDocument`, `seriesScopeKind`, `seriesYearOf`, the format check's 16
 * characters, and the allocator's typed call through `GstPaperType`), so moving a paper between the two is a change of
 * its one entry here, with a release step that seeds the counters it moves to when the series has already issued in
 * the year.
 *
 * `date`: the allocator and the prints both read it (`paperDay`, `moneyMovedDay`), and every caller hands the
 * allocator the document's own date, so changing a paper's date is a change of its one entry too. As built: a
 * receipt, a refund and a payment voucher (rules 50 to 52 ask for the date of issue) and the ordinary money papers
 * beside them are dated the day they are issued; every other paper by its own date.
 *
 * The CA has not yet confirmed which vouchers are GST papers, nor the date of a receipt or a payment entered later
 * than the money moved (questionnaire round 4). As built: a receipt voucher for an advance (s.31(3)(d)), a refund
 * voucher (s.31(3)(e)), a self-invoice (s.31(3)(f)) and a payment voucher under reverse charge (s.31(3)(g)) are GST
 * papers; a money receipt and a supplier payment are not.
 */
export const PAPER_KINDS = {
	taxInvoice: { kind: 'gst', date: 'own' },
	creditNote: { kind: 'gst', date: 'own' },
	debitNote: { kind: 'gst', date: 'own' },
	receipt: { kind: 'gst', date: 'issued' },
	refundVoucher: { kind: 'gst', date: 'issued' },
	deliveryChallan: { kind: 'gst', date: 'own' },
	paymentVoucher: { kind: 'gst', date: 'issued' },
	selfInvoice: { kind: 'gst', date: 'own' },
	purchaseOrder: { kind: 'ordinary', date: 'own' },
	purchaseEntry: { kind: 'ordinary', date: 'own' },
	purchaseReturnNote: { kind: 'ordinary', date: 'own' },
	journal: { kind: 'ordinary', date: 'own' },
	stockAdjustment: { kind: 'ordinary', date: 'own' },
	stockCount: { kind: 'ordinary', date: 'own' },
	openingStock: { kind: 'ordinary', date: 'own' },
	pettyExpense: { kind: 'ordinary', date: 'own' },
	expenseClaim: { kind: 'ordinary', date: 'own' },
	stockTransfer: { kind: 'ordinary', date: 'own' },
	payslip: { kind: 'ordinary', date: 'own' },
	expenseBill: { kind: 'ordinary', date: 'own' },
	govCorrection: { kind: 'ordinary', date: 'own' },
	stockOutNote: { kind: 'ordinary', date: 'own' },
	moneyReceipt: { kind: 'ordinary', date: 'issued' },
	supplierPayment: { kind: 'ordinary', date: 'issued' },
	// Not a credit or debit note under section 34 (QG): counted for the company and listed in no return.
	commercialCreditNote: { kind: 'ordinary', date: 'own' },
	commercialDebitNote: { kind: 'ordinary', date: 'own' },
} as const satisfies Record<NumberedDocumentType, { kind: PaperKind; date: PaperDate }>;

/** The document types that are GST papers, as a type: the allocator's call asks each for its GST registration. */
export type GstPaperType = {
	[Type in NumberedDocumentType]: (typeof PAPER_KINDS)[Type]['kind'] extends 'gst' ? Type : never;
}[NumberedDocumentType];

/** Whether a paper is a GST paper or an ordinary one: its entry in the one table. */
export const paperKind = (type: NumberedDocumentType): PaperKind => PAPER_KINDS[type].kind;

/** Which day is a paper's one date: its entry in the one table. */
export const paperDate = (type: NumberedDocumentType): PaperDate => PAPER_KINDS[type].date;

/**
 * N7: a paper's one date, which it prints as its date and which decides the year of its number. `ownDay` is the
 * document's own date as its record keeps it (for a money paper, the day the money was received or paid);
 * `issuedDay` the India day the paper is issued.
 */
export const paperDay = (type: NumberedDocumentType, ownDay: string, issuedDay: string): string =>
	paperDate(type) === 'issued' ? issuedDay : ownDay;

/**
 * N7: the day the money moved, when it prints beside the paper's date ("received on", "paid on"): for a paper dated
 * the day it is issued whose money was received or paid on another day. Null when the paper's date already is that day.
 */
export const moneyMovedDay = (type: NumberedDocumentType, ownDay: string, issuedDay: string): string | null =>
	paperDate(type) === 'issued' && ownDay !== issuedDay ? ownDay : null;

export const isGstDocument = (type: NumberedDocumentType): boolean => paperKind(type) === 'gst';

/**
 * The series each GST registration counts for itself (numbering review, 23 Dec 2026): the GST papers of `PAPER_KINDS`;
 * every other series the company counts as a whole. Fixed per document type by that one table and never chosen by a
 * caller, so a paper of a registration series cannot be numbered without saying which registration issues it. Since
 * chunk N4 that includes the receipt voucher, the refund voucher, the payment voucher and the self-invoice; the money
 * receipt and the supplier payment split from them count for the company.
 */
export type RegistrationSeriesType = GstPaperType;

/** Who counts a series: each GST registration for itself, or the company as a whole. */
export const seriesScopeKind = (type: NumberedDocumentType): 'company' | 'gstRegistration' =>
	isGstDocument(type) ? 'gstRegistration' : 'company';

/**
 * The money papers and vouchers whose place between "GST paper" and "ordinary" the CA has still to confirm. Whoever
 * numbers one always says which GST registration issues it, whichever way `PAPER_KINDS` counts it today, so a move
 * needs no change at any caller.
 */
export const VOUCHER_TYPES = [
	'receipt',
	'moneyReceipt',
	'refundVoucher',
	'paymentVoucher',
	'supplierPayment',
	'selfInvoice',
] as const satisfies readonly NumberedDocumentType[];
export type VoucherType = (typeof VOUCHER_TYPES)[number];

/**
 * THE table of which paper each kind of money is written on (N4): a GST voucher or the ordinary paper beside it. The
 * kind is what the service that takes or pays the money knows of it. Moving one kind (the CA's answer on wallet money,
 * held money, gift cards or advances to suppliers) is a change of its one entry; numbers already issued keep the paper
 * they were issued on.
 */
export const MONEY_PAPERS = {
	/** Money on an order that has no tax invoice yet: an advance (s.31(3)(d)). */
	orderAdvance: 'receipt',
	/** Money on an order that already has a tax invoice: against the invoice. */
	orderInvoiced: 'moneyReceipt',
	/** Money taken at the counter as its bill is made. */
	counterSale: 'moneyReceipt',
	/**
	 * The customer's wallet, held money of another order, or a gift card bought earlier, used on an order. Money
	 * already held and used again on an order that has no invoice yet: an advance for that order until the CA says
	 * otherwise (round 4), so the GST series never lacks a voucher it needed.
	 */
	walletSpend: 'receipt',
	heldMoney: 'receipt',
	giftCardSpend: 'receipt',
	/** A business paying into its customer account. */
	businessAccount: 'moneyReceipt',
	/** A customer paying back after a lost payment dispute. */
	disputeRecovered: 'moneyReceipt',
	/** A payment to a supplier on which we pay the GST ourselves (s.31(3)(g)). */
	reverseChargePayment: 'paymentVoucher',
	/** A payment of a supplier's stock bill or expense bill, and an advance to a supplier. */
	supplierBill: 'supplierPayment',
	supplierAdvance: 'supplierPayment',
} as const satisfies Record<string, VoucherType>;

/** What money came in or went out for. */
export type MoneyNature = keyof typeof MONEY_PAPERS;

/** The kinds of money received, and of money paid. */
export type MoneyInNature = {
	[Nature in MoneyNature]: (typeof MONEY_PAPERS)[Nature] extends 'receipt' | 'moneyReceipt' ? Nature : never;
}[MoneyNature];
export type MoneyOutNature = Exclude<MoneyNature, MoneyInNature>;

/** N4: the paper a kind of money is written on (`MONEY_PAPERS`). */
export const moneyPaper = (nature: MoneyNature): VoucherType => MONEY_PAPERS[nature];

/**
 * N4: the title each money paper and voucher prints and is named by in a book entry's words. A money receipt and a
 * supplier payment are not GST vouchers and never print as one.
 */
export const VOUCHER_TITLES: Readonly<Record<VoucherType, string>> = {
	receipt: 'Receipt voucher',
	moneyReceipt: 'Money receipt',
	refundVoucher: 'Refund voucher',
	paymentVoucher: 'Payment voucher',
	supplierPayment: 'Supplier payment',
	selfInvoice: 'Self-invoice',
};

/**
 * N4: what money received on an order is. The books' own rule (`BooksPostingService.paymentReceived`): an order
 * that has an issued tax invoice is in the customer's debt and its money is received against the invoice; before
 * that, money is the customer's advance, which s.31(3)(d) gives a receipt voucher.
 */
export const orderMoneyNature = (hasIssuedInvoice: boolean): Extract<MoneyInNature, `order${string}`> =>
	hasIssuedInvoice ? 'orderInvoiced' : 'orderAdvance';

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

/**
 * The series whose papers go out of the house with our details or somebody else's on them: to a customer, a supplier or
 * an employee. A purchase order goes out too, but is numbered as a draft; a stock transfer's own number is on no paper
 * but its challan.
 */
export const HANDED_SERIES = [
	'taxInvoice',
	'creditNote',
	'commercialCreditNote',
	'debitNote',
	'commercialDebitNote',
	'receipt',
	'moneyReceipt',
	'refundVoucher',
	'deliveryChallan',
	'paymentVoucher',
	'supplierPayment',
	'selfInvoice',
	'purchaseReturnNote',
	'payslip',
] as const satisfies readonly NumberedDocumentType[];
export type HandedSeries = (typeof HANDED_SERIES)[number];

/**
 * Every counter such a paper issued on a day could take: the company's and each registration's, for the year of that day
 * and, as a paper may be dated back, for the year before.
 */
export function handedCounters(
	formats: DocumentNumberingSettings['series'],
	gstRegistrationIds: readonly string[],
	day: string,
	years: NumberingYears,
): NumberSeriesKey[] {
	const days = [day, addMonths(day, -12)];
	return HANDED_SERIES.flatMap((type) => {
		const scopes = new Set([null, ...gstRegistrationIds].map((id) => seriesScope(type, id)));
		const named = new Set(days.map((one) => seriesYearOf(type, one, years)));
		return [...scopes].flatMap((scope) =>
			[...named].flatMap((year) => (year ? [seriesKey(type, formats[type], scope, year)] : [])),
		);
	});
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
 * The prefix among `others` that a prefix clashes with: the same one once the slash and the dash are left out (as an SMS
 * carries a number, and a search reads one), or one that begins the other: `TI` + `2627…` must never read as another
 * prefix's number. One rule for the system's series, the order number and the paper invoice books.
 */
export function prefixClash(prefix: string, others: readonly string[]): { other: string; same: boolean } | null {
	const own = messageForm(prefix);
	const forms = others.map((other) => ({ other, form: messageForm(other) }));
	const same = forms.find(({ form }) => form === own);
	if (same) return { other: same.other, same: true };
	const close = forms.find(({ form }) => form.startsWith(own) || own.startsWith(form));
	return close ? { other: close.other, same: false } : null;
}

/** The same as a problem of the format being saved. */
export function prefixProblem(
	prefix: string,
	others: readonly string[],
): Extract<NumberFormatProblem, 'prefix_clash' | 'not_unique_without_separators'> | null {
	const clash = prefixClash(prefix, others);
	return clash && (clash.same ? 'prefix_clash' : 'not_unique_without_separators');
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
	/** The prefixes of the paper invoice books: each book is a series of its own. */
	paperPrefixes: readonly string[] = [],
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
		...paperPrefixes,
	];
	const clash = prefixProblem(format.prefix, others);
	if (clash) problems.push(clash);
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
	const day = istDay(at);
	const yymm = `${day.slice(2, 4)}${day.slice(5, 7)}`;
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

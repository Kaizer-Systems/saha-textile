/**
 * GST returns marked filed in period order (audit 2 C-18). Pure. A return's periods follow one another: the portal
 * takes a period only once the one before it is filed, and a return marked filed here locks its period's books, so a
 * period is never marked filed while an earlier one of the same return for the same GSTIN is not, from the month the
 * books start (periods before them were filed outside these books). IFF is optional, PMT-06 is a payment, GSTR-4 and
 * GSTR-9 are yearly returns (GSTR-9 optional below its limit): none of them is held to this.
 *
 * A filing also shuts its period's books for the GSTIN, so a period is marked filed only once it is over (the whole
 * quarter for a quarterly return), and a filing marked by mistake can be taken back, the latest first.
 */
import { coveredMonths, returnsFor } from '../gst/gst-schemes';
import { monthsBetween } from './ledger-rules';

const IN_ORDER: ReadonlySet<string> = new Set(['GSTR-1', 'GSTR-3B', 'CMP-08', 'GSTR-6']);

const previousMonth = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/**
 * The earliest earlier period (named by its month, a quarter by its last month) of the same return for the same GSTIN
 * that is not marked filed, or null. `termsOn` gives the GSTIN's kind and scheme for a month (null before it is
 * registered); `filings` are that GSTIN's filings; without a books start the check runs from its first filing of the
 * return.
 */
export function earlierUnfiledPeriod(input: {
	returnType: string;
	month: string;
	booksStartMonth: string | null;
	termsOn: (
		month: string,
	) => { kind: 'regular' | 'composition' | 'isd' | 'casual'; scheme: 'monthly' | 'qrmp' } | null;
	filings: readonly { returnType: string; month: string; months: readonly string[] }[];
}): string | null {
	if (!IN_ORDER.has(input.returnType)) return null;
	const own = input.filings.filter((f) => f.returnType === input.returnType);
	const covered = new Set(own.flatMap((f) => (f.months.length ? [...f.months] : [f.month])));
	const start = input.booksStartMonth ?? [...covered].sort()[0];
	if (!start) return null;
	const scheme = input.termsOn(input.month)?.scheme ?? null;
	const first = coveredMonths(input.returnType, input.month, scheme)[0] ?? input.month;
	for (const month of monthsBetween(start, previousMonth(first))) {
		const terms = input.termsOn(month);
		if (!terms || !returnsFor(terms.kind, terms.scheme).some((type) => type === input.returnType)) continue;
		// A quarterly return is filed for its quarter, named by the quarter's last month.
		const period = coveredMonths(input.returnType, month, terms.scheme);
		if (period.length && period[period.length - 1] !== month) continue;
		if (!covered.has(month)) return month;
	}
	return null;
}

/** The last day of a `YYYY-MM` month. */
const lastDayOf = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

type FiledPeriod = { returnType: string; month: string; months: readonly string[] };
type TermsOn = Parameters<typeof earlierUnfiledPeriod>[0]['termsOn'];

/** The month a return's period is filed under: a quarter's last month for a quarterly return. */
export const filingMonthOf = (returnType: string, month: string, scheme: 'monthly' | 'qrmp' | null): string =>
	coveredMonths(returnType, month, scheme).at(-1) ?? month;

/**
 * Why a period can't be marked filed as asked, or null. A code with a month after a colon names the month it is about:
 *
 * - `gst_return_not_for_this_gstin`: the GSTIN doesn't file this return in that month (its kind or its scheme);
 * - `gst_filing_quarter_month:<month>`: a quarterly return is filed under its quarter's last month;
 * - `gst_period_not_over:<month>`: the month, or the quarter that ends with it, is still running;
 * - `gst_filed_before_period_end`, `gst_filed_in_future`: the filing's day. A return is filed after its period's last day
 *   and never after today; a PMT-06 is a payment, which can be made while its month runs;
 * - `gst_earlier_period_unfiled:<month>`: an earlier period of the same return comes first.
 */
export function markFiledProblem(input: {
	returnType: string;
	month: string;
	filedOn: string;
	today: string;
	booksStartMonth: string | null;
	termsOn: TermsOn;
	/** The GSTIN's filings. */
	filings: readonly FiledPeriod[];
}): string | null {
	const { returnType, month, filedOn, today } = input;
	const terms = input.termsOn(month);
	const yearly = returnType === 'GSTR-4' || returnType === 'GSTR-9';
	if (terms && !yearly && !returnsFor(terms.kind, terms.scheme).some((type) => type === returnType))
		return 'gst_return_not_for_this_gstin';
	const last = filingMonthOf(returnType, month, terms?.scheme ?? null);
	if (last !== month) return `gst_filing_quarter_month:${last}`;
	const end = lastDayOf(month);
	if (today <= end) return `gst_period_not_over:${month}`;
	if (filedOn > today) return 'gst_filed_in_future';
	if (returnType === 'PMT-06' ? filedOn < `${month}-01` : filedOn <= end) return 'gst_filed_before_period_end';
	const earlier = earlierUnfiledPeriod(input);
	return earlier ? `gst_earlier_period_unfiled:${earlier}` : null;
}

/** The returns worked out from another's filed figures, for its period or a later one. */
const BUILT_ON: Readonly<Record<string, readonly string[]>> = {
	'GSTR-1': ['GSTR-3B', 'GSTR-9'],
	'GSTR-3B': ['GSTR-9'],
	IFF: ['GSTR-1', 'GSTR-3B', 'GSTR-9'],
	'PMT-06': ['GSTR-3B', 'GSTR-9'],
	'CMP-08': ['GSTR-4'],
};

/**
 * The latest filing of a GSTIN that stands on a filing, or null when it can be taken back: a later period of the same
 * return, or a return worked out from it (a GSTR-3B on its GSTR-1, the year's GSTR-9 on both). It is taken back first.
 */
export function filingHeldBy(
	filing: Pick<FiledPeriod, 'returnType' | 'month'>,
	filings: readonly Pick<FiledPeriod, 'returnType' | 'month'>[],
): { returnType: string; month: string } | null {
	const built = BUILT_ON[filing.returnType] ?? [];
	return (
		filings
			.filter((f) =>
				f.returnType === filing.returnType
					? f.month > filing.month
					: built.includes(f.returnType) && f.month >= filing.month,
			)
			.sort((a, b) => b.month.localeCompare(a.month) || built.indexOf(b.returnType) - built.indexOf(a.returnType))
			.map(({ returnType, month }) => ({ returnType, month }))[0] ?? null
	);
}

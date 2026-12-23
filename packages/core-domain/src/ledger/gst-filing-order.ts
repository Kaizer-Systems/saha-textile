/**
 * GST returns marked filed in period order (audit 2 C-18). Pure. A return's periods follow one another: the portal
 * takes a period only once the one before it is filed, and a return marked filed here locks its period's books, so a
 * period is never marked filed while an earlier one of the same return for the same GSTIN is not, from the month the
 * books start (periods before them were filed outside these books). IFF is optional, PMT-06 is a payment, GSTR-4 and
 * GSTR-9 are yearly returns (GSTR-9 optional below its limit): none of them is held to this.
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

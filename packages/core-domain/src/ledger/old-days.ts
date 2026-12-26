import type {
	ExpenseBill,
	GstReturnFiling,
	JournalVoucher,
	OldDayKind,
	OldDayRow,
	OldDaySignOff,
	OldDayWhy,
	PurchaseEntry,
	TdsChallan,
} from '@saha-textile/contracts';

import { isRealDay, istDay, monthEnd } from '../days/days';
import { beforeBooksStart } from './ledger-rules';

/**
 * "Days to put right" (approved 26 December 2026): what was saved before the date rules on a day they refuse. Pure: the
 * caller reads the entries on the days `daysToCheck` picks out, and nothing here changes one.
 */

/** What a day is judged against: the first day of the books, when it is set, and today in India. */
export interface OldDayBooks {
	booksStartOn: string | null;
	today: string;
}

/** The papers judged by a day of their own, and what the source of the vouchers each posted is called. */
export const OLD_DAY_SOURCES: Partial<Record<OldDayKind, string>> = {
	purchase: 'purchaseEntry',
	expense: 'expenseBill',
	tdsChallan: 'tdsChallan',
};

export const oldDayId = (kind: OldDayKind, recordId: string): string => `${kind}:${recordId}`;

/** Of the days entries stand on, those a rule may refuse: no such day, before the books start, or after today. */
export function daysToCheck(days: readonly string[], { booksStartOn, today }: OldDayBooks): string[] {
	return days.filter((day) => !isRealDay(day) || day > today || (!!booksStartOn && day < booksStartOn));
}

type Voucher = Pick<JournalVoucher, 'id' | 'kind' | 'number' | 'date' | 'totalPaise' | 'source'>;
type Challan = Pick<TdsChallan, 'id' | 'month' | 'paidOn' | 'cin' | 'amountINR' | 'interestINR' | 'undone'>;
type Filing = Pick<GstReturnFiling, 'gstRegistrationId' | 'returnType' | 'month' | 'months' | 'filedOn'>;

type Found = { why: OldDayWhy; day: string } | null;

const found = (why: OldDayWhy, day: string): Found => ({ why, day });

function voucherDay(voucher: Voucher, { booksStartOn, today }: OldDayBooks): Found {
	if (!isRealDay(voucher.date)) return found('no_such_day', voucher.date);
	if (voucher.date > today) return found('after_today', voucher.date);
	return beforeBooksStart(voucher, booksStartOn, voucher.source?.type) ? found('before_books', voucher.date) : null;
}

/** A supplier's bill has two days: the one printed on it, then, for goods, the one they came on. */
function billDay(billDate: string, goodsOn: string | null, { today }: OldDayBooks): Found {
	if (!isRealDay(billDate)) return found('no_such_day', billDate);
	if (billDate > today) return found('bill_after_today', billDate);
	if (!goodsOn) return null;
	if (!isRealDay(goodsOn)) return found('goods_no_such_day', goodsOn);
	return goodsOn > today ? found('after_today', goodsOn) : null;
}

function challanDay({ month, paidOn }: Challan, { today }: OldDayBooks): Found {
	if (!isRealDay(`${month}-01`)) return found('no_such_month', month);
	if (!isRealDay(paidOn)) return found('no_such_day', paidOn);
	return paidOn > today ? found('after_today', paidOn) : null;
}

/** The last month a filing covers: its own, or the last of its quarter or year. */
const lastMonthOf = (filing: Filing): string => [...filing.months, filing.month].sort().at(-1) as string;

function filingDay(filing: Filing, { today }: OldDayBooks): Found {
	const { filedOn } = filing;
	if (!isRealDay(filedOn)) return found('no_such_day', filedOn);
	if (filedOn > today) return found('after_today', filedOn);
	return filedOn <= monthEnd(lastMonthOf(filing)) ? found('before_period_end', filedOn) : null;
}

export interface OldDayPapers {
	/** Standing vouchers on the days `daysToCheck` picked out. */
	vouchers: readonly Voucher[];
	/** Posted purchase entries, billed or received on such a day. */
	purchases: readonly (Pick<PurchaseEntry, 'id' | 'number' | 'billNumber' | 'billDate' | 'goodsReceivedOn'> & {
		totals: Pick<PurchaseEntry['totals'], 'totalINR'>;
	})[];
	/** Posted expense bills dated on such a day. */
	expenses: readonly Pick<ExpenseBill, 'id' | 'number' | 'billNumber' | 'billDate' | 'totalINR'>[];
	challans: readonly Challan[];
	filings: readonly Filing[];
	signOffs: readonly Pick<OldDaySignOff, 'id' | 'byName' | 'at' | 'reason'>[];
}

/**
 * The list, newest day first. A paper stands on it once: the voucher a listed bill or challan posted is not a second
 * row. `filedMonth` answers the month whose filed GST return holds the entry's vouchers, or null when none does.
 */
export async function oldDayRows(
	papers: OldDayPapers,
	books: OldDayBooks,
	filedMonth: (kind: OldDayKind, recordId: string) => Promise<string | null>,
): Promise<OldDayRow[]> {
	const signed = new Map(papers.signOffs.map((one) => [one.id, one]));
	const rows: OldDayRow[] = [];
	const add = async (
		kind: OldDayKind,
		recordId: string,
		number: string,
		amountPaise: number | null,
		problem: Found,
		/** A return marked filed is itself what shuts its month. */
		filed?: string,
	) => {
		if (!problem) return;
		const id = oldDayId(kind, recordId);
		const month = filed ?? (await filedMonth(kind, recordId));
		const by = signed.get(id);
		rows.push({
			id,
			kind,
			recordId,
			number,
			...problem,
			booksStartOn: problem.why === 'before_books' ? books.booksStartOn : null,
			month,
			amountPaise,
			signOff: !!month,
			signed: by ? { by: by.byName, on: istDay(by.at), reason: by.reason } : null,
		});
	};
	const paise = (inr: number) => Math.round(inr * 100);
	for (const entry of papers.purchases)
		await add(
			'purchase',
			entry.id,
			entry.number ?? entry.billNumber,
			paise(entry.totals.totalINR),
			billDay(entry.billDate, entry.goodsReceivedOn, books),
		);
	for (const bill of papers.expenses)
		await add(
			'expense',
			bill.id,
			bill.number ?? bill.billNumber,
			paise(bill.totalINR),
			billDay(bill.billDate, null, books),
		);
	for (const challan of papers.challans)
		if (!challan.undone)
			await add(
				'tdsChallan',
				challan.id,
				challan.cin,
				paise(challan.amountINR + (challan.interestINR ?? 0)),
				challanDay(challan, books),
			);
	const listed = new Set(rows.map((row) => `${OLD_DAY_SOURCES[row.kind]}:${row.recordId}`));
	for (const voucher of papers.vouchers) {
		if (listed.has(`${voucher.source?.type}:${voucher.source?.id}`)) continue;
		await add(voucher.kind, voucher.id, voucher.number, voucher.totalPaise, voucherDay(voucher, books));
	}
	for (const filing of papers.filings)
		await add(
			'gstFiling',
			`${filing.gstRegistrationId}:${filing.returnType}:${filing.month}`,
			filing.returnType,
			null,
			filingDay(filing, books),
			lastMonthOf(filing),
		);
	return rows.sort((a, b) => b.day.localeCompare(a.day) || a.number.localeCompare(b.number));
}

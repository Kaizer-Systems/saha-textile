import type { GstLapsedBillKind, TaxRuleEntry } from '@saha-textile/contracts';

import { firstOpenGstMonth } from '../ledger/year-end-stock';

import { financialYear } from './gst-calendar';
import { billClaimEndsOn, claimPeriodOf, type ReturnScheme } from './gst-law';
import { anyHead, eachHead } from './credit-moves';
import { billMatchKey, type BooksBill, type CreditByReturn, type TaxHeads } from './gstr2b-rules';
import type { GstPostingRow } from './gstr3b-rules';

/**
 * Audit 2 C-07 (s.16(4)): credit on a bill can be claimed only in a GSTR-3B filed by the day its claim ends (RS-GST's
 * `itc_claim_deadline` by the supplier's invoice date, or the GSTIN's GSTR-9 of the bill's GST year if filed earlier:
 * `billClaimEndsOn`). Credit the books took on a bill never claimed by then, or claimed in a GSTR-3B filed after it, is
 * lost: it leaves the input tax heads for an expense (whether a purchase's lost credit should rather join the stock's
 * cost is the CA's point; the expense is the default).
 */

/** A posted bill with credit in the books, as the lapse check reads it (paise). */
export interface LapseBill extends BooksBill {
	kind: GstLapsedBillKind;
	/** Where its input tax was booked: the location it was received at or billed to. */
	locationId: string;
}

export type LapseReason = 'not_claimed' | 'claimed_late';

export interface LapsedBill {
	bill: LapseBill;
	/** The bill's GST year (RS-YEARS), `2025-26`. */
	gstYear: string;
	/** The last day its credit could be claimed. */
	endsOn: string;
	/**
	 * When the credit was lost: the day after, or for goods that came later still, the day they came, since the books hold
	 * no credit on them before.
	 */
	lapsedOn: string;
	reason: LapseReason;
	/** The return period whose GSTR-3B claimed it, and the day that return was filed; null when never claimed. */
	claimedIn: string | null;
	claimFiledOn: string | null;
}

/** The key a bill's write-off is posted under: one journal per bill, turned round with the bill when it is cancelled. */
export const lapsedCreditKey = (kind: LapseBill['kind'], billId: string): string => `gstLapsedCredit:${kind}:${billId}`;

/** The role and the ledger lost credit is written off to, made in the books the first time it is needed. */
export const LAPSED_CREDIT_LEDGER = {
	role: 'input_tax_time_barred',
	name: 'Input tax not claimable (time-barred)',
	groupKey: 'indirect_expenses',
} as const;

const dayAfter = (day: string): string => {
	const at = new Date(`${day}T00:00:00Z`);
	at.setUTCDate(at.getUTCDate() + 1);
	return at.toISOString().slice(0, 10);
};

const later = (a: string, b: string): string => (a > b ? a : b);

/**
 * The return each bill's credit was claimed in (keys as bills are matched: supplier, number and GST year), from what the
 * GSTIN's approved GSTR-3Bs say they claimed: the first one of each document whose credit still stands. A claim given
 * back since (its bill was cancelled) is no claim, so a bill entered in its place is looked at by itself.
 */
export function claimMonths(returns: readonly CreditByReturn[], law: readonly TaxRuleEntry[]): Map<string, string> {
	const standing = new Map<string, { month: string; tax: TaxHeads }>();
	const inOrder = returns
		.map((one) => ({ credit: one.credit, month: [...one.months].sort().at(-1) as string }))
		.sort((a, b) => a.month.localeCompare(b.month));
	for (const { credit, month } of inOrder)
		for (const row of credit.filter(({ why }) => why === 'claimed' || why === 'changed')) {
			const key = billMatchKey(row.supplierGstin, row.number, row.date, law);
			const before = standing.get(key);
			const tax = eachHead((head) => (before?.tax[head] ?? 0) + row.tax[head]);
			if (anyHead(tax)) standing.set(key, { month: before?.month ?? month, tax });
			else standing.delete(key);
		}
	return new Map([...standing].map(([key, { month }]) => [key, month]));
}

/**
 * The bills whose credit is lost on `today`: claimed in a GSTR-3B filed after the claim ended (`claimed_late`), or
 * never claimed in a filed GSTR-3B while the claim has ended (`not_claimed`). A bill with no limit in force (no RS-GST
 * or RS-YEARS entry for its date) is never listed, and one still claimable is not lost yet.
 */
export function lapsedCredit(input: {
	bills: readonly LapseBill[];
	/** Bill key → the return its credit was claimed in (`claimMonths`). */
	claims: ReadonlyMap<string, string>;
	/** A GSTIN's filed GSTR-3Bs: return period → the day filed. */
	filed3b: ReadonlyMap<string, string>;
	law: readonly TaxRuleEntry[];
	/** The GSTIN's GSTR-9s filed, by GST year (`annualFiledOn`). */
	annual: ReadonlyMap<string, string>;
	schemeOf: (month: string) => ReturnScheme;
	today: string;
}): LapsedBill[] {
	const out: LapsedBill[] = [];
	for (const bill of input.bills) {
		const endsOn = billClaimEndsOn(bill.billDate, input.law, input.annual);
		if (!endsOn) continue;
		const month = input.claims.get(billMatchKey(bill.supplierGstin, bill.billNumber, bill.billDate, input.law));
		const claimedIn = month ? claimPeriodOf(month, input.schemeOf(month)) : null;
		const claimFiledOn = claimedIn ? (input.filed3b.get(claimedIn) ?? null) : null;
		if (claimFiledOn && claimFiledOn <= endsOn) continue;
		if (!claimFiledOn && input.today <= endsOn) continue;
		out.push({
			bill,
			// A limit is only known with the GST year's start (RS-YEARS), so the bill's year is there too.
			gstYear: (financialYear(bill.billDate.slice(0, 7), input.law) as { label: string }).label,
			endsOn,
			lapsedOn: later(dayAfter(endsOn), bill.creditFrom),
			reason: claimFiledOn ? 'claimed_late' : 'not_claimed',
			claimedIn: claimFiledOn ? claimedIn : null,
			claimFiledOn,
		});
	}
	return out.sort(
		(a, b) => a.bill.billDate.localeCompare(b.bill.billDate) || a.bill.billNumber.localeCompare(b.bill.billNumber),
	);
}

/**
 * The day lost credit is written off: the day it was lost when that month is still open for input tax (no GSTR-3B
 * filed, purchases not locked), else the first day of the first open month after it; null when none is open up to
 * `toMonth`.
 */
export function lapseVoucherDay(lapsedOn: string, closed: ReadonlySet<string>, toMonth: string): string | null {
	const month = firstOpenGstMonth(lapsedOn.slice(0, 7), toMonth, closed);
	if (!month) return null;
	return month === lapsedOn.slice(0, 7) ? lapsedOn : `${month}-01`;
}

/** The write-off: the lost credit to the time-barred input tax ledger, out of each input tax head. */
export function lapsedCreditPosting(tax: TaxHeads): GstPostingRow[] {
	const rows: GstPostingRow[] = [
		{ role: LAPSED_CREDIT_LEDGER.role, debitPaise: tax.igst + tax.cgst + tax.sgst },
		{ role: 'input_igst', creditPaise: tax.igst },
		{ role: 'input_cgst', creditPaise: tax.cgst },
		{ role: 'input_sgst', creditPaise: tax.sgst },
	];
	return rows.filter((row) => (row.debitPaise ?? 0) > 0 || (row.creditPaise ?? 0) > 0);
}

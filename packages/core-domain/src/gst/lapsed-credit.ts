import type { TaxRuleEntry } from '@saha-textile/contracts';

import { firstOpenGstMonth } from '../ledger/year-end-stock';

import { financialYear } from './gst-calendar';
import { billClaimEndsOn, claimPeriodOf, type ReturnScheme } from './gst-law';
import { billMatchKey, match2b, type BooksBill, type Gstr2bMonth, type TaxHeads } from './gstr2b-rules';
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
	kind: 'purchase' | 'expense';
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
	/** The day after: when the credit was lost. */
	lapsedOn: string;
	reason: LapseReason;
	/** The return period whose GSTR-3B claimed it, and the day that return was filed; null when never claimed. */
	claimedIn: string | null;
	claimFiledOn: string | null;
}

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

/**
 * The first 2B month whose accepted line claimed each bill (keys as bills are matched: supplier, number and GST year),
 * from a GSTIN's imported 2Bs, worked out month by month as GSTR-3B's own claim is (core `match2b`).
 */
export function claimMonths(
	imports: readonly Gstr2bMonth[],
	bills: readonly BooksBill[],
	law: readonly TaxRuleEntry[],
): Map<string, string> {
	const last = imports
		.map((doc) => doc.month)
		.sort()
		.at(-1);
	if (!last) return new Map();
	const { claimedIn } = match2b({ month: last, imports, bills, law });
	return new Map(
		bills.flatMap((bill) => {
			const month = claimedIn.get(bill.entryId);
			return month ? [[billMatchKey(bill.supplierGstin, bill.billNumber, bill.billDate, law), month]] : [];
		}),
	);
}

/**
 * The bills whose credit is lost on `today`: claimed in a GSTR-3B filed after the claim ended (`claimed_late`), or
 * never claimed in a filed GSTR-3B while the claim has ended (`not_claimed`). A bill with no limit in force (no RS-GST
 * or RS-YEARS entry for its date) is never listed, and one still claimable is not lost yet.
 */
export function lapsedCredit(input: {
	bills: readonly LapseBill[];
	/** Bill key → the 2B month its credit was accepted in (`claimMonths`). */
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
			lapsedOn: dayAfter(endsOn),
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

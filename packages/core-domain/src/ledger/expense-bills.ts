import type { ExpenseBillLine } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';

/**
 * Expense bills (brief 25 EB1; approved 2026-11-25). Pure: a bill's totals from its lines, and the voucher it posts.
 * Tax on each line is worked to the paisa; in-State bills split it half CGST and half SGST, other States IGST. A blocked
 * line's tax (s.17(5)) joins its expense; a claimable line's is input tax at the billed location. The supplier is owed
 * the whole bill.
 */

const paise = (inr: number) => Math.round(inr * 100);

export interface ExpenseBillTotals {
	taxableINR: number;
	cgstINR: number;
	sgstINR: number;
	igstINR: number;
	blockedTaxINR: number;
	totalINR: number;
}

/** One line's tax in paise (rate on taxable, to the paisa). */
const lineTax = (line: Pick<ExpenseBillLine, 'taxableINR' | 'gstRatePct'>) =>
	Math.round((paise(line.taxableINR) * line.gstRatePct) / 100);

/**
 * The GST rate a charge was billed at, found among the rates in force on the paper's day (`gstRatesOn`): the one at
 * which a bill line's own arithmetic gives the GST as billed. It is never worked out by dividing the two amounts: a
 * small charge's tax, rounded to the paisa, divides to 17.99% or 18.03%, which is no rate at all. A bill in the
 * supplier's own State rounds its two halves apart, so its tax can stand one paisa from the line's; the rate is still
 * that one. An exact fit wins over a one-paisa fit, a lower rate over a higher on a tie (a charge of a few paise).
 * Null when no rate in force gives the billed tax: the amounts are then checked against the paper, not guessed at.
 */
export function billedGstRate(
	taxableINR: number,
	gstINR: number,
	ratesInForce: readonly number[],
	interState: boolean,
): number | null {
	const billed = paise(gstINR);
	const slack = interState ? 0 : 1;
	const [fit] = ratesInForce
		.map((rate) => ({ rate, gap: Math.abs(lineTax({ taxableINR, gstRatePct: rate }) - billed) }))
		.filter((candidate) => candidate.gap <= slack)
		.sort((a, b) => a.gap - b.gap || a.rate - b.rate);
	return fit ? fit.rate : null;
}

/**
 * Brief 26 revision 10, H2: a bill in another currency: each line's taxable value in rupees at the bill's rate (₹ per
 * unit), to the paisa (half away from zero, owner's money rule, 19 Dec 2026), from its amount in that currency.
 */
export function inRupees<T extends Pick<ExpenseBillLine, 'taxableINR' | 'foreignAmount'>>(
	lines: readonly T[],
	rateINR: number,
): T[] {
	return lines.map((line) => ({ ...line, taxableINR: roundMoney((line.foreignAmount ?? 0) * rateINR) }));
}

/**
 * A bill's totals. Under reverse charge (H2: a supplier outside India, an import of services) the GST is ours to pay,
 * always IGST: the supplier is owed the taxable value only.
 */
export function expenseBillTotals(
	lines: readonly ExpenseBillLine[],
	interState: boolean,
	reverseCharge = false,
): ExpenseBillTotals {
	let taxable = 0;
	let claim = 0;
	let blocked = 0;
	for (const line of lines) {
		taxable += paise(line.taxableINR);
		if (line.credit === 'blocked') blocked += lineTax(line);
		else claim += lineTax(line);
	}
	const half = Math.floor(claim / 2);
	const inr = (p: number) => p / 100;
	return {
		taxableINR: inr(taxable),
		cgstINR: interState ? 0 : inr(claim - half),
		sgstINR: interState ? 0 : inr(half),
		igstINR: interState ? inr(claim) : 0,
		blockedTaxINR: inr(blocked),
		totalINR: inr(reverseCharge ? taxable : taxable + claim + blocked),
	};
}

export interface ExpensePostingLine {
	ledger: { id: string } | { role: string };
	locationId: string;
	debitPaise?: number;
	creditPaise?: number;
	narration: string;
}

/**
 * EB1's voucher: each expense (blocked tax in its cost) and the input tax debited at the billed location, the supplier
 * credited. Under reverse charge (H2) the claimable tax is input tax under reverse charge and all the tax is payable
 * under reverse charge; the supplier is credited the taxable value only.
 */
export function expenseBillPosting(bill: {
	lines: readonly ExpenseBillLine[];
	locationId: string;
	billNumber: string;
	interState: boolean;
	reverseCharge?: boolean;
}): ExpensePostingLine[] {
	const at = bill.locationId;
	const out: ExpensePostingLine[] = [];
	for (const line of bill.lines) {
		const cost = paise(line.taxableINR) + (line.credit === 'blocked' ? lineTax(line) : 0);
		if (cost)
			out.push({ ledger: { id: line.expenseLedgerId }, locationId: at, debitPaise: cost, narration: line.what });
	}
	const totals = expenseBillTotals(bill.lines, bill.interState, bill.reverseCharge);
	if (bill.reverseCharge) {
		const narration = `Bill ${bill.billNumber}, reverse charge`;
		const tax = paise(totals.igstINR) + paise(totals.blockedTaxINR);
		if (totals.igstINR)
			out.push({
				ledger: { role: 'input_gst_rcm' },
				locationId: at,
				debitPaise: paise(totals.igstINR),
				narration,
			});
		if (tax) out.push({ ledger: { role: 'rcm_payable' }, locationId: at, creditPaise: tax, narration });
	} else
		for (const [role, inr] of [
			['input_cgst', totals.cgstINR],
			['input_sgst', totals.sgstINR],
			['input_igst', totals.igstINR],
		] as const)
			if (inr)
				out.push({
					ledger: { role },
					locationId: at,
					debitPaise: paise(inr),
					narration: `Bill ${bill.billNumber}`,
				});
	out.push({
		ledger: { role: 'creditors_control' },
		locationId: at,
		creditPaise: paise(totals.totalINR),
		narration: `Bill ${bill.billNumber}`,
	});
	return out;
}

/**
 * Brief 26 revision 10, H2: paying a bill from abroad in its currency. The supplier is settled at the bill's own rate
 * (`settledINR`); the bank or card is credited the rupees it actually charged (`paidINR`). The difference is exchange
 * gain (a credit) or loss (a debit). No TDS: section 195 waits for the CA (D12.8).
 */
export function foreignPaymentPosting(
	settledINR: number,
	paidINR: number,
	paidFrom: { role: string } | { id: string },
): { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] {
	const gap = paise(settledINR) - paise(paidINR);
	return [
		{ ledger: { role: 'creditors_control' }, debitPaise: paise(settledINR) },
		{ ledger: paidFrom, creditPaise: paise(paidINR) },
		...(gap > 0 ? [{ ledger: { role: 'exchange_difference' }, creditPaise: gap }] : []),
		...(gap < 0 ? [{ ledger: { role: 'exchange_difference' }, debitPaise: -gap }] : []),
	];
}

type PostingLine = { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number };

/**
 * Brief 26 revision 10, H3: money paid to a supplier before their bill (a recharge held as an advance): Advances to
 * suppliers debited, the bank or cash credited.
 */
export function advancePaymentPosting(
	amountINR: number,
	advancesLedgerId: string,
	paidFrom: { role: string } | { id: string },
): PostingLine[] {
	return [
		{ ledger: { id: advancesLedgerId }, debitPaise: paise(amountINR) },
		{ ledger: paidFrom, creditPaise: paise(amountINR) },
	];
}

/** H3: a posted bill set against the advance held: the supplier debited (settling the bill), the advance credited. */
export function advanceSetOffPosting(amountINR: number, advancesLedgerId: string): PostingLine[] {
	return [
		{ ledger: { role: 'creditors_control' }, debitPaise: paise(amountINR) },
		{ ledger: { id: advancesLedgerId }, creditPaise: paise(amountINR) },
	];
}

/** H3: "Used this month" of a recharge billed at once: the expense debited, Prepaid expenses credited. */
export function prepaidUsePosting(amountINR: number, prepaidLedgerId: string, expenseLedgerId: string): PostingLine[] {
	return [
		{ ledger: { id: expenseLedgerId }, debitPaise: paise(amountINR) },
		{ ledger: { id: prepaidLedgerId }, creditPaise: paise(amountINR) },
	];
}

/**
 * H3: what a supplier's advances still hold: paid in (vouchers not cancelled) less what bills were set against. Never
 * below nothing.
 */
export function advanceHeld(
	advances: readonly { amountINR: number; status?: string }[],
	setOffs: readonly { amountINR: number }[],
): number {
	const paid = advances.filter((a) => a.status !== 'cancelled').reduce((sum, a) => sum + paise(a.amountINR), 0);
	const used = setOffs.reduce((sum, s) => sum + paise(s.amountINR), 0);
	return Math.max(0, paid - used) / 100;
}

/** H4: what is still owed on a bill: its total less what was paid (set-offs included) and what credit notes took off. */
export function billLeft(bill: { totalINR: number; paidINR: number; creditedINR?: number }): number {
	return (paise(bill.totalINR) - paise(bill.paidINR) - paise(bill.creditedINR ?? 0)) / 100;
}

/**
 * H4: a supplier's credit note as lines of the bill: each named line at the taxable value it takes off, with the line's
 * own ledger, rate and credit. Refused when a line isn't on the bill or more is taken off a line than is left of it.
 */
export function creditNoteLines(
	billLines: readonly ExpenseBillLine[],
	earlier: readonly { lines: readonly { line: number; taxableINR: number }[] }[],
	note: readonly { line: number; taxableINR: number }[],
): ExpenseBillLine[] | 'expense_bill_note_line_unknown' | 'expense_bill_note_over_line' {
	const out: ExpenseBillLine[] = [];
	for (const take of note) {
		const line = billLines[take.line];
		if (!line) return 'expense_bill_note_line_unknown';
		const taken = earlier.flatMap((n) => n.lines).filter((l) => l.line === take.line);
		const left = paise(line.taxableINR) - taken.reduce((sum, l) => sum + paise(l.taxableINR), 0);
		const already = note.filter((l) => l.line === take.line).reduce((sum, l) => sum + paise(l.taxableINR), 0);
		if (already > left) return 'expense_bill_note_over_line';
		out.push({ ...line, taxableINR: take.taxableINR });
	}
	return out;
}

/** H4: a credit note's voucher: the bill's own posting for those lines, the other way round. */
export function supplierCreditNotePosting(bill: Parameters<typeof expenseBillPosting>[0]): ExpensePostingLine[] {
	return expenseBillPosting(bill).map(({ debitPaise, creditPaise, ...rest }) => ({
		...rest,
		...(creditPaise ? { debitPaise: creditPaise } : {}),
		...(debitPaise ? { creditPaise: debitPaise } : {}),
	}));
}

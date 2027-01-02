import type { ExpenseBillLine, PaymentVoucher, RemittanceRecord, SelfInvoiceRateLine } from '@saha-textile/contracts';

import { supplierPaymentPosting } from '../invoicing/self-invoice-rules';
import { roundMoney } from '../pricing/money';

/**
 * Expense bills (brief 25 EB1; approved 2026-11-25). Pure: a bill's totals from its lines, and the voucher it posts.
 * Tax on each line is worked to the paisa; in-State bills split it half CGST and half SGST, other States IGST. A blocked
 * line's tax (s.17(5)) joins its expense; a claimable line's is input tax at the billed location. The supplier is owed
 * the whole bill, or its taxable value when the GST is ours to pay (reverse charge).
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

type TaxedLine = Pick<ExpenseBillLine, 'taxableINR' | 'gstRatePct'>;
/** One line's tax in paise (rate on taxable, to the paisa). */
const lineTax = (line: TaxedLine) => Math.round((paise(line.taxableINR) * line.gstRatePct) / 100);
/** The same where we work the tax out ourselves within our State: CGST and SGST alike, each half to the paisa. */
const ownLineTax = (line: TaxedLine) => 2 * Math.round((paise(line.taxableINR) * line.gstRatePct) / 200);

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
 * A bill's totals. Under reverse charge (H2: a supplier outside India, an import of services, always IGST; A-03: a
 * service on the reverse-charge list from a supplier with no GSTIN) the GST is ours to pay: the supplier is owed the
 * taxable value only.
 */
export function expenseBillTotals(
	lines: readonly ExpenseBillLine[],
	interState: boolean,
	reverseCharge = false,
): ExpenseBillTotals {
	const taxOf = reverseCharge && !interState ? ownLineTax : lineTax;
	let taxable = 0;
	let claim = 0;
	let blocked = 0;
	for (const line of lines) {
		taxable += paise(line.taxableINR);
		if (line.credit === 'blocked') blocked += taxOf(line);
		else claim += taxOf(line);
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

/**
 * R5-32: an import's lines by service code and rate, in the bill's order, as its self-invoice states them: each at its own
 * rate, never the bill's highest. The IGST is each line's own, to the paisa, so the lines add up to the bill's tax.
 */
export function importRateLines(
	lines: readonly Pick<ExpenseBillLine, 'sac' | 'gstRatePct' | 'taxableINR'>[],
): SelfInvoiceRateLine[] {
	const by = new Map<string, { code: string; ratePercent: number; taxable: number; tax: number }>();
	for (const line of lines) {
		const [code, ratePercent] = [line.sac.trim(), line.gstRatePct];
		const row = by.get(`${code}|${ratePercent}`) ?? { code, ratePercent, taxable: 0, tax: 0 };
		row.taxable += paise(line.taxableINR);
		row.tax += lineTax(line);
		by.set(`${code}|${ratePercent}`, row);
	}
	return [...by.values()].map(({ taxable, tax, ...row }) => ({
		...row,
		taxableINR: taxable / 100,
		taxINR: tax / 100,
	}));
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
 * under reverse charge; the supplier is credited the taxable value only. Where the self-invoice books the tax itself
 * (`taxOnSelfInvoice`, A-03: `reverseChargePosting`), the bill books none of it.
 */
export function expenseBillPosting(bill: {
	lines: readonly ExpenseBillLine[];
	locationId: string;
	billNumber: string;
	interState: boolean;
	reverseCharge?: boolean;
	taxOnSelfInvoice?: boolean;
}): ExpensePostingLine[] {
	const at = bill.locationId;
	const out: ExpensePostingLine[] = [];
	for (const line of bill.lines) {
		const blocked = line.credit === 'blocked' && !bill.taxOnSelfInvoice ? lineTax(line) : 0;
		const cost = paise(line.taxableINR) + blocked;
		if (cost)
			out.push({ ledger: { id: line.expenseLedgerId }, locationId: at, debitPaise: cost, narration: line.what });
	}
	const totals = expenseBillTotals(bill.lines, bill.interState, bill.reverseCharge);
	if (bill.reverseCharge && !bill.taxOnSelfInvoice) {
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
	} else if (!bill.reverseCharge)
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
 * Audit A-03: the voucher of the self-invoice a bill made for a service on the reverse-charge list: the claimable tax as
 * input tax under reverse charge, each blocked line's tax in its expense, and all of it payable by us.
 */
export function reverseChargePosting(bill: {
	lines: readonly ExpenseBillLine[];
	locationId: string;
	interState: boolean;
}): ExpensePostingLine[] {
	const taxOf = bill.interState ? lineTax : ownLineTax;
	const at = bill.locationId;
	const taxed = bill.lines.map((line) => ({ line, tax: taxOf(line) })).filter(({ tax }) => tax > 0);
	const claim = taxed.filter(({ line }) => line.credit !== 'blocked').reduce((sum, { tax }) => sum + tax, 0);
	const narration = 'Reverse charge';
	return [
		...taxed
			.filter(({ line }) => line.credit === 'blocked')
			.map(({ line, tax }) => ({
				ledger: { id: line.expenseLedgerId },
				locationId: at,
				debitPaise: tax,
				narration: line.what,
			})),
		...(claim ? [{ ledger: { role: 'input_gst_rcm' }, locationId: at, debitPaise: claim, narration }] : []),
		{
			ledger: { role: 'rcm_payable' },
			locationId: at,
			creditPaise: taxed.reduce((sum, { tax }) => sum + tax, 0),
			narration,
		},
	];
}

/** One entry of the reverse-charge list as a bill's lines are held against it. */
export interface ReverseChargeRule {
	key: string;
	/** SAC. */
	code: string;
	ratePercent: number;
	/** The expense ledgers such a service is booked to. */
	ledgerIds: readonly string[];
}

/**
 * The reverse-charge rules a line may fall under: by its SAC when it has one (machine hire on the rent ledger is not the
 * rent of a shop), else by the ledger it is booked to. Equipment is goods bought, never such a service.
 */
export function reverseChargeRulesFor<T extends ReverseChargeRule>(
	line: Pick<ExpenseBillLine, 'sac' | 'expenseLedgerId' | 'asset'>,
	rules: readonly T[],
): T[] {
	if (line.asset) return [];
	const sac = line.sac.trim();
	if (sac) return rules.filter((rule) => !!rule.code && (rule.code.startsWith(sac) || sac.startsWith(rule.code)));
	return rules.filter((rule) => rule.ledgerIds.includes(line.expenseLedgerId));
}

/** The first line the reverse-charge list may cover that nobody has answered for; null when every one is answered. */
export function reverseChargeUnanswered(
	lines: readonly ExpenseBillLine[],
	rules: readonly ReverseChargeRule[],
): ExpenseBillLine | null {
	return (
		lines.find(
			(line) =>
				!line.reverseCharge &&
				// The supplier charged GST on it: forward charge.
				!line.gstRatePct &&
				line.taxableINR > 0 &&
				reverseChargeRulesFor(line, rules).length > 0,
		) ?? null
	);
}

/**
 * The lines of a bill, each at the rate of the reverse-charge rule it falls under and every other as billed, with that
 * rule. One bill falls under one rule, because one self-invoice names one; a coded refusal when it names two, or one
 * that is not on the list that day. A supplier with no GSTIN charges no GST on its other lines; one registered for GST
 * may, but not on the same bill, because the bill then owes tax to the supplier and to the Government at once.
 */
export function underReverseCharge<T extends ReverseChargeRule>(
	lines: readonly ExpenseBillLine[],
	rules: readonly T[],
	registered = false,
):
	| { lines: ExpenseBillLine[]; rule: T | null }
	| 'use_self_invoice'
	| 'expense_bill_reverse_charge_mixed'
	| 'expense_bill_reverse_charge_two_rules'
	| 'expense_bill_reverse_charge_rule_unknown' {
	const keys = [...new Set(lines.flatMap((line) => line.reverseCharge?.ruleKey ?? []))];
	if (keys.length > 1) return 'expense_bill_reverse_charge_two_rules';
	const rule = keys.length ? rules.find((each) => each.key === keys[0]) : null;
	if (rule === undefined) return 'expense_bill_reverse_charge_rule_unknown';
	const charged = lines.some((line) => !line.reverseCharge?.ruleKey && line.gstRatePct > 0);
	if (charged && !registered) return 'use_self_invoice';
	if (charged && rule) return 'expense_bill_reverse_charge_mixed';
	return {
		rule,
		lines: lines.map((line) =>
			rule && line.reverseCharge?.ruleKey ? { ...line, gstRatePct: rule.ratePercent } : line,
		),
	};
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

/**
 * What a payment voucher takes off its bill, and gives back when it is cancelled (R5-09): the rupees that left, the
 * exchange difference (a bill abroad is settled at its own rate, whatever the bank or card took) and the TDS kept.
 */
export const voucherSettledINR = (
	voucher: Pick<PaymentVoucher, 'amountINR' | 'tdsINR'> & Partial<Pick<PaymentVoucher, 'exchangeINR'>>,
): number => roundMoney(voucher.amountINR + (voucher.exchangeINR ?? 0) + voucher.tdsINR);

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

/**
 * A bill paid before the books owed anything on it (B-04): the money that left is an advance on its own day (`paid`), and is
 * set against the bill on the bill's own (`against`). TDS taken with it is part of both. `settledINR`: what it takes off a
 * bill from abroad, at the bill's own rate; the exchange difference is then booked with the bill, not with the advance.
 */
export function paidBeforeBillPosting(
	payment: { amountINR: number; tdsINR: number; settledINR?: number | null },
	advancesLedgerId: string,
	paidFrom: { role: string } | { id: string },
): { paid: PostingLine[]; against: PostingLine[] } {
	const heldINR = roundMoney(payment.amountINR + payment.tdsINR);
	const [, ...left] = supplierPaymentPosting(payment.amountINR, paidFrom, payment.tdsINR);
	return {
		paid: [{ ledger: { id: advancesLedgerId }, debitPaise: paise(heldINR) }, ...left],
		against: foreignPaymentPosting(payment.settledINR ?? heldINR, heldINR, { id: advancesLedgerId }),
	};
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

/**
 * The days a bill was paid on through money given to its supplier ahead: advances are used oldest first, across all the
 * supplier's bills in the order they were set off, so these are the days of the advances this bill's set-offs drew on.
 */
export function advanceDaysOf(
	billId: string,
	advances: readonly { date: string; amountINR: number }[],
	setOffs: readonly { billId: string; date: string; amountINR: number }[],
): string[] {
	const byDay = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date);
	const left = [...advances].sort(byDay).map((advance) => ({ day: advance.date, paise: paise(advance.amountINR) }));
	const days = new Set<string>();
	for (const use of [...setOffs].sort(byDay)) {
		let need = paise(use.amountINR);
		for (const advance of left) {
			const taken = Math.min(need, advance.paise);
			advance.paise -= taken;
			need -= taken;
			if (taken && use.billId === billId) days.add(advance.day);
		}
	}
	return [...days];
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

/**
 * Audit fix F-12 (12 Dec 2026): money paid to a supplier abroad keeps its answer to the remittance rules (s.195 with
 * rule 37BB): Form 15CA's acknowledgement, the CA's 15CB certificate, or that neither was needed (an exempt purpose, a
 * card payment). Which one applies is the CA's answer to D12.8; that one is recorded is not a choice.
 */
export function remittanceAnswered(record: RemittanceRecord | null | undefined): boolean {
	return !!record && (record.notNeeded || !!record.form15caAck?.trim() || !!record.form15cbMediaId);
}

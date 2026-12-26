import type { RcmChoice, SelfInvoice, TaxRuleEntry } from '@saha-textile/contracts';

import { addDays, daysBetween } from '../purchasing/fiscal-year';
import { reverseChargeCovers, supplierBillStandsIn } from '../templates/reverse-charge-rules';
import { entryInForce, entryTestedOn } from '../templates/rule-lookup';

const paise = (rupees: number): number => Math.round(rupees * 100);
const rupees = (p: number): number => p / 100;

/**
 * Rule 47A: the last day a self-invoice is on time, `days` after the supply was received. The days are RS-GST's
 * `self_invoice_days` in force on the day received (owner lock, 12 Dec 2026: no law value in code); null days (no
 * limit in force, as before 1 November 2024): no last day.
 */
export function selfInvoiceDeadline(receivedOn: string, days: number | null): string | null {
	return days === null ? null : addDays(receivedOn, days);
}

/** Days left at which a draft counts as due soon: our own choice for the list and the overview, not the law's. */
const DUE_SOON_LEFT = 5;

/**
 * The days received whose drafts are due soon today, or late already: from the day Rule 47A's limit began to the one
 * whose last day is five days away. Null while no limit is in force: nothing is due.
 */
export function selfInvoicesDueSoon(
	rules: readonly TaxRuleEntry[],
	today: string,
): { from: string; to: string } | null {
	const entry = entryTestedOn(rules, 'self_invoice_days', { date: 'document_date', day: today });
	return entry?.days ? { from: entry.from, to: addDays(today, DUE_SOON_LEFT - entry.days) } : null;
}

/** "Made on day 20 of 30": the days since the supply was received (D3). */
export function selfInvoiceDay(receivedOn: string, day: string): number {
	return daysBetween(receivedOn, day);
}

/**
 * The tax we pay on a reverse-charge supply. Within our State it is CGST and SGST at half the rate each (each half
 * rounded to the paisa); from another State, IGST at the full rate.
 */
export function selfInvoiceTax(
	taxableINR: number,
	ratePercent: number,
	interState: boolean,
): Pick<SelfInvoice, 'cgstINR' | 'sgstINR' | 'igstINR' | 'taxINR' | 'totalINR'> {
	const taxable = paise(taxableINR);
	const half = Math.round((taxable * ratePercent) / 200);
	const igst = interState ? Math.round((taxable * ratePercent) / 100) : 0;
	const cgst = interState ? 0 : half;
	const tax = cgst * 2 + igst;
	return {
		cgstINR: rupees(cgst),
		sgstINR: rupees(cgst),
		igstINR: rupees(igst),
		taxINR: rupees(tax),
		totalINR: rupees(taxable + tax),
	};
}

/**
 * Why a reverse-charge supply can't be saved or issued: the supplier has a GSTIN and charges the tax on its own bill, for
 * the "What" is not one the list puts on the buyer whoever supplies it (or its own bill stands in for a self-invoice);
 * the "What" isn't on the list for that day and kind of company; or it was received in the future. Issuing late is
 * allowed and flagged, never refused.
 */
export function selfInvoiceProblems(input: {
	supplierGstin: string | null;
	choice: RcmChoice | null;
	receivedOn: string;
	today: string;
}): string[] {
	const problems: string[] = [];
	const { supplierGstin: gstin, choice } = input;
	if (gstin && (!choice || !reverseChargeCovers(choice, gstin) || supplierBillStandsIn(choice, gstin)))
		problems.push('supplier_has_gstin');
	if (!input.choice) problems.push('not_on_reverse_charge_list');
	if (input.receivedOn > input.today) problems.push('received_in_future');
	return problems;
}

const nextMonth = (month: string): string => {
	const [y, m] = month.split('-').map(Number) as [number, number];
	return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
};

/**
 * Audit C4-1.11: the day that puts a self-invoice's tax in a GST return, by the GST return rules (RS-GST-RETURNS
 * `rcm_tax_period`, on the self-invoice's own day): that day itself, or (`earliest`) the first payment's when it came
 * before. A return already filed is never moved: tax whose own period is filed goes to the first period after it that is
 * not, and tax already in a filed return (`current`) stays there.
 */
export function reverseChargeTaxDay(input: {
	issuedOn: string;
	/** The days the supplier was paid on, of the payments that stand. */
	paidOn: readonly string[];
	/** The day it counts on now; the self-invoice's own when just issued. */
	current: string;
	rules: readonly TaxRuleEntry[];
	/** Whether the GST return that holds a month (`YYYY-MM`) is filed. */
	filed: (month: string) => boolean;
}): string {
	const { issuedOn, current, filed } = input;
	if (filed(current.slice(0, 7))) return current;
	const first = [...input.paidOn].sort()[0];
	if (!first || first >= issuedOn || entryInForce(input.rules, 'rcm_tax_period', issuedOn)?.code !== 'earliest')
		return issuedOn;
	let month = first.slice(0, 7);
	while (month < issuedOn.slice(0, 7) && filed(month)) month = nextMonth(month);
	if (month === first.slice(0, 7)) return first;
	return month === issuedOn.slice(0, 7) ? issuedOn : `${month}-01`;
}

/**
 * Why a payment of a self-invoice can't carry its day: before the supply was received (money paid ahead is an advance
 * to the supplier), or after today. A payment made before the self-invoice was written keeps its own day.
 */
export function selfInvoicePaymentDayProblem(input: {
	paidOn: string;
	receivedOn: string;
	today: string;
}): string | null {
	if (input.paidOn > input.today) return 'paid_in_future';
	return input.paidOn < input.receivedOn ? 'paid_before_received' : null;
}

/**
 * A self-invoice has no supplier's bill number to know it by, so the same supply is known by its supplier, its
 * reverse-charge rule and the month it is for: the issued self-invoice that already has all three, or null. It is a
 * warning and never a bar: one landlord can rent out two shops, so a person may go on with a reason. A cancelled one
 * and a draft don't count.
 */
export function sameSupplySelfInvoice(
	draft: Pick<SelfInvoice, 'id' | 'supplierId' | 'rule' | 'forMonth'>,
	others: readonly SelfInvoice[],
): SelfInvoice | null {
	return (
		others.find(
			(other) =>
				other.status === 'issued' &&
				other.id !== draft.id &&
				other.supplierId === draft.supplierId &&
				other.rule.key === draft.rule.key &&
				other.forMonth === draft.forMonth,
		) ?? null
	);
}

type PostingRow = { role: string; debitPaise?: number; creditPaise?: number };

/**
 * Issuing a self-invoice (posting rules, "Self-invoice (reverse charge)"): the expense of the rule's role and the input
 * tax under reverse charge (claimable once the tax is paid), against the supplier for the value and the reverse-charge
 * tax payable for the tax.
 */
export function selfInvoicePosting(invoice: Pick<SelfInvoice, 'rule' | 'taxableINR' | 'taxINR'>): PostingRow[] {
	const rows: PostingRow[] = [
		{ role: invoice.rule.expenseRole, debitPaise: paise(invoice.taxableINR) },
		{ role: 'creditors_control', creditPaise: paise(invoice.taxableINR) },
	];
	if (invoice.taxINR > 0)
		rows.splice(
			1,
			0,
			{ role: 'input_gst_rcm', debitPaise: paise(invoice.taxINR) },
			{ role: 'rcm_payable', creditPaise: paise(invoice.taxINR) },
		);
	return rows;
}

/** Paying the supplier of a self-invoice: the supplier is settled against the cash or bank ledger paid from. */
export function supplierPaymentPosting(
	amountINR: number,
	paidFrom: { role: string } | { id: string },
	tdsINR = 0,
): { ledger: { role: string } | { id: string }; debitPaise?: number; creditPaise?: number }[] {
	// Brief 26 B2: TDS deducted settles the bill too; it waits in TDS payable for the challan.
	return [
		{ ledger: { role: 'creditors_control' }, debitPaise: paise(amountINR) + paise(tdsINR) },
		{ ledger: paidFrom, creditPaise: paise(amountINR) },
		...(tdsINR > 0 ? [{ ledger: { role: 'tds_payable' }, creditPaise: paise(tdsINR) }] : []),
	];
}

/** A self-invoice can be cancelled by a super admin before anything is paid on it, while its month isn't filed. */
export function selfInvoiceCancelProblems(
	invoice: Pick<SelfInvoice, 'status' | 'paidINR'>,
	checks: { superAdmin: boolean; monthFiled: boolean },
): string[] {
	const problems: string[] = [];
	if (invoice.status !== 'issued') problems.push('self_invoice_not_issued');
	if (!checks.superAdmin) problems.push('only_super_admin');
	if (invoice.paidINR > 0) problems.push('self_invoice_paid');
	if (checks.monthFiled) problems.push('month_filed');
	return problems;
}

/**
 * A payment voucher is cancelled by a super admin while its month is open for its cash or bank part; the bill is then
 * owed again and the payment's posting reversed.
 */
export function paymentVoucherCancelProblems(
	voucher: { status: 'paid' | 'cancelled' },
	checks: { superAdmin: boolean; monthLocked: boolean },
): string[] {
	const problems: string[] = [];
	if (voucher.status === 'cancelled') problems.push('payment_voucher_cancelled');
	if (!checks.superAdmin) problems.push('only_super_admin');
	if (checks.monthLocked) problems.push('month_locked');
	return problems;
}

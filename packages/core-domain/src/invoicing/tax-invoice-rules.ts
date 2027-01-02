import type { TaxInvoiceLine, TaxRuleEntry } from '@saha-textile/contracts';

import { closingTotalPaise, type PapersBefore, runningTotalPaise } from '../orders/whole-rupees';
import { hsnRateOn } from '../templates/law-values';

/**
 * Tax invoice rules (accounts brief D1, D3; owner-approved 2026-11-23). Pure: the API builds and checks every
 * invoice with them. Each line's GST rate comes from RS-HSN-RATES (owner lock 12 Dec 2026: no rate, band or date in
 * code): the entry in force on the day of supply for the line's HSN and its price, tax included (`hsnRateOn`); an HSN
 * the rule set does not cover has no rate, so the invoice is refused until one is known.
 */

const paise = (inr: number): number => Math.round(inr * 100);
const rupees = (p: number): number => p / 100;

export interface InvoiceLineInput {
	lineId: string;
	sku: string;
	title: string;
	hsn: string | null;
	quantity: number;
	unit: 'PCS' | 'MTR';
	/** What the buyer paid for the line, tax included, after its share of discounts. */
	lineTotalINR: number;
}

export type InvoiceProblem = 'hsn_missing' | 'hsn_rate_missing' | 'no_lines';

/**
 * The invoice's lines and totals from tax-included line totals: each line's tax is taken out of its price at its
 * rate (taxable = total ÷ (1 + rate)), split into CGST and SGST in the seller's State, IGST to another State. The
 * shipping charge is taxed at the highest rate on the invoice (a composite supply follows its principal goods).
 */
export function buildInvoiceLines(
	lines: readonly InvoiceLineInput[],
	/**
	 * `on`: the day of supply, which picks the rates in force (audit F-08). `rates`: RS-HSN-RATES as the company has it
	 * installed (the API reads it). `zeroRated`: an export under a LUT (decision 7): each line keeps its rate but charges
	 * no tax, the whole price its value.
	 */
	options: {
		interState: boolean;
		shippingINR: number;
		composition?: boolean;
		on: string;
		rates: readonly TaxRuleEntry[];
		zeroRated?: boolean;
	},
): { problems: { lineId: string; problem: InvoiceProblem }[]; lines: TaxInvoiceLine[]; totals: InvoiceTotals } {
	const problems: { lineId: string; problem: InvoiceProblem }[] = [];
	const out: TaxInvoiceLine[] = [];
	for (const line of lines) {
		if (!line.hsn) {
			problems.push({ lineId: line.lineId, problem: 'hsn_missing' });
			continue;
		}
		const unitPriceINR = line.quantity > 0 ? line.lineTotalINR / line.quantity : 0;
		// Fabric is kept in tenths of a metre; its rate band is read on the price per metre. A composition seller's
		// bill of supply charges no tax: the whole price is the value.
		const rate = options.composition
			? 0
			: hsnRateOn(options.rates, line.hsn, line.unit === 'MTR' ? unitPriceINR * 10 : unitPriceINR, options.on);
		if (rate === null) {
			problems.push({ lineId: line.lineId, problem: 'hsn_rate_missing' });
			continue;
		}
		out.push({
			...splitTax(line.lineTotalINR, options.zeroRated ? 0 : rate, options.interState),
			...lineFacts(line, line.hsn, unitPriceINR, rate),
		});
	}
	if (!lines.length) problems.push({ lineId: '', problem: 'no_lines' });
	const shippingRate = options.zeroRated ? 0 : Math.max(0, ...out.map((l) => l.ratePercent));
	const shipping = options.shippingINR > 0 ? splitTax(options.shippingINR, shippingRate, options.interState) : null;
	return { problems, lines: out, totals: invoiceTotals(out, shipping) };
}

/**
 * A line's quantity as a document shows it (print, e-invoice, e-way bill, returns): metres for fabric, which the books
 * keep in tenths of a metre so lengths add up exactly, and pieces as they are. "2.5 m", never "25".
 */
export function documentQuantity(line: Pick<TaxInvoiceLine, 'quantity' | 'unit'>): number {
	return line.unit === 'MTR' ? line.quantity / 10 : line.quantity;
}

/** The quantity with its unit, as a document prints it: "2.5 m" or "3 pc". */
export function documentQuantityText(line: Pick<TaxInvoiceLine, 'quantity' | 'unit'>): string {
	return `${documentQuantity(line)} ${line.unit === 'MTR' ? 'm' : 'pc'}`;
}

/** The tax-included rate a document shows: per metre for fabric, per piece otherwise. */
export function documentUnitPrice(
	line: Pick<TaxInvoiceLine, 'quantity' | 'unit' | 'unitPriceINR' | 'totalINR'>,
): number {
	return line.unit === 'MTR' && line.quantity > 0
		? rupees(Math.round(paise(line.totalINR) / documentQuantity(line)))
		: line.unitPriceINR;
}

function lineFacts(line: InvoiceLineInput, hsn: string, unitPriceINR: number, rate: number) {
	return {
		lineId: line.lineId,
		sku: line.sku,
		title: line.title,
		hsn,
		quantity: line.quantity,
		unit: line.unit,
		unitPriceINR: rupees(paise(unitPriceINR)),
		ratePercent: rate,
	};
}

/**
 * A tax-included amount split at a rate into taxable value and CGST + SGST (same State) or IGST, in paise. CGST and
 * SGST are each levied at half the rate on the same value, so within a State each is the half rate's tax to the
 * nearest paisa and always the same figure; the taxable value is what is left, so the three still add up to the
 * amount (audit F-13: the odd paisa no longer always goes to SGST).
 */
export function splitTax(totalINR: number, rate: number, interState: boolean) {
	const total = paise(totalINR);
	if (interState) {
		const taxable = Math.round((total * 100) / (100 + rate));
		return {
			taxableINR: rupees(taxable),
			cgstINR: 0,
			sgstINR: 0,
			igstINR: rupees(total - taxable),
			totalINR: rupees(total),
		};
	}
	const half = Math.round((total * rate) / (2 * (100 + rate)));
	return {
		taxableINR: rupees(total - 2 * half),
		cgstINR: rupees(half),
		sgstINR: rupees(half),
		igstINR: 0,
		totalINR: rupees(total),
	};
}

export interface InvoiceTotals {
	taxableINR: number;
	cgstINR: number;
	sgstINR: number;
	igstINR: number;
	shippingINR: number;
	roundOffINR: number;
	totalINR: number;
}

function invoiceTotals(lines: readonly TaxInvoiceLine[], shipping: ReturnType<typeof splitTax> | null): InvoiceTotals {
	const sum = (pick: (l: { taxableINR: number; cgstINR: number; sgstINR: number; igstINR: number }) => number) =>
		[...lines, ...(shipping ? [shipping] : [])].reduce((s, l) => s + paise(pick(l)), 0);
	const taxable = sum((l) => l.taxableINR);
	const cgst = sum((l) => l.cgstINR);
	const sgst = sum((l) => l.sgstINR);
	const igst = sum((l) => l.igstINR);
	const exact = taxable + cgst + sgst + igst;
	const rounded = Math.round(exact / 100) * 100;
	return {
		taxableINR: rupees(taxable),
		cgstINR: rupees(cgst),
		sgstINR: rupees(sgst),
		igstINR: rupees(igst),
		shippingINR: shipping ? shipping.totalINR : 0,
		roundOffINR: rupees(rounded - exact),
		totalINR: rupees(rounded),
	};
}

/** What an order's issued tax invoices add up to: their exact amounts, and the whole rupees they state. */
export function invoicesBefore(issued: readonly { totalINR: number; roundOffINR: number }[]): PapersBefore {
	return issued.reduce(
		(sum, invoice) => ({
			exactPaise: sum.exactPaise + paise(invoice.totalINR) - paise(invoice.roundOffINR),
			totalPaise: sum.totalPaise + paise(invoice.totalINR),
		}),
		{ exactPaise: 0, totalPaise: 0 },
	);
}

/**
 * The totals of a tax invoice of a whole-rupee order, with the order's invoices issued before it (Order to Invoice
 * brief: "the second invoice’s Round off takes the difference, always under ₹1"). The running total is rounded, so
 * the order's invoices always come to what the order asks, from any number of places, and each Round off row is under
 * ₹1. `issued`: the order's issued tax invoices, a cancelled one left out.
 */
export function runningInvoiceTotals(
	totals: InvoiceTotals,
	issued: readonly { totalINR: number; roundOffINR: number }[],
): InvoiceTotals {
	const exact = paise(totals.taxableINR) + paise(totals.cgstINR) + paise(totals.sgstINR) + paise(totals.igstINR);
	const total = runningTotalPaise(exact, invoicesBefore(issued));
	return { ...totals, roundOffINR: rupees(total - exact), totalINR: rupees(total) };
}

/**
 * The last tax invoice of a whole-rupee order closes the order to the rupee (Order to Invoice brief, approved
 * 22 Dec 2026: "When the pieces have paise, the second invoice’s Round off takes the difference, always under ₹1"):
 * its total is what the order's invoices must come to together (the order money rule's `invoicesINR`) less the
 * invoices issued before it, and its Round off row takes the difference. `closeToINR` null: any other invoice, which
 * rounds its own total. A figure more than a rupee from the invoice's own rounding is never taken.
 *
 * No invoice is made by this rule: `runningInvoiceTotals` is the one the API issues by.
 */
export function closingInvoiceTotals(totals: InvoiceTotals, closeToINR: number | null): InvoiceTotals {
	const exact = paise(totals.taxableINR) + paise(totals.cgstINR) + paise(totals.sgstINR) + paise(totals.igstINR);
	const total = closingTotalPaise(exact, closeToINR === null ? null : paise(closeToINR));
	return { ...totals, roundOffINR: rupees(total - exact), totalINR: rupees(total) };
}

/**
 * The invoice's posting (accounts brief Q, posting rules): the customer's advance as far as it goes, then the debtor; sales,
 * output CGST/SGST or IGST and rounding on the other side; and cost of goods sold against stock in hand.
 *
 * A row of ₹0 is left out, as a voucher takes none (`line_zero`): goods a coupon or promotional gift card money paid in
 * full sell for ₹0, and only their cost moves. Without a known cost nothing moves and there is no row: no entry is made.
 */
export function invoicePosting(input: {
	totals: InvoiceTotals;
	/** What the customer's advance still holds for this order (Postings and Convert brief P1): used first. */
	advanceINR: number;
	costINR: number;
}): { role: string; debitPaise?: number; creditPaise?: number }[] {
	const t = input.totals;
	const total = paise(t.totalINR);
	const advance = Math.min(total, paise(input.advanceINR));
	const rows: { role: string; debitPaise?: number; creditPaise?: number }[] = [];
	if (advance > 0) rows.push({ role: 'customer_advances', debitPaise: advance });
	if (total > advance) rows.push({ role: 'debtors_control', debitPaise: total - advance });
	const sales = paise(t.taxableINR);
	if (sales > 0) rows.push({ role: 'sales', creditPaise: sales });
	const taxes = [
		['output_cgst', t.cgstINR],
		['output_sgst', t.sgstINR],
		['output_igst', t.igstINR],
	] as const;
	for (const [role, amount] of taxes) if (amount) rows.push({ role, creditPaise: paise(amount) });
	const round = paise(t.roundOffINR);
	if (round > 0) rows.push({ role: 'rounding_off', creditPaise: round });
	if (round < 0) rows.push({ role: 'rounding_off', debitPaise: -round });
	const cost = paise(input.costINR);
	if (cost > 0) {
		rows.push({ role: 'cost_of_goods_sold', debitPaise: cost });
		rows.push({ role: 'stock_in_hand', creditPaise: cost });
	}
	return rows;
}

import type { PaymentMode, PaymentVoucher, SelfInvoice, TdsDeduction } from '@saha-textile/contracts';
import {
	VOUCHER_TITLES,
	gstStateName,
	istDay,
	moneyMovedDay,
	paperDay,
	roundMoney,
	rupeesInWords,
} from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import type { DocumentData } from './document-data';
import { money } from './record-prints';

/** How a payment was made, as a voucher prints it. */
export const PAYMENT_MODE_WORDS: Record<PaymentMode, string> = {
	bank_transfer: 'Bank transfer',
	upi: 'UPI',
	cheque: 'Cheque',
	cash: 'Cash',
};

const state = (code: string) => `${gstStateName(code) ?? code} (${code})`;

/**
 * D2 print (Rule 47A): the supply on which we pay the tax ourselves: from a supplier with no GST registration, or a
 * service the list puts on the buyer whoever supplies it, whose supplier's GSTIN then prints (NB-09).
 */
export function selfInvoiceData(invoice: SelfInvoice, seller: { name: string; lines: string[] }): DocumentData {
	const taxLabel = invoice.interState ? 'IGST' : 'CGST + SGST';
	const number = invoice.number ?? 'Draft';
	const date = longDate(invoice.date ?? invoice.receivedOn);
	const gstin = invoice.supplierGstin ?? null;
	const { rule } = invoice;
	// R5-32: a bill from abroad may hold services at several rates: each stands on a line of its own, with its rate.
	const rateLines = invoice.rateLines ?? [];
	const lines =
		rateLines.length > 1
			? rateLines.map((line) => ({ ...line, item: `${rule.name} · ${taxLabel} ${line.ratePercent}%` }))
			: [{ item: rule.name, code: rule.code, taxableINR: invoice.taxableINR, taxINR: invoice.taxINR }];
	return {
		doc: 'selfInvoice',
		title: 'Self-invoice',
		number,
		date,
		seller,
		values: {
			selfInvoiceNo: number,
			date,
			placeOfSupply: state(invoice.placeOfSupply),
			rcmNote: `Tax payable on reverse charge: Yes. ${gstin ? 'The buyer pays the tax on this service whoever supplies it.' : 'Bought from an unregistered supplier.'}`,
			amountInWords: rupeesInWords(invoice.totalINR),
		},
		parties: {
			supplier: {
				heading: gstin ? 'Supplier' : 'Supplier (unregistered)',
				lines: [invoice.supplierName, invoice.supplierAddress, gstin ? `GSTIN ${gstin}` : ''].filter(Boolean),
			},
		},
		taxHeading: taxLabel,
		rows: lines.map((line, index) => ({
			kind: 'line' as const,
			depth: 0 as const,
			cells: {
				index: String(index + 1),
				item: line.item,
				hsn: line.code,
				qty: '1',
				rate: money(line.taxableINR),
				taxable: money(line.taxableINR),
				tax: money(line.taxINR),
			},
		})),
		totals: {
			totals: [
				{ label: 'Taxable value', value: money(invoice.taxableINR) },
				{ label: `${taxLabel} (reverse charge)`, value: money(invoice.taxINR) },
				{ label: 'Total', value: money(invoice.totalINR) },
			],
		},
	};
}

/**
 * D3, D4 print (Rule 52): who was paid, how, against what; the reverse-charge tax where it applies. Revision 6, C4:
 * when TDS was deducted, the bill amount it settles and the TDS with its section, rate and base print above it.
 *
 * Numbering review, 23 Dec 2026 (N4, N7): the title is the paper's own, a GST payment voucher or a supplier payment
 * (one issued before the two were split is a payment voucher). The date is the paper's one date by core `PAPER_KINDS`
 * (the day it is issued), with the day it was paid beside it when that is another day.
 */
export function paymentVoucherData(
	voucher: PaymentVoucher,
	seller: { name: string; lines: string[] },
	tds: TdsDeduction | null = null,
	/**
	 * What the ledger it left from is called today, for a voucher from before it kept the name itself (`paidFromName`);
	 * null when the payment names none.
	 */
	paidFromToday: string | null = null,
): DocumentData {
	const paidFrom = voucher.paidFromName ?? paidFromToday;
	const paper = voucher.paper ?? 'paymentVoucher';
	const issuedOn = istDay(voucher.createdAt);
	const day = paperDay(paper, voucher.date, issuedOn);
	const paidOn = moneyMovedDay(paper, voucher.date, issuedOn);
	return {
		doc: 'paymentVoucher',
		title: VOUCHER_TITLES[paper],
		number: voucher.number,
		date: longDate(day),
		seller,
		values: {
			voucherNo: voucher.number,
			date: paidOn ? `${longDate(day)} (paid on ${longDate(paidOn)})` : longDate(day),
			against: voucher.against.number,
			amount: money(voucher.amountINR),
			method: paidFrom
				? `${PAYMENT_MODE_WORDS[voucher.mode]}, from ${paidFrom}`
				: PAYMENT_MODE_WORDS[voucher.mode],
			reference: voucher.reference ?? '',
			rcmTax:
				voucher.reverseChargeTaxINR === null
					? ''
					: `${money(voucher.reverseChargeTaxINR)} paid by us under reverse charge`,
			amountInWords: rupeesInWords(voucher.amountINR),
			billAmount: tds ? money(roundMoney(voucher.amountINR + tds.amountINR)) : '',
			tdsDeducted: tds
				? `${money(tds.amountINR)} · s.${tds.code} ${tds.name} (${tds.ratePercent}%) on ${money(tds.taxedINR ?? tds.baseINR)}`
				: '',
		},
		parties: {
			payee: { heading: 'Paid to', lines: [voucher.payeeName, voucher.payeeAddress].filter(Boolean) },
		},
	};
}

import { INVOICE_COPY_LABELS, type InvoiceAddress, type InvoiceCopy, type TaxInvoice } from '@saha-textile/contracts';
import {
	documentQuantityText,
	documentUnitPrice,
	exportEndorsement,
	gstPlaceName,
	invoiceAddressText,
	rupeesInWords,
} from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import type { DocumentData, DocumentRow } from './document-data';
import { money } from './record-prints';

/** The declaration our invoices print above the signature (a supplementary invoice offers the same words). */
export const INVOICE_DECLARATION =
	'We declare that this document shows the actual price of the goods described and that all particulars are true and correct.';

/** The e-invoice facts printed in the band when the invoice has an IRN (addendum 2, EI8). */
export interface InvoiceEDocs {
	irn: string | null;
	ackNo: string | null;
	ackDate: string | null;
	signedQrSvg: string | null;
	ewayBill: string | null;
}

/**
 * The Payment line of a tax invoice on credit while money is still due on its order (picture 22). The days and the due
 * day are the invoice's own, kept as issued.
 */
export function creditPaymentLine(credit: NonNullable<TaxInvoice['credit']>): string {
	const days = credit.days === 1 ? '1 day’s credit' : `${credit.days} days’ credit`;
	return `Not paid yet · on ${days} · payment due by ${longDate(credit.dueOn)}`;
}

/** "Shipped to" when the parcel goes to another address than the billed one: who is named there, the address, its State. */
export const shippedToLines = (address: InvoiceAddress): string[] =>
	[address.name, invoiceAddressText(address), address.stateCode ? gstPlaceName(address.stateCode) : ''].filter(
		Boolean,
	);

/**
 * A tax invoice as its print reads it (accounts brief D1, AE5): one of the three Rule 48 copies, the HSN summary,
 * and the IRN band only when the invoice has an IRN. "Rates wait for the CA" is marked on the admin screens (the
 * order's invoice card and the invoice's Checks), never on the buyer's copy.
 */
export function taxInvoiceData(
	invoice: TaxInvoice,
	seller: { name: string; lines: string[] },
	copy: InvoiceCopy,
	edocs: InvoiceEDocs | null,
	/**
	 * The bill's salesman, by name only, as the order keeps it (Salesman and commission brief, S15, picture f4): every
	 * counter bill has one, whether Sales commission was on or off. Bills not made at a counter have none and leave the
	 * line out (R3-4), as do counter bills made before salesmen were kept.
	 */
	salesman: string | null = null,
	/**
	 * The Payment line of an invoice on credit that is not paid yet (Order to Invoice brief, picture 22): "Not paid yet
	 * · on 30 days’ credit · payment due by 21 Jan 2027" (`creditPaymentLine`). Null: no Payment line, as on every paid
	 * invoice.
	 */
	payment: string | null = null,
): DocumentData {
	const rows: DocumentRow[] = invoice.lines.map((line, index) => ({
		kind: 'line',
		depth: 0,
		cells: {
			index: String(index + 1),
			item: line.title,
			hsn: line.hsn,
			qty: documentQuantityText(line),
			rate: money(documentUnitPrice(line)),
			taxable: money(line.taxableINR),
			gstRate: `${line.ratePercent}%`,
			tax: money(line.cgstINR + line.sgstINR + line.igstINR),
			amount: money(line.totalINR),
		},
		sku: line.sku,
	}));
	const byHsn = new Map<string, { hsn: string; taxable: number; tax: number; rate: number }>();
	for (const line of invoice.lines) {
		const key = `${line.hsn}@${line.ratePercent}`;
		const row = byHsn.get(key) ?? { hsn: line.hsn, taxable: 0, tax: 0, rate: line.ratePercent };
		row.taxable += line.taxableINR;
		row.tax += line.cgstINR + line.sgstINR + line.igstINR;
		byHsn.set(key, row);
	}
	// A bill of supply (composition) shows no tax at all.
	const taxRows = invoice.billOfSupply
		? []
		: invoice.interState
			? [{ label: 'IGST', value: money(invoice.igstINR) }]
			: [
					{ label: 'CGST', value: money(invoice.cgstINR) },
					{ label: 'SGST', value: money(invoice.sgstINR) },
				];
	const party = (name: string, gstin: string | null, address: string, code: string, taxId: string | null = null) =>
		[
			name,
			address,
			gstPlaceName(code),
			...(gstin ? [`GSTIN ${gstin}`] : []),
			...(taxId ? [`Tax ID ${taxId}`] : []),
		].filter(Boolean);
	return {
		doc: 'taxInvoice',
		title: invoice.billOfSupply ? 'Bill of supply' : 'Tax invoice',
		number: invoice.number,
		date: longDate(invoice.date),
		seller,
		...(edocs?.signedQrSvg ? { qrSvg: edocs.signedQrSvg } : {}),
		values: {
			copyLabel: INVOICE_COPY_LABELS[copy],
			invoiceNo: invoice.number,
			invoiceDate: longDate(invoice.date),
			orderNo: invoice.orderNumber,
			// As the invoice keeps it, never read from the order: one issued without it prints without it again.
			...(invoice.orderDate ? { orderDate: longDate(invoice.orderDate) } : {}),
			...(salesman ? { salesman } : {}),
			placeOfSupply: gstPlaceName(invoice.placeOfSupply),
			reverseCharge: 'No',
			amountInWords: rupeesInWords(invoice.totalINR),
			...(payment ? { payment } : {}),
			...(edocs?.irn ? { irn: edocs.irn } : {}),
			...(edocs?.ackNo ? { ackNo: edocs.ackNo } : {}),
			...(edocs?.ackDate ? { ackDate: edocs.ackDate } : {}),
			...(edocs?.ewayBill ? { ewayBill: edocs.ewayBill } : {}),
		},
		parties: {
			billTo: {
				heading: 'Billed to',
				lines: party(
					invoice.buyer.name,
					invoice.buyer.gstin,
					invoice.buyer.address,
					invoice.buyer.stateCode,
					invoice.buyer.taxId,
				),
			},
			shipTo: {
				heading: 'Shipped to',
				lines: invoice.shippedTo
					? shippedToLines(invoice.shippedTo)
					: party(invoice.buyer.name, null, invoice.buyer.address, invoice.placeOfSupply),
			},
		},
		// A bill of supply (composition) shows no GST rate, tax or tax summary.
		...(invoice.billOfSupply
			? { hideColumns: ['gstRate', 'tax'] }
			: { taxHeading: invoice.interState ? 'IGST' : 'CGST + SGST' }),
		rows,
		hsnSummary: (invoice.billOfSupply ? [] : [...byHsn.values()]).map((row) => ({
			hsn: row.hsn,
			taxable: money(row.taxable),
			rate: `${row.rate}%`,
			tax: money(row.tax),
		})),
		totals: {
			totals: [
				{ label: 'Taxable value', value: money(invoice.taxableINR) },
				...taxRows,
				...(invoice.shippingINR ? [{ label: 'Delivery (incl. GST)', value: money(invoice.shippingINR) }] : []),
				{ label: 'Total', value: money(invoice.totalINR) },
			],
			roundOff: [{ label: 'Round off', value: money(invoice.roundOffINR) }],
		},
		signatures: {
			// Decision 7: an export invoice opens its declaration with the Rule 46 endorsement (and its LUT).
			declaration: `${invoice.export ? `${exportEndorsement(invoice.export)} ` : ''}${
				invoice.billOfSupply
					? 'Composition taxable person, not eligible to collect tax on supplies. We declare that this document shows the actual price of the goods described and that all particulars are true and correct.'
					: INVOICE_DECLARATION
			}`,
		},
	};
}

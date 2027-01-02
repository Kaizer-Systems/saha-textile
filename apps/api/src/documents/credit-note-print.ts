import {
	INVOICE_COPY_LABELS,
	type CreditNote,
	type CreditNoteLine,
	type DebitNote,
	type OrderReturn,
	type ReturnOutcome,
	type ReturnReason,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	documentQuantityText,
	documentUnitPrice,
	gstPlaceName,
	istDay,
	partOfInvoice,
	rupeesInWords,
} from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import type { DocumentData, DocumentRow } from './document-data';
import { money } from './record-prints';
import { INVOICE_DECLARATION, shippedToLines } from './tax-invoice-print';

/** Owner, 7 Dec 2026: a rupee refund put in the shop wallet because the buyer asked prints these words. */
export const WALLET_AT_REQUEST_WORDS = 'Refunded to your shop wallet at your request';

const REFUND_WORDS: Record<CreditNote['refundTo'], string> = {
	original_payment: 'The original payment',
	bank_transfer: 'A bank transfer to the customer',
	customer_account: 'Kept on the customer’s account',
	wallet: WALLET_AT_REQUEST_WORDS,
};

/** Where the note's money went, or goes: the wallet at the buyer's request once Refund now recorded it, else as set. */
const refundWords = (note: Pick<CreditNote, 'refundTo' | 'refund'>): string =>
	note.refund?.buyerAsked ? WALLET_AT_REQUEST_WORDS : REFUND_WORDS[note.refundTo];

/** A return's reason as a credit note prints it (Rule 53: the reason in words). */
export const REASON_WORDS: Record<ReturnReason, string> = {
	damaged_on_arrival: 'Damaged on arrival',
	wrong_item: 'Wrong item sent',
	not_as_described: 'Not as described',
	size_or_fit: 'Size or fit',
	changed_mind: 'Changed their mind',
	other: 'Returned for another reason',
};

const CONDITION_WORDS: Record<ReturnOutcome, string> = {
	restock: 'Back to stock (for sale)',
	damaged: 'Damaged, kept (not for sale)',
	write_off: 'Written off',
};

type Note = Pick<
	CreditNote,
	'lines' | 'interState' | 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR' | 'roundOffINR' | 'totalINR' | 'buyer'
>;

/** The lines, HSN summary and totals a credit or debit note prints, from its own lines (B4 print). */
function noteBody(note: Note, totalLabel: string) {
	const rows: DocumentRow[] = note.lines.map((line: CreditNoteLine, index) => ({
		kind: 'line',
		depth: 0,
		cells: {
			index: String(index + 1),
			item: line.delivery ? 'Delivery charge share' : line.title,
			hsn: line.hsn,
			qty: line.delivery ? '—' : documentQuantityText(line),
			rate: money(line.delivery ? line.unitPriceINR : documentUnitPrice(line)),
			taxable: money(line.taxableINR),
			gstRate: `${line.ratePercent}%`,
			tax: money(line.cgstINR + line.sgstINR + line.igstINR),
			amount: money(line.totalINR),
		},
		sku: line.sku,
	}));
	const byHsn = new Map<string, { hsn: string; taxable: number; tax: number; rate: number }>();
	for (const line of note.lines.filter((l) => !l.delivery)) {
		const key = `${line.hsn}@${line.ratePercent}`;
		const row = byHsn.get(key) ?? { hsn: line.hsn, taxable: 0, tax: 0, rate: line.ratePercent };
		row.taxable += line.taxableINR;
		row.tax += line.cgstINR + line.sgstINR + line.igstINR;
		byHsn.set(key, row);
	}
	const taxRows = note.interState
		? [{ label: 'IGST', value: money(note.igstINR) }]
		: [
				{ label: 'CGST', value: money(note.cgstINR) },
				{ label: 'SGST', value: money(note.sgstINR) },
			];
	return {
		taxHeading: note.interState ? 'IGST' : 'CGST + SGST',
		rows,
		hsnSummary: [...byHsn.values()].map((row) => ({
			hsn: row.hsn,
			taxable: money(row.taxable),
			rate: `${row.rate}%`,
			tax: money(row.tax),
		})),
		totals: {
			totals: [
				{ label: 'Taxable value', value: money(note.taxableINR) },
				...taxRows,
				{ label: totalLabel, value: money(note.totalINR) },
			],
			roundOff: [{ label: 'Round off', value: money(note.roundOffINR) }],
		},
	};
}

const buyerLines = (buyer: Note['buyer']) =>
	[buyer.name, buyer.address, gstPlaceName(buyer.stateCode), ...(buyer.gstin ? [`GSTIN ${buyer.gstin}`] : [])].filter(
		Boolean,
	);

/** Date rules, QG: what a commercial note says about GST, on the credit note and on the debit note undoing one. */
export const GST_NOT_REDUCED =
	'Not reduced: this note was made after the last day a credit note can lower GST. A buyer registered for GST keeps the input tax taken on the invoice.';
export const GST_NOT_CHANGED = 'Not changed: the commercial credit note this undoes did not reduce it.';

/** What a commercial credit note and the debit note undoing one print alike: the pieces at what was paid, no GST shown. */
function commercialNoteData(
	note: CreditNote | DebitNote,
	seller: { name: string; lines: string[] },
	own: { title: string; values: Record<string, string>; heading: string; totalLabel: string },
): DocumentData {
	const number = note.number ?? 'Draft';
	return {
		doc: 'commercialNote',
		title: own.title,
		number,
		date: longDate(note.date),
		seller,
		values: {
			noteNo: number,
			noteDate: longDate(note.date),
			originalInvoiceNo: note.invoiceNumber,
			...(note.invoiceDate ? { originalInvoiceDate: longDate(note.invoiceDate) } : {}),
			amountInWords: rupeesInWords(note.totalINR),
			...own.values,
		},
		parties: { billTo: { heading: own.heading, lines: buyerLines(note.buyer) } },
		// A line that gives nothing back (the ₹0 share of the delivery) says nothing here.
		rows: note.lines
			.filter((line) => !line.delivery || line.totalINR > 0)
			.map((line, index) => ({
				kind: 'line' as const,
				depth: 0,
				cells: {
					index: String(index + 1),
					item: line.delivery ? 'Delivery charge share' : line.title,
					qty: line.delivery ? '—' : documentQuantityText(line),
					rate: money(line.delivery ? line.unitPriceINR : documentUnitPrice(line)),
					amount: money(line.totalINR),
				},
				sku: line.sku,
			})),
		totals: {
			totals: [{ label: own.totalLabel, value: money(note.totalINR) }],
			roundOff: note.roundOffINR ? [{ label: 'Round off', value: money(note.roundOffINR) }] : [],
		},
	};
}

/** The format a credit note prints on: a commercial one has its own (date rules, QG). */
export const creditNoteFormat = (note: Pick<CreditNote, 'commercial'>): 'creditNote' | 'commercialNote' =>
	note.commercial ? 'commercialNote' : 'creditNote';

/** A credit note as its print reads it (Rule 53 particulars): which invoice it quotes, why, and where the money goes. */
export function creditNoteData(note: CreditNote, seller: { name: string; lines: string[] }): DocumentData {
	const number = note.number ?? 'Draft';
	if (note.commercial)
		return commercialNoteData(note, seller, {
			title: 'Commercial credit note',
			heading: 'To',
			totalLabel: 'Credited',
			values: { reason: note.reason, refundTo: refundWords(note), gstNote: GST_NOT_REDUCED },
		});
	return {
		doc: 'creditNote',
		title: 'Credit note',
		number,
		date: longDate(note.date),
		seller,
		values: {
			noteNo: number,
			noteDate: longDate(note.date),
			originalInvoiceNo: note.invoiceNumber,
			originalInvoiceDate: longDate(note.invoiceDate),
			placeOfSupply: gstPlaceName(note.placeOfSupply),
			reason: note.reason,
			refundTo: refundWords(note),
			amountInWords: rupeesInWords(note.totalINR),
		},
		parties: { billTo: { heading: 'Billed to', lines: buyerLines(note.buyer) } },
		...noteBody(note, 'Credited'),
	};
}

/**
 * A debit note undoing a credit note (B5, B9): the same lines, quoting the invoice and the note it undoes. `payment` is a
 * supplementary invoice's Payment line (`supplementaryPaymentLine`), null while its charge isn't paid; no other debit
 * note has one.
 */
export function debitNoteData(
	note: DebitNote,
	seller: { name: string; lines: string[] },
	payment: string | null = null,
): DocumentData {
	const format = debitNoteFormat(note);
	if (format === 'supplementaryInvoice') return supplementaryInvoiceData(note, seller, payment);
	const reason = `${note.reason} (undoes ${note.commercial ? 'commercial ' : ''}credit note ${note.creditNoteNumber})`;
	if (format === 'commercialNote')
		return commercialNoteData(note, seller, {
			title: 'Commercial debit note',
			heading: 'To',
			totalLabel: 'Total',
			values: { reason, gstNote: GST_NOT_CHANGED },
		});
	return {
		doc: 'debitNote',
		title: 'Debit note',
		number: note.number,
		date: longDate(note.date),
		seller,
		values: {
			noteNo: note.number,
			noteDate: longDate(note.date),
			originalInvoiceNo: note.invoiceNumber,
			reason,
			amountInWords: rupeesInWords(note.totalINR),
		},
		parties: { party: { heading: 'To', lines: buyerLines(note.buyer) } },
		...noteBody(note, 'Total'),
	};
}

/**
 * The document format a debit note prints on: an extra charge on an invoice already issued prints as the supplementary
 * invoice it is (Order to Invoice brief, picture 24; owner, 23 Dec 2026: its own format), one undoing a commercial
 * credit note as a commercial note (date rules, QG), every other one on the Debit note format.
 */
export const debitNoteFormat = (
	note: Pick<DebitNote, 'kind' | 'commercial'>,
): 'debitNote' | 'supplementaryInvoice' | 'commercialNote' => {
	if (note.kind === 'extra_charge') return 'supplementaryInvoice';
	return note.commercial ? 'commercialNote' : 'debitNote';
};

/**
 * An extra charge on an invoice already issued (a split's extra delivery, s.34(3)) as its supplementary invoice prints
 * it (picture 24): its DN number and date as the invoice's, the order, the tax invoice it adds to with that invoice's
 * date (CGST rule 53(1A)), billed and shipped to the invoice's own addresses, its one line read as the charge it is ("Extra
 * delivery for parcel ST-…/P2"), the HSN summary with that line's SAC, the totals (a round off only when there is one)
 * and the amount in words. Everything but the Payment line is read from the note, which keeps the invoice's buyer, place
 * of supply, number and date as issued on purpose.
 */
function supplementaryInvoiceData(
	note: DebitNote,
	seller: { name: string; lines: string[] },
	payment: string | null,
): DocumentData {
	const tax = (line: CreditNoteLine) => line.cgstINR + line.sgstINR + line.igstINR;
	const taxRows = note.interState
		? [{ label: 'IGST', value: money(note.igstINR) }]
		: [
				{ label: 'CGST', value: money(note.cgstINR) },
				{ label: 'SGST', value: money(note.sgstINR) },
			];
	return {
		doc: 'supplementaryInvoice',
		title: 'Supplementary invoice',
		number: note.number,
		date: longDate(note.date),
		seller,
		values: {
			copyLabel: INVOICE_COPY_LABELS.original,
			invoiceNo: note.number,
			invoiceDate: longDate(note.date),
			orderNo: note.orderNumber,
			forTaxInvoice: note.invoiceDate
				? `${note.invoiceNumber} of ${longDate(note.invoiceDate)}`
				: note.invoiceNumber,
			placeOfSupply: gstPlaceName(note.placeOfSupply),
			reverseCharge: 'No',
			...(payment ? { payment } : {}),
			amountInWords: rupeesInWords(note.totalINR),
		},
		parties: {
			billTo: { heading: 'Billed to', lines: buyerLines(note.buyer) },
			shipTo: {
				heading: 'Shipped to',
				lines: note.shippedTo
					? shippedToLines(note.shippedTo)
					: [note.buyer.name, note.buyer.address, gstPlaceName(note.placeOfSupply)].filter(Boolean),
			},
		},
		taxHeading: note.interState ? 'IGST' : 'CGST + SGST',
		rows: note.lines.map((line, index) => ({
			kind: 'line',
			depth: 0,
			cells: {
				index: String(index + 1),
				item: note.reason,
				hsn: line.hsn,
				qty: String(line.quantity),
				rate: money(line.unitPriceINR),
				taxable: money(line.taxableINR),
				gstRate: `${line.ratePercent}%`,
				tax: money(tax(line)),
				amount: money(line.totalINR),
			},
		})),
		hsnSummary: note.lines.map((line) => ({
			hsn: line.hsn,
			taxable: money(line.taxableINR),
			rate: `${line.ratePercent}%`,
			tax: money(tax(line)),
		})),
		totals: {
			totals: [
				{ label: 'Taxable value', value: money(note.taxableINR) },
				...taxRows,
				{ label: 'Total', value: money(note.totalINR) },
			],
			roundOff: note.roundOffINR ? [{ label: 'Round off', value: money(note.roundOffINR) }] : [],
		},
		signatures: { declaration: INVOICE_DECLARATION },
	};
}

/** B3 "Print return note": what came back, in what condition, and where the refund goes (Return note format). */
export function returnNoteData(
	entry: OrderReturn,
	invoice: Pick<TaxInvoice, 'buyer' | 'lines'>,
	seller: { name: string; lines: string[] },
): DocumentData {
	const value = partOfInvoice(invoice.lines, entry.lines);
	const date = longDate(istDay(entry.createdAt));
	return {
		doc: 'returnNote',
		title: 'Return note',
		number: entry.number,
		date,
		seller,
		values: {
			returnNo: entry.number,
			orderNo: entry.orderNumber,
			date,
			reason: [REASON_WORDS[entry.reason], entry.note].filter(Boolean).join(': '),
			refund:
				entry.refundTo === 'wallet'
					? `${money(value)} to your shop wallet, at your request`
					: `${money(value)} to ${REFUND_WORDS[entry.refundTo].toLowerCase()}`,
		},
		parties: { customer: { heading: 'Customer', lines: buyerLines(invoice.buyer) } },
		rows: entry.lines.map((line, index) => ({
			kind: 'line',
			depth: 0,
			cells: {
				index: String(index + 1),
				item: line.title,
				qty: documentQuantityText(line),
				condition: [line.outcome ? CONDITION_WORDS[line.outcome] : 'Not checked yet', line.note]
					.filter(Boolean)
					.join(': '),
			},
			sku: line.sku,
		})),
	};
}

import type { CommissionEntry, CreditNote, Order, TaxInvoice } from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';
import { entriesOfPresentSalesman } from './give-back';

/**
 * Pieces that came back or were cancelled, by line, from the credit notes in force on a bill: every returned line's
 * quantity (never the delivery share line), and the pieces a price-adjustment note cancelled before they left (NA-30).
 */
export function piecesGone(
	notes: readonly Pick<CreditNote, 'status' | 'debitNoteId' | 'kind' | 'lines'>[],
): Map<string, number> {
	const gone = new Map<string, number>();
	for (const note of notes) {
		if (note.status !== 'issued' || note.debitNoteId) continue;
		for (const line of note.lines) {
			if (line.delivery) continue;
			const pieces = note.kind === 'price_adjustment' ? (line.piecesCancelled ?? 0) : line.quantity;
			if (pieces > 0) gone.set(line.lineId, (gone.get(line.lineId) ?? 0) + pieces);
		}
	}
	return gone;
}

/** A line somebody sold, as the entry of each step that worked it out keeps it. */
export type SoldEntry = Pick<
	CommissionEntry,
	'employeeId' | 'orderId' | 'invoiceId' | 'lineId' | 'taxableINR' | 'createdAt'
>;

/**
 * What of one person's sales still stands: each line's taxable value once, however many steps worked it out, less the
 * pieces that came back, and without the bills that were given to another salesman. What a line earns plays no part: a
 * sale that earns nothing any more is still a sale.
 */
export function standingSalesINR(input: {
	sold: readonly SoldEntry[];
	/** Those of their bills whose salesman was changed. */
	changed: readonly Pick<Order, 'id' | 'history' | 'salesman'>[];
	/** The credit notes on their bills, and the invoices those are against. */
	notes: readonly (Pick<CreditNote, 'status' | 'debitNoteId' | 'kind' | 'lines'> & { invoiceId: string })[];
	invoices: readonly { id: string; lines: readonly Pick<TaxInvoice['lines'][number], 'lineId' | 'quantity'>[] }[];
}): number {
	const changed = new Map(input.changed.map((order) => [order.id, order]));
	const left = new Map<string, number>();
	for (const invoice of input.invoices) {
		const gone = piecesGone(input.notes.filter((note) => note.invoiceId === invoice.id));
		for (const { lineId, quantity } of invoice.lines)
			left.set(`${invoice.id}:${lineId}`, Math.max(0, quantity - (gone.get(lineId) ?? 0)) / quantity);
	}
	const lines = new Map<string, number>();
	for (const entry of input.sold) {
		const order = changed.get(entry.orderId);
		if (order && !entriesOfPresentSalesman(order, [entry]).length) continue;
		const stands = roundMoney(entry.taxableINR * (left.get(`${entry.invoiceId}:${entry.lineId}`) ?? 1));
		const line = `${entry.orderId}:${entry.lineId}`;
		lines.set(line, Math.max(lines.get(line) ?? 0, stands));
	}
	return roundMoney([...lines.values()].reduce((total, inr) => total + inr, 0));
}

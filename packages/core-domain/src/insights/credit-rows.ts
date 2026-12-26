import type { CreditNote } from '@saha-textile/contracts';

import { takesPiecesOffOrder } from '../invoicing/credit-note-rules';
import type { InsightSalesDims, InsightSalesRow } from './sales-rows';

/**
 * Money given back, as Business Insights counts it: one row per credit note line, beside the sold line it gives back
 * on. Sales rows say what was sold; these say what of it went back, with the GST and the cost that went back with it,
 * so profit takes each credit note off once and whole.
 *
 * Which notes count is the order money rule's own reading: a note that is issued and not undone by a debit note. A
 * cancelled note and a note a debit note undid give no row, so they net off by themselves. A note for pieces cancelled
 * before they left ("not sent", or a price adjustment that cancels pieces) gives no row either: those pieces have left
 * the order's lines already, so the sales rows no longer hold them and taking them off here would count them twice.
 * Delivery given back is kept apart from the goods (`delivery`), as delivery charged is kept apart from sales.
 */

/** What the money went back for. */
export type InsightCreditPart = 'returned' | 'price_cut' | 'undelivered';

/** A credit note's kind as profit reads it; null for a note whose pieces already left the order's lines. */
export function creditPartOf(note: Pick<CreditNote, 'kind' | 'reason' | 'lines'>): InsightCreditPart | null {
	if (takesPiecesOffOrder(note)) return null;
	if (note.kind === 'goods_returned') return 'returned';
	if (note.kind === 'price_adjustment') return 'price_cut';
	// A parcel the courier brought back, and one it lost or damaged on the way: the buyer never had the goods.
	return 'undelivered';
}

export interface InsightCreditDims extends InsightSalesDims {
	part: InsightCreditPart;
}

export interface InsightCreditMetrics {
	/** What the line gives back, GST included. */
	credited: number;
	/** The GST inside it that the shop no longer owes: none on a commercial credit note, whose GST stays paid. */
	gst: number;
	/**
	 * The cost of pieces that came back to the shelf or are held as damaged, as the books put it back; nothing for
	 * pieces written off, whose cost stays spent.
	 */
	cost: number;
	/** What the courier paid for a parcel it lost or damaged. */
	claims: number;
	/** Delivery charge given back, before GST; on a commercial credit note with it, since that GST is the shop's cost. */
	delivery: number;
}

export interface InsightCreditRow {
	key: string;
	/** The credit note's own day; a courier's payment, the day it was received. */
	date: string;
	dims: InsightCreditDims;
	metrics: InsightCreditMetrics;
}

/** The note as these rows read it. */
export type InsightCreditNote = Pick<
	CreditNote,
	'id' | 'status' | 'kind' | 'reason' | 'date' | 'orderId' | 'debitNoteId' | 'lines' | 'courierClaim'
> &
	Partial<Pick<CreditNote, 'commercial'>>;

/**
 * What one piece of a sale row cost. The note carries the cost its invoice recorded; a line sold with no recorded cost
 * was charged to the sale at the option's average, so the same average comes back with it.
 */
const costEach = (sale: InsightSalesRow): number =>
	sale.metrics.quantity > 0 ? sale.metrics.cost / sale.metrics.quantity : 0;

/**
 * The rows of one order's credit notes. `sales` holds the order's sales rows by their key (`<orderId>:<lineId>`); a
 * line whose sale row is not there (an order that was never a sale) gives none, as a returned line does.
 */
export function buildCreditRows(
	notes: readonly InsightCreditNote[],
	sales: ReadonlyMap<string, InsightSalesRow>,
): InsightCreditRow[] {
	const rows: InsightCreditRow[] = [];
	for (const note of notes) {
		if (note.status !== 'issued' || note.debitNoteId) continue;
		const part = creditPartOf(note);
		if (!part) continue;
		let first: InsightSalesRow | null = null;
		let delivery = 0;
		for (const line of note.lines) {
			const gst = note.commercial ? 0 : line.cgstINR + line.sgstINR + line.igstINR;
			if (line.delivery) {
				delivery += line.totalINR - gst;
				continue;
			}
			const sale = sales.get(`${note.orderId}:${line.lineId}`);
			if (!sale) continue;
			first ??= sale;
			const back = line.outcome === 'restock' || line.outcome === 'damaged';
			rows.push({
				key: `${note.id}:${line.lineId}`,
				date: note.date,
				dims: { ...sale.dims, part },
				metrics: {
					credited: line.totalINR,
					gst,
					cost: back ? (line.unitCostINR ?? costEach(sale)) * line.quantity : 0,
					claims: 0,
					delivery: 0,
				},
			});
		}
		// Delivery given back sits beside the note's first line, on the note's own day.
		if (delivery && first)
			rows.push({
				key: `${note.id}:delivery`,
				date: note.date,
				dims: { ...first.dims, part },
				metrics: { credited: 0, gst: 0, cost: 0, claims: 0, delivery },
			});
		// The courier's payment for the parcel sits beside the note's first line, on the day it came in.
		if (note.courierClaim && first)
			rows.push({
				key: `${note.id}:claim`,
				date: note.courierClaim.receivedOn,
				dims: { ...first.dims, part },
				metrics: { credited: 0, gst: 0, cost: 0, claims: note.courierClaim.amountINR, delivery: 0 },
			});
	}
	return rows;
}

/** One part's sums over a slice of the credit rows. */
export interface InsightCreditSums {
	part: InsightCreditPart;
	credited: number;
	gst: number;
	cost: number;
	claims: number;
	delivery: number;
}

/** What the profit steps are worked out from. */
export interface InsightProfitInput {
	/** Sales, GST included. */
	sales: number;
	/** GST inside the sales. */
	gst: number;
	/** Cost of the pieces sold. */
	cost: number;
	credits: readonly InsightCreditSums[];
	/** Delivery charged to customers, before GST. */
	delivery: number;
	couriers: number;
	fees: number;
	packing: number;
	running: number;
}

export interface InsightProfitSteps {
	paid: number;
	/** Given back for goods that came back. */
	returns: number;
	/** Given back as a price agreed lower after the sale. */
	priceCuts: number;
	/** Given back for parcels that never reached the buyer, less what couriers paid for the ones they lost. */
	undelivered: number;
	/** GST on the sales, less the GST inside everything given back. */
	gst: number;
	/** Cost of the pieces sold, less the cost of pieces that came back. */
	cost: number;
	/** Delivery customers paid for, before GST, less what was given back. The one step that adds. */
	delivery: number;
	couriers: number;
	fees: number;
	packing: number;
	running: number;
	profit: number;
}

/**
 * Profit, step by step: what customers paid, less everything given back (each credit note once, with the GST and the
 * cost that went back with it), less GST, cost and the running of the shop, and the delivery they paid for beside what
 * couriers charged. The steps add up to the profit exactly:
 * `paid − returns − priceCuts − undelivered − gst − cost + delivery − couriers − fees − packing − running`.
 */
export function insightProfit(input: InsightProfitInput): InsightProfitSteps {
	const of = (part: InsightCreditPart) =>
		input.credits.filter((row) => row.part === part).reduce((sum, row) => sum + row.credited - row.claims, 0);
	const total = (field: 'gst' | 'cost' | 'delivery') => input.credits.reduce((sum, row) => sum + row[field], 0);
	const steps = {
		paid: input.sales,
		returns: of('returned'),
		priceCuts: of('price_cut'),
		undelivered: of('undelivered'),
		gst: input.gst - total('gst'),
		cost: input.cost - total('cost'),
		delivery: input.delivery - total('delivery'),
		couriers: input.couriers,
		fees: input.fees,
		packing: input.packing,
		running: input.running,
	};
	return {
		...steps,
		profit:
			steps.paid -
			steps.returns -
			steps.priceCuts -
			steps.undelivered -
			steps.gst -
			steps.cost +
			steps.delivery -
			steps.couriers -
			steps.fees -
			steps.packing -
			steps.running,
	};
}

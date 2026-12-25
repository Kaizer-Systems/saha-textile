import type { Order, OrderLine, OrderLinePieceOutcome } from '@saha-textile/contracts';

import { orderLineKey } from './places';
import { leftOutOf } from './stock-out-notes';

/**
 * "Nothing is lost from an order" (Order to Invoice brief, pictures 5 and 6, approved 22 Dec 2026). A line whose
 * pieces a stock-out note left out is shown as two rows, never as a smaller line: the pieces that go ("2 of 3
 * ordered") and the pieces left out (crossed out, with why). The ordered quantity stays on both. The admin's order
 * page and the buyer's page read these rows from the server, so neither works the split out itself.
 */
export interface LineTrailRow {
	/** The order line's key (its id; an older line without one: its SKU). */
	lineId: string;
	/** `going`: pieces that are sent (or wait to be checked); `left_out`: pieces a stock-out note left out. */
	part: 'going' | 'left_out';
	/** Pieces on this row. */
	quantity: number;
	/** The line's ordered quantity when the line is shown in two rows ("2 of 3 ordered"); null for a whole line. */
	ofOrdered: number | null;
	/**
	 * The row's share of the line's own totals, in rupees and in the currency paid, before coupons, as the items table
	 * shows a line. The two rows of a line add up to the line's totals to the paisa: the left-out row takes its share
	 * rounded half up, the going row takes the rest.
	 */
	totalINR: number;
	totalPaid: number;
	/** `left_out`: each check that left pieces out (why, the note, when). `going`: none. */
	leftOut: OrderLinePieceOutcome[];
	/** `going`: pieces sent in place of ones that couldn't go ("Piece swapped: the first was stained"). */
	swapped: OrderLinePieceOutcome[];
	/** `going`: the line is on an issued tax invoice: sold, and waiting to ship until a parcel takes its pieces. */
	invoiced: boolean;
}

/** Whole minor units (paise, pence, cents) of an amount kept to two decimals. */
const minor = (amount: number): number => Math.round(amount * 100);

/** A share of `total` for `part` of `of` pieces, in minor units, half up; all of it when every piece is in the part. */
function share(total: number, part: number, of: number): number {
	if (part >= of) return minor(total);
	return Math.round((minor(total) * part) / of);
}

/**
 * The rows of every line of an order, in the order's own line order: a line with nothing left out is one `going` row;
 * a line with some pieces left out is a `going` row and a `left_out` row; a line left out whole is one `left_out`
 * row. `invoiced` is the pieces of each line on the order's issued tax invoices (`invoicedPieces`).
 */
export function lineTrail(
	order: Pick<Order, 'lines'>,
	invoiced: ReadonlyMap<string, number> = new Map(),
): LineTrailRow[] {
	const rows: LineTrailRow[] = [];
	for (const line of order.lines) {
		const lineId = orderLineKey(line);
		const leftOut = line.leftOut ?? [];
		const out = Math.min(line.quantity, leftOutOf(line));
		const going = line.quantity - out;
		const split = out > 0 && going > 0;
		const outINR = share(line.lineTotalINR, out, line.quantity);
		const outPaid = share(line.lineTotalPaid, out, line.quantity);
		if (going > 0)
			rows.push({
				lineId,
				part: 'going',
				quantity: going,
				ofOrdered: split ? line.quantity : null,
				totalINR: (minor(line.lineTotalINR) - outINR) / 100,
				totalPaid: (minor(line.lineTotalPaid) - outPaid) / 100,
				leftOut: [],
				swapped: line.swapped ?? [],
				invoiced: !!line.lineId && invoiced.has(line.lineId),
			});
		if (out > 0)
			rows.push({
				lineId,
				part: 'left_out',
				quantity: out,
				ofOrdered: split ? line.quantity : null,
				totalINR: outINR / 100,
				totalPaid: outPaid / 100,
				leftOut,
				swapped: [],
				invoiced: false,
			});
	}
	return rows;
}

/**
 * The orders that took the place of left-out pieces: the buyer's other orders their held money was used on (picture
 * 5, "Replaced by ST-…"), each once, in the order the money went. Read from `moneyLeft.usedOn`, the record the money
 * itself keeps, so the link can never name an order the money did not go to.
 */
export function replacedByOrders(order: Pick<Order, 'moneyLeft'>): { orderId: string; orderNumber: string }[] {
	const seen = new Set<string>();
	const orders: { orderId: string; orderNumber: string }[] = [];
	for (const use of order.moneyLeft?.usedOn ?? []) {
		if (seen.has(use.orderId)) continue;
		seen.add(use.orderId);
		orders.push({ orderId: use.orderId, orderNumber: use.orderNumber });
	}
	return orders;
}

/** A line's rows from a trail, for a screen that draws line by line. */
export function trailOf(trail: readonly LineTrailRow[], line: Pick<OrderLine, 'lineId' | 'sku'>): LineTrailRow[] {
	const key = orderLineKey(line);
	return trail.filter((row) => row.lineId === key);
}

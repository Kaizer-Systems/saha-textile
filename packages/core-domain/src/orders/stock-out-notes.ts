import type { Order, OrderLine, OrderPayment, StockOutReason, StockOutRow } from '@saha-textile/contracts';

import { lineFrom } from './places';

/** The lines a place's note lists: stocked lines (not a set's own line, not made to order) that go from that place. */
export function noteLines(order: Pick<Order, 'shipsFromLocationId' | 'lines'>, locationId: string): OrderLine[] {
	return order.lines.filter(
		(line) => !line.madeToOrder && line.role !== 'bundle' && lineFrom(order, line) === locationId && !!line.lineId,
	);
}

/**
 * A new note's rows: one per piece, so each saree is checked on its own; a metre line is one row, its whole cut.
 * `rowId` makes each row's id (the line id and the piece's number keep it the same however often it is built).
 */
export function noteRows(
	lines: readonly OrderLine[],
	isMetre: (line: OrderLine) => boolean,
): Pick<StockOutRow, 'rowId' | 'lineId' | 'quantity'>[] {
	return lines.flatMap((line) => {
		const lineId = line.lineId as string;
		if (isMetre(line)) return [{ rowId: `${lineId}~1`, lineId, quantity: line.quantity }];
		return Array.from({ length: line.quantity }, (_, i) => ({ rowId: `${lineId}~${i + 1}`, lineId, quantity: 1 }));
	});
}

/** "3 of 3 checked: 2 good, 1 can't go" (counted in rows, as staff see them). */
export function noteCounts(rows: readonly Pick<StockOutRow, 'check'>[]) {
	const good = rows.filter((row) => row.check === 'good').length;
	const cantGo = rows.filter((row) => row.check === 'cant_go').length;
	return { checked: good + cantGo, good, cantGo, of: rows.length };
}

/** Every row checked, each can't-go piece with its reason (and "Other" its comment): the note may become the invoice. */
export function noteReady(rows: readonly Pick<StockOutRow, 'check' | 'reason' | 'comment'>[]): boolean {
	return (
		rows.length > 0 &&
		rows.every(
			(row) =>
				row.check === 'good' ||
				(row.check === 'cant_go' && !!row.reason && (row.reason !== 'other' || row.comment.trim().length > 0)),
		)
	);
}

/** What the stock does with a piece that can't go: held (as damaged, or for a check), or taken off as missing. */
export function cantGoStock(reason: StockOutReason): 'hold_damaged' | 'hold_check' | 'remove_missing' {
	if (reason === 'missing' || reason === 'wrong_item') return 'remove_missing';
	if (reason === 'other') return 'hold_check';
	return 'hold_damaged';
}

/** One line's outcome once its place's note becomes the invoice. */
export interface LineOutcome {
	lineId: string;
	/** Pieces on the invoice (good ones, and swapped-in ones). */
	invoiced: number;
	/** Pieces left out, each with its reason and note. */
	leftOut: { quantity: number; reason: StockOutReason; comment: string; rowId: string }[];
	/** Bad pieces replaced by another one of the same (the line keeps its quantity). */
	swapped: { quantity: number; reason: StockOutReason; comment: string; rowId: string }[];
}

/** Each line's outcome from a checked note (rows in line order). */
export function noteOutcomes(rows: readonly StockOutRow[]): LineOutcome[] {
	const byLine = new Map<string, LineOutcome>();
	for (const row of rows) {
		const out = byLine.get(row.lineId) ?? { lineId: row.lineId, invoiced: 0, leftOut: [], swapped: [] };
		if (row.check === 'cant_go' && row.reason) {
			const what = { quantity: row.quantity, reason: row.reason, comment: row.comment, rowId: row.rowId };
			if (row.outcome === 'swap') {
				out.swapped.push(what);
				out.invoiced += row.quantity;
			} else out.leftOut.push(what);
		} else out.invoiced += row.quantity;
		byLine.set(row.lineId, out);
	}
	return [...byLine.values()];
}

/**
 * A line's money for part of its quantity: its total after coupons, shared by quantity to the paisa; the left-out part
 * takes what remains, so the two always add up to the line.
 */
export function partOfLine(line: Pick<OrderLine, 'lineTotalINR' | 'couponINR' | 'quantity'>, quantity: number): number {
	const total = Math.round((line.lineTotalINR - (line.couponINR ?? 0)) * 100);
	if (quantity >= line.quantity) return total / 100;
	return Math.round((total * quantity) / line.quantity) / 100;
}

/**
 * Order to Invoice brief, picture 4: money held on another order of the buyer, used first on a new order, as a payment of
 * its own there: received at once, in rupees, with its receipt and the order it came from. A tender, never a discount; it
 * stays in Customer advances (no refund voucher, owner 21 Dec), now counted for the new order.
 */
export function heldMoneyPayment(input: {
	id: string;
	order: Pick<Order, 'id'>;
	from: Pick<Order, 'id' | 'orderNumber'>;
	amountINR: number;
	receiptNumber: string;
	receivedOn: string;
	recordedBy: string | null;
	at: string;
}): OrderPayment {
	return {
		id: input.id,
		orderId: input.order.id,
		method: 'heldMoney',
		state: 'received',
		amountINR: input.amountINR,
		currency: 'INR',
		amount: input.amountINR,
		reference: input.from.orderNumber,
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: input.receivedOn,
		receiptNumber: input.receiptNumber,
		note: null,
		proofMediaId: null,
		from: { orderId: input.from.id, orderNumber: input.from.orderNumber },
		recordedBy: input.recordedBy,
		recordedAt: input.at,
	};
}

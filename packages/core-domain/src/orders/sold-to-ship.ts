import type { OrderStatus, StockOutRow } from '@saha-textile/contracts';

import { type ParcelLine, shipmentProgress } from './shipments';
import { noteOutcomes } from './stock-out-notes';

/** A parcel as the progress rule reads it. */
type ParcelShipment = Parameters<typeof shipmentProgress>[1][number];

/**
 * The states an order can be in while pieces it was invoiced for still wait for their parcel: from the first tax
 * invoice of a split order (the order itself still Placed or Processing) to the last parcel of one sent in parts.
 * A delivered order has nothing waiting, and a cancelled one took its pieces back on a credit note.
 */
export const SOLD_TO_SHIP_STATUSES: readonly OrderStatus[] = [
	'placed',
	'processing',
	'packed',
	'shipped',
	'out_for_delivery',
];

/** One order with a stock-out note that became a tax invoice, as the stock list reads it. */
export interface InvoicedAwaitingDispatch {
	orderId: string;
	lines: readonly ParcelLine[];
	shipments: readonly ParcelShipment[];
	/** The order's invoiced notes, oldest first. */
	notes: readonly { locationId: string; rows: readonly StockOutRow[] }[];
}

export interface SoldToShipPieces {
	variantId: string;
	locationId: string;
	quantity: number;
}

/**
 * "Sold, to ship": pieces sold on a tax invoice (they left on-hand stock that day) that no parcel has taken yet, per
 * variant and place. Each line: the pieces its invoiced notes sold (a piece checked good, or swapped for another of
 * the same saree; a piece left out was never sold), less the pieces of that line already in a parcel, taken off its
 * notes oldest first. Derived each time from the notes and parcels themselves, so nothing is kept that could differ.
 */
export function soldToShip(orders: readonly InvoicedAwaitingDispatch[]): SoldToShipPieces[] {
	const waiting = new Map<string, SoldToShipPieces>();
	for (const order of orders) {
		const progress = shipmentProgress(order.lines, order.shipments);
		const sent = new Map<string, number>();
		for (const line of order.lines) {
			if (!line.lineId) continue;
			// Pieces of the line in parcels: what a parcel can hold of it, less what is left to send.
			const out = (line.leftOut ?? []).reduce((sum, piece) => sum + piece.quantity, 0);
			const left = progress.leftByLine[line.lineId];
			if (left !== undefined) sent.set(line.lineId, line.quantity - out - left);
		}
		for (const note of order.notes) {
			const variantOf = new Map(note.rows.map((row) => [row.lineId, row.variantId]));
			for (const outcome of noteOutcomes(note.rows)) {
				const gone = Math.min(outcome.invoiced, sent.get(outcome.lineId) ?? 0);
				sent.set(outcome.lineId, (sent.get(outcome.lineId) ?? 0) - gone);
				const quantity = outcome.invoiced - gone;
				// Every outcome comes from a row, and every row names its variant.
				const variantId = variantOf.get(outcome.lineId) as string;
				if (quantity <= 0) continue;
				const key = `${variantId}|${note.locationId}`;
				const row = waiting.get(key) ?? { variantId, locationId: note.locationId, quantity: 0 };
				row.quantity += quantity;
				waiting.set(key, row);
			}
		}
	}
	return [...waiting.values()];
}

/** The pieces of each variant, added over the places given. */
export function piecesByVariant(rows: readonly { variantId: string; quantity: number }[]): Map<string, number> {
	const pieces = new Map<string, number>();
	for (const row of rows) pieces.set(row.variantId, (pieces.get(row.variantId) ?? 0) + row.quantity);
	return pieces;
}

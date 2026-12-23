import type { OrderStatus, StockOutNote } from '@saha-textile/contracts';

import type { InvoicedAwaitingDispatch } from '../orders/sold-to-ship';

import type { TransactionContext } from './transaction-manager.port';

/** Stock-out notes (Order to Invoice brief): one open note per order and place; each saved over the copy read. */
export interface StockOutNoteRepository {
	/** A second open note for the same order and place throws `stock_out_note_exists` (a unique index decides). */
	insert(note: StockOutNote, context?: TransactionContext): Promise<void>;
	get(id: string, context?: TransactionContext): Promise<StockOutNote | null>;
	/** An order's notes, oldest first. */
	forOrder(orderId: string, context?: TransactionContext): Promise<StockOutNote[]>;
	/** Saves over the revision the screen read; a change made meanwhile throws `stock_out_note_changed`. */
	save(note: StockOutNote, expectedRevision: number, context?: TransactionContext): Promise<StockOutNote>;
	/** Pieces on started open notes (printed or a piece marked) per variant and place ("Being checked"). */
	openPieces(locationId: string | null): Promise<{ variantId: string; locationId: string; quantity: number }[]>;
	/**
	 * What "Sold, to ship" is worked out from: each order in one of `statuses` that has a note that became a tax
	 * invoice (at one place when named) and pieces no parcel has taken, with its lines' quantities, its parcels and
	 * those notes, oldest first. The rule itself is core's `soldToShip`; this only gathers what it reads.
	 */
	invoicedAwaitingDispatch(
		statuses: readonly OrderStatus[],
		locationId: string | null,
	): Promise<InvoicedAwaitingDispatch[]>;
}

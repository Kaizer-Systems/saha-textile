import type { StockOutNote } from '@saha-textile/contracts';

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
	/** Pieces on open notes per variant and place, all places or one ("Being checked" on the stock list). */
	openPieces(locationId: string | null): Promise<{ variantId: string; locationId: string; quantity: number }[]>;
}

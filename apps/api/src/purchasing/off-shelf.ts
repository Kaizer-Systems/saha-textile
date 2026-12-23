import {
	SOLD_TO_SHIP_STATUSES,
	type StockOutNoteRepository,
	piecesByVariant,
	soldToShip,
} from '@saha-textile/core-domain';

/** Pieces of each item that are off the shelf for orders. */
export interface OffShelf {
	/** On a started stock-out note, being checked: still ours, and inside on hand. */
	checking: ReadonlyMap<string, number>;
	/** On a tax invoice and in no parcel yet: no longer in on hand, although the pieces are still in the building. */
	sold: ReadonlyMap<string, number>;
}

export const NOTHING_OFF_SHELF: OffShelf = { checking: new Map(), sold: new Map() };

/**
 * Where an order's pieces are between the shelf and the parcel, per item, at one location when named. Both figures are
 * read from the stock-out notes and the parcels each time (core's `soldToShip` is the rule), so nothing is kept that
 * could differ from them. The stock list shows them, and a stock count tells its counters which pieces to count and
 * which to leave out.
 */
export async function offShelfAt(
	notes: Pick<StockOutNoteRepository, 'openPieces' | 'invoicedAwaitingDispatch'> | null,
	locationId: string | null,
): Promise<OffShelf> {
	if (!notes) return NOTHING_OFF_SHELF;
	const [open, invoiced] = await Promise.all([
		notes.openPieces(locationId),
		notes.invoicedAwaitingDispatch(SOLD_TO_SHIP_STATUSES, locationId),
	]);
	return { checking: piecesByVariant(open), sold: piecesByVariant(soldToShip(invoiced)) };
}

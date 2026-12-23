import type { StockTransfer, TransferStatus } from '@saha-textile/contracts';

/** N3's chips, as drawn (the admin repeats the contract's list; a spec holds them equal). */
export const TRANSFER_CHIPS = ['all', 'requested', 'packing', 'in_transit', 'received_short'] as const;

/** A transfer's status as a pill. */
export const TRANSFER_PILL: Record<TransferStatus, string> = {
	requested: 'status-pending',
	packing: 'status-pending',
	in_transit: 'status-pending',
	received: 'status-success',
	received_short: 'status-danger',
	rejected: 'status-danger',
	cancelled: 'status-danger',
};

/** A transfer's status in words; B7-ED5: one returned to its sender in transit reads "Returned to sender". */
export function transferStatusKey(t: Pick<StockTransfer, 'status' | 'undo'>): string {
	return t.undo?.how === 'returned' ? 'tr_status_returned' : `tr_status_${t.status}`;
}

/** N4's steps in order; rejected and cancelled end the line where they happened. */
export const TRANSFER_STEPS = ['requested', 'packing', 'in_transit', 'received'] as const;

/** Pieces for a piece, a length of fabric in metres (quantities are tenths of a metre). */
export function quantityText(quantity: number, soldBy: 'piece' | 'metre'): string {
	return soldBy === 'metre' ? `${(quantity / 10).toLocaleString('en-IN')} m` : String(quantity);
}

/**
 * E-way bill actions brief EW6B (EB-D6): what is wrong with a typed e-way bill's dates, as the server's dispatch check
 * reads them (core `transferEWayBillProblem`): both needed with a number, made on no later than now and valid until
 * after it, and not already ended. Instants in; null when there is no number or nothing is wrong.
 */
export function ewayDatesProblem(
	number: string,
	madeAt: string | undefined,
	validUntil: string | undefined,
	now: number,
): 'dates_missing' | 'dates_wrong' | 'ended' | null {
	if (!number.trim()) return null;
	if (!madeAt || !validUntil) return 'dates_missing';
	const made = Date.parse(madeAt);
	const valid = Date.parse(validUntil);
	if (made > now || valid <= made) return 'dates_wrong';
	return valid <= now ? 'ended' : null;
}

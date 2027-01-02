import { endMoment } from '@saha-textile/core-domain/days';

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

/** Pieces for a piece, a length of fabric in metres, "2.5 m" (quantities are tenths of a metre). */
export function quantityText(
	quantity: number,
	soldBy: 'piece' | 'metre',
	t: (key: string, params: object) => string,
): string {
	return soldBy === 'metre' ? t('unit_metres', { value: (quantity / 10).toLocaleString('en-IN') }) : String(quantity);
}

/**
 * E-way bill actions brief EW6B (EB-D6): what an e-way bill's dates still lack, as the server's dispatch check reads
 * them (core `transferEWayBillProblem`): both needed with a number, and not already ended at `asOf`, by the API's clock.
 * Whether each day can be right is its date box's to say. Instants in; null when there is no number or nothing is wrong.
 */
export function ewayDatesProblem(
	number: string,
	madeAt: string | undefined,
	validUntil: string | undefined,
	asOf: string,
): 'dates_missing' | 'ended' | null {
	if (!number.trim()) return null;
	if (!madeAt || !validUntil) return 'dates_missing';
	return endMoment(validUntil) <= new Date(asOf) ? 'ended' : null;
}

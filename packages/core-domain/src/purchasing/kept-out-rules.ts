import type { InventoryReasonCode, PurchaseReturn, PurchaseReturnReason } from '@saha-textile/contracts';

/**
 * The return drafts a goods check makes: damaged pieces kept out of stock, and pieces that never came. The bill booked
 * their cost to Stock in hand with the rest of it, and only this draft takes it out again. So its lines never change and
 * it is never deleted: it ends by being sent, or by "The supplier will not take them back", which writes the cost off.
 */

/** Whether the goods check made this return, for pieces that never entered stock. */
export const keptOutAtCheck = (doc: Pick<PurchaseReturn, 'origin'>): boolean => doc.origin === 'goods_check';

/**
 * Whether what the goods check kept out can be written off now: while the return is a draft, or once a sent one was
 * cancelled (its entry is turned round, so the cost is back in Stock in hand with no pieces behind it).
 */
export const canWriteOffKeptOut = (doc: Pick<PurchaseReturn, 'origin' | 'status' | 'writeOff'>): boolean =>
	keptOutAtCheck(doc) && !doc.writeOff && (doc.status === 'draft' || doc.status === 'cancelled');

/** Whether a return's pieces count as never returned or claimed: it was cancelled, and not by writing them off. */
export const leavesPiecesFree = (doc: Pick<PurchaseReturn, 'status' | 'writeOff'>): boolean =>
	doc.status === 'cancelled' && !doc.writeOff;

/**
 * Whether a return has taken its pieces and their money off the bill: sent or settled, or written off. A draft has not,
 * and one that was cancelled gave them back.
 */
export const standsOnBill = (doc: Pick<PurchaseReturn, 'status' | 'writeOff'>): boolean =>
	doc.status !== 'draft' && !leavesPiecesFree(doc);

/** The status a return goes back to when its write-off is undone: the one it had. */
export const statusBeforeWriteOff = (doc: Pick<PurchaseReturn, 'cancellation'>): 'draft' | 'cancelled' =>
	doc.cancellation ? 'cancelled' : 'draft';

/** The stock adjustment reason each return reason stands for, so one rule says which losses take back input tax. */
export const RETURN_REASON_AS_LOSS: Readonly<Record<PurchaseReturnReason, InventoryReasonCode>> = {
	damaged_on_arrival: 'damage',
	quality_after_accepting: 'damage',
	short_supplied: 'lost_missing',
	wrong_item: 'other',
	extra_sent: 'other',
	other: 'other',
};

/**
 * The SKU of a missing piece another claim to the supplier already covers, so this claim's write-off would count it
 * twice; null when none does. A sent claim that was cancelled leaves its pieces free to claim again. Only claims are
 * asked: damaged pieces never entered stock, so no other return can take them.
 */
export function claimedBesides(
	doc: Pick<PurchaseReturn, 'id' | 'kind' | 'lines'>,
	others: readonly Pick<PurchaseReturn, 'id' | 'kind' | 'status' | 'writeOff' | 'lines'>[],
	entryLines: readonly { lineId: string; missing: number }[],
): string | null {
	if (doc.kind !== 'short_supply') return null;
	const claims = others.filter(
		(other) => other.id !== doc.id && other.kind === 'short_supply' && !leavesPiecesFree(other),
	);
	const over = doc.lines.find((line) => {
		const claimed = claims
			.flatMap((claim) => claim.lines)
			.filter((row) => row.entryLineId === line.entryLineId)
			.reduce((sum, row) => sum + row.quantity, 0);
		const missing = entryLines.find((row) => row.lineId === line.entryLineId)?.missing ?? 0;
		return claimed + line.quantity > missing;
	});
	return over?.sku ?? null;
}

/** Whether an edit of a goods check's draft leaves its lines as the check made them. */
export function keepsCheckedLines(
	doc: Pick<PurchaseReturn, 'lines'>,
	asked: readonly { entryLineId: string; quantity: number }[],
): boolean {
	const units = new Map(asked.map((line) => [line.entryLineId, line.quantity]));
	return (
		asked.length === doc.lines.length && doc.lines.every((line) => units.get(line.entryLineId) === line.quantity)
	);
}

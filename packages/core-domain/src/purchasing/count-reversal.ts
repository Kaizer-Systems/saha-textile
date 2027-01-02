import type { StockCount } from '@saha-textile/contracts';

import { foundLeft, gainLeftINR } from './late-receipt';

/** Why a stock count can't be reversed, or null when it can. */
export type CountReversalRefusal =
	'count_not_posted' | 'count_already_reversed' | 'count_changed_nothing' | 'count_taken_by_bills';

/** One item a posted count changed, turned round. */
export interface CountReversalLine {
	variantId: string;
	productId: string;
	/** What goes back: the pieces a shortage took out (above nought), or the pieces a surplus added (below nought). */
	quantityDelta: number;
	/** What the difference was worth, as it was posted (always above or at nought); on a surplus, what bills left of it. */
	valueINR: number;
	/** The cost layers the difference touched, by id; null on a count posted before they were kept. */
	layers: { layerId: string; quantity: number }[] | null;
}

/** Only a posted count that changed stock is reversed, and once: a reversal is never reversed, a new count is taken. */
export function countReversalRefusal(
	count: Pick<StockCount, 'status' | 'lines'> & { reversal?: StockCount['reversal'] },
): CountReversalRefusal | null {
	if (count.status !== 'posted') return 'count_not_posted';
	if (count.reversal) return 'count_already_reversed';
	if (countReversalLines({ ...count, posting: null }).length) return null;
	return count.lines.some((line) => line.difference) ? 'count_taken_by_bills' : 'count_changed_nothing';
}

/**
 * Every difference a posted count made, turned round line by line; items that matched are left out. Pieces found over
 * whose place a later bill took are the bill's now: only what is left of the surplus goes back out.
 */
export function countReversalLines(count: Pick<StockCount, 'lines' | 'posting'>): CountReversalLine[] {
	const layers = count.posting?.layers;
	return count.lines.flatMap((line) => {
		if (!line.difference) return [];
		const over = line.difference > 0;
		const units = over ? foundLeft(line) : -line.difference;
		if (!units) return [];
		return [
			{
				variantId: line.variantId,
				productId: line.productId,
				quantityDelta: over ? -units : units,
				valueINR: gainLeftINR(line),
				layers:
					layers
						?.filter((layer) => layer.variantId === line.variantId)
						// A surplus made one layer: what bills took of it is out of it already.
						.map(({ layerId, quantity }) => ({ layerId, quantity: over ? units : quantity })) ?? null,
			},
		];
	});
}

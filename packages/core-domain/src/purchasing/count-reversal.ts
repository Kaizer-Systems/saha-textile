import type { StockCount } from '@saha-textile/contracts';

/** Why a stock count can't be reversed, or null when it can. */
export type CountReversalRefusal = 'count_not_posted' | 'count_already_reversed' | 'count_changed_nothing';

/** One item a posted count changed, turned round. */
export interface CountReversalLine {
	variantId: string;
	productId: string;
	/** What goes back: the pieces a shortage took out (above nought), or the pieces a surplus added (below nought). */
	quantityDelta: number;
	/** What the count's difference was worth, as it was posted (always above or at nought). */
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
	return countReversalLines({ ...count, posting: null }).length ? null : 'count_changed_nothing';
}

/** Every difference a posted count made, turned round line by line; items that matched are left out. */
export function countReversalLines(count: Pick<StockCount, 'lines' | 'posting'>): CountReversalLine[] {
	const layers = count.posting?.layers;
	return count.lines.flatMap((line) =>
		line.difference
			? [
					{
						variantId: line.variantId,
						productId: line.productId,
						quantityDelta: -line.difference,
						valueINR: Math.abs(line.valueINR ?? 0),
						layers:
							layers
								?.filter((layer) => layer.variantId === line.variantId)
								.map(({ layerId, quantity }) => ({ layerId, quantity })) ?? null,
					},
				]
			: [],
	);
}

import type { OrderLinePricing, PriceSale } from '@saha-textile/contracts';

/**
 * What an order line keeps of the running sale that set its price: the regular price before it, the sale price and the
 * event, all three or none. `regularUnitINR` is the line's regular price when no sale set it.
 *
 * Copied value, kept as sold on purpose: the order line is a snapshot of the sale. An event renamed, ended early,
 * cancelled or changed later never changes a line already sold in it.
 */
export function saleOnLine(
	sale: PriceSale | undefined,
	regularUnitINR: number,
): Pick<OrderLinePricing, 'regularUnitINR' | 'saleUnitINR' | 'saleEventId'> {
	return sale
		? { regularUnitINR: sale.regularINR, saleUnitINR: sale.saleINR, saleEventId: sale.eventId }
		: { regularUnitINR, saleUnitINR: null, saleEventId: null };
}

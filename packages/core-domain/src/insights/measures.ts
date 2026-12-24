import type { InsightMeasure } from '@saha-textile/contracts';

/**
 * The number dictionary: one meaning per number. Every figure on the
 * Insights page is worked out here from the same summed parts, so two charts never disagree.
 *
 * - **Sales**: what customers paid for goods after sale prices and coupons, GST included, shipping
 *   excluded, from orders that were paid or placed on trust (cancelled and unpaid orders are not sales).
 * - **Orders**: orders with at least one such line. **Average bill** = sales ÷ orders.
 * - **Pieces**: pieces sold; a cut of fabric counts as one piece, whatever its length.
 * - **Measured** (never a chart's own number): what was sold in the unit its price and stock are read in, pieces or
 *   metres of fabric. Days left, sell-through, weeks of stock and the price per piece are worked out from it.
 * - **Discounts**: coupon money plus the gap between the regular price and a sale price.
 * - **GST**: tax inside those lines, as their issued tax invoice charges it; before the invoice, what it will charge by
 *   its own rules (`chargesNoGst`, then the dated rate list), or none when no rate is known.
 * - **Margin**: sales without GST less the cost of the pieces (FIFO cost once shipped, the current
 *   average cost before). **Margin %** = margin ÷ sales without GST.
 */
export interface InsightSums {
	sales: number;
	taxable: number;
	gst: number;
	coupon: number;
	saleDiscount: number;
	pieces: number;
	measured: number;
	cost: number;
	/** Delivery charged, GST included, and the GST inside it. */
	shipping: number;
	shippingGst: number;
	fees: number;
	markup: number;
	orders: number;
	customers: number;
	newCustomers: number;
}

export function emptySums(): InsightSums {
	return {
		sales: 0,
		taxable: 0,
		gst: 0,
		coupon: 0,
		saleDiscount: 0,
		pieces: 0,
		measured: 0,
		cost: 0,
		shipping: 0,
		shippingGst: 0,
		fees: 0,
		markup: 0,
		orders: 0,
		customers: 0,
		newCustomers: 0,
	};
}

/** Adds one group's parts to another's (distinct counts add up when the groups don't overlap, as days don't). */
export function addSums(into: InsightSums, more: InsightSums): InsightSums {
	const out = { ...into };
	for (const key of Object.keys(out) as Array<keyof InsightSums>) out[key] += more[key];
	return out;
}

export function measureValue(measure: InsightMeasure, sums: InsightSums): number {
	switch (measure) {
		case 'sales':
			return sums.sales;
		case 'orders':
			return sums.orders;
		case 'pieces':
			return sums.pieces;
		case 'aov':
			return sums.orders ? sums.sales / sums.orders : 0;
		case 'customers':
			return sums.customers;
		case 'newCustomers':
			return sums.newCustomers;
		case 'discounts':
			return sums.coupon + sums.saleDiscount;
		case 'gst':
			return sums.gst;
		case 'margin':
			return sums.taxable - sums.cost;
		case 'marginPct':
			return sums.taxable ? ((sums.taxable - sums.cost) / sums.taxable) * 100 : 0;
		case 'cost':
			return sums.cost;
	}
}

/** Rounds money to whole rupees and other figures to two places, for the wire. */
export function tidy(value: number): number {
	return Math.round(value * 100) / 100;
}

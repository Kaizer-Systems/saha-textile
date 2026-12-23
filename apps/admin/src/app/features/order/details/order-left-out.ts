import type { Order } from '@saha-textile/contracts';

/**
 * Order to Invoice brief, picture 3: what the pieces a stock-out note left out were worth, in rupees, shared the way
 * the invoice shares a line between its good and left-out pieces (the line's total less its coupon, by quantity).
 * Worked out from the order each time, never stored.
 */
export function leftOutINR(order: Pick<Order, 'lines'> | null): number {
	let paise = 0;
	for (const line of order?.lines ?? []) {
		const pieces = (line.leftOut ?? []).reduce((sum, row) => sum + row.quantity, 0);
		if (!pieces) continue;
		const net = Math.round((line.lineTotalINR - (line.couponINR ?? 0)) * 100);
		paise += pieces >= line.quantity ? net : Math.round((net * pieces) / line.quantity);
	}
	return paise / 100;
}

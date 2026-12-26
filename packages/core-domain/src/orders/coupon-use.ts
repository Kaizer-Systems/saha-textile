import type { Order, OrderStatus } from '@saha-textile/contracts';

/**
 * A coupon's use, from Pay to the end of its order. A use is taken with the order that uses the coupon, in the same
 * step, so the coupon's limits (uses in all, uses per customer) hold from Pay and never only from the payment:
 *
 * - while the order waits for payment the use is **held**: it counts against both limits for everybody else, and it
 *   goes back when the shop order's hold on its pieces ends (Pay pressed again takes both again);
 * - once the order is placed the use is spent. It comes back by one rule, `couponUseComesBack`.
 */

/** The order's use is held, not spent, while the order is still open or waits for payment. */
export function couponUseWaits(status: OrderStatus): boolean {
	return status === 'open' || status === 'awaiting_payment';
}

/**
 * Whether an order's coupon use comes back to the coupon and to its buyer. The one rule for every way an order ends:
 * yes when the whole order is cancelled before any parcel left (nothing was bought in the end), paid or not, by staff,
 * by the unpaid sweep or because its pieces sold out. Never for a return, a parcel that came back or was lost, or a
 * part of an order cancelled: the order was bought with its coupon, and stays bought.
 */
export function couponUseComesBack(order: { status: OrderStatus; parcelsLeft: number }): boolean {
	return order.status === 'cancelled' && order.parcelsLeft === 0;
}

/** Who a use counts for, against the coupon's uses per customer: the business an order was made for, else the customer. */
export function couponBuyerKey(order: Pick<Order, 'buyer' | 'userId'>): string {
	const { buyer } = order;
	if (buyer?.kind === 'business' && buyer.businessId) return `business:${buyer.businessId}`;
	return `customer:${buyer?.customerId ?? order.userId ?? 'unknown'}`;
}

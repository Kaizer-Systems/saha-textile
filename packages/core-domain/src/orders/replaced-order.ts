import type { Order } from '@saha-textile/contracts';

/**
 * The shopper's newer order that took an unpaid order's place (owner, 2026-12-24): they went back from the payment page,
 * changed the checkout and paid for the same pieces again. `coupon` names the coupons that went with it. It is read from
 * the cancel in the order's own history; null for every other order.
 */
export function replacedByNewerOrder(
	order: Pick<Order, 'history'>,
): { orderNumber: string; coupon: string | null } | null {
	const cancel = order.history.findLast((entry) => entry.kind === 'status' && entry.to === 'cancelled');
	const orderNumber = cancel?.detail['replacedBy'];
	const coupon = cancel?.detail['coupon'];
	return typeof orderNumber === 'string' ? { orderNumber, coupon: typeof coupon === 'string' ? coupon : null } : null;
}

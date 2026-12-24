import type { Order } from '@saha-textile/contracts';
import {
	couponBuyerKey,
	couponUseComesBack,
	couponUseWaits,
	type CouponRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

/**
 * An order's coupon uses, moved in the same transaction as the order itself (B-11): taken when the order is made, spent
 * when it is placed, given back when it is cancelled before any parcel left (core `couponUseComesBack`) or when a shop
 * order's hold ends. Every service that changes an order's status goes through these, one coupon after the other: they
 * share the transaction's session, which takes one operation at a time.
 */

/** The order's uses are taken with it; `CouponUsedUpError` when a limit is reached, which undoes the caller's step. */
export async function takeCouponUses(
	coupons: Pick<CouponRepository, 'recordUse'>,
	order: Order,
	context: TransactionContext,
): Promise<void> {
	for (const { couponId } of order.coupons)
		await coupons.recordUse(couponId, couponBuyerKey(order), order.id, context, couponUseWaits(order.status));
}

/** The order is placed: its uses are spent. */
export async function spendCouponUses(
	coupons: Pick<CouponRepository, 'keepUse'>,
	order: Order,
	context: TransactionContext,
): Promise<void> {
	for (const { couponId } of order.coupons) await coupons.keepUse(couponId, couponBuyerKey(order), order.id, context);
}

/** The shop order's hold ended while it waits for payment: its uses go back with its pieces. */
export async function letCouponUsesGo(
	coupons: Pick<CouponRepository, 'releaseUse'>,
	order: Order,
	context: TransactionContext,
): Promise<void> {
	for (const { couponId } of order.coupons) await coupons.releaseUse(couponId, order.id, context);
}

/** The order ended as `order.status` says, with this many parcels gone: its uses come back when core's rule says so. */
export async function giveCouponUsesBack(
	coupons: Pick<CouponRepository, 'releaseUse'>,
	order: Order,
	parcelsLeft: number,
	context: TransactionContext,
): Promise<void> {
	if (couponUseComesBack({ status: order.status, parcelsLeft })) await letCouponUsesGo(coupons, order, context);
}

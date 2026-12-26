import { StoredOrderStatus } from '@saha-textile/contracts';
import { couponUseComesBack, couponUseWaits, type TransactionContext } from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import { CouponUseModel, ShipmentModel } from '../models/orders-build.model';
import { OrderModel } from '../models/order.model';
import { MongoCouponRepository } from '../repositories/orders-build.repository';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';
import { keepOneOrderPerCheckout } from './checkout-order-key';

/**
 * Migration 0095, two things a database that ran the earlier steps still lacks.
 *
 * 1. The key "one order per checkout" is built again under today's list of order statuses. A partial unique key keeps
 *    the list it was built with, so one built before an order could end Not delivered leaves those orders out: their
 *    checkout could make a second order, and the lookup by checkout could not use the key.
 * 2. A coupon use follows its order. A use recorded before uses were held says nothing about an order still waiting for
 *    payment, and one on an order cancelled before any parcel left was never given back. Each use is read beside its
 *    order in one transaction: the first is marked held, the second given back by core's rule (`couponUseComesBack`).
 *
 * Safe to run twice: a key in place is left alone, a use marked or gone is not met again. No order, amount or document
 * is written.
 */

/** Uses are few (one per order with a coupon); this many are looked at before each transaction, so none is long. */
const BATCH = 200;

async function followOrders(ids: readonly string[], context: TransactionContext): Promise<[number, number]> {
	const session = sessionFrom(context) as ClientSession;
	const uses = await CouponUseModel.find({ _id: { $in: ids } })
		.session(session)
		.lean<Array<{ _id: string; couponId: string; orderId: string; held?: boolean }>>()
		.exec();
	const orderIds = [...new Set(uses.map((use) => use.orderId))];
	const orders = await OrderModel.find({ _id: { $in: orderIds } }, { status: 1 })
		.session(session)
		.lean<Array<{ _id: string; status: string }>>()
		.exec();
	const shipped = new Set(
		await ShipmentModel.distinct('orderId', { orderId: { $in: orderIds } })
			.session(session)
			.exec(),
	);
	const statusOf = new Map(orders.map((order) => [order._id, StoredOrderStatus.parse(order.status)]));
	const coupons = new MongoCouponRepository();
	let held = 0;
	let back = 0;
	for (const use of uses) {
		const status = statusOf.get(use.orderId);
		// A use whose order is gone says nothing either way: it is left as it is.
		if (!status) continue;
		if (couponUseComesBack({ status, parcelsLeft: shipped.has(use.orderId) ? 1 : 0 })) {
			if (await coupons.releaseUse(use.couponId, use.orderId, context)) back += 1;
		} else if (couponUseWaits(status) && !use.held) {
			await CouponUseModel.updateOne({ _id: use._id }, { $set: { held: true } }, { session }).exec();
			held += 1;
		}
	}
	return [held, back];
}

export async function couponUsesFollowTheirOrders(): Promise<string> {
	const transactions = new MongoTransactionManager();
	const ids = (await CouponUseModel.find({}, { _id: 1 }).sort({ _id: 1 }).lean<Array<{ _id: string }>>().exec()).map(
		(use) => use._id,
	);
	let held = 0;
	let back = 0;
	for (let from = 0; from < ids.length; from += BATCH) {
		const [marked, given] = await transactions.withTransaction((context) =>
			followOrders(ids.slice(from, from + BATCH), context),
		);
		held += marked;
		back += given;
	}
	return `coupon uses: ${ids.length} read, ${held} marked held on orders waiting for payment, ${back} given back from orders cancelled before any parcel left`;
}

export async function keepCheckoutKeyAndCouponUsesInStep(): Promise<string> {
	return [await keepOneOrderPerCheckout(), await couponUsesFollowTheirOrders()].join('; ');
}

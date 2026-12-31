import type { TransactionContext } from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import { InsightOrderChangeModel } from '../models/insights.model';
import { OrderModel } from '../models/order.model';
import { ProductVariantModel } from '../models/product-variant.model';
import { AnalyticsDailyAggregateModel } from '../models/search-analytics.model';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

/**
 * Says that an order's Business Insights rows are out of date: one row per order in `insightOrderChanges`, written on
 * the session of the write that changed the order's money or goods, so the row and the change are saved together or not
 * at all.
 *
 * The Insights rows (`analyticsDailyAggregates`, grains `sales`, `returns` and `credits`) are a derived copy of the
 * order, its payments, its returns and its credit notes. They follow those sources by this queued refresh: every store
 * that writes one of the sources calls this, and the refresh (every two minutes, and before a page that finds the
 * summaries older than that) rewrites the listed orders and takes them off the list. It never touches the order itself,
 * so the order's revision and its "changed by someone else" check are left alone.
 *
 * A store that gains a write of an order's money or goods makes that write through `withOrderListed`. The nightly
 * refresh is the net under it: it lists every order placed or saved in its look-back days, whoever wrote it.
 */
export async function orderChanged(
	orderIds: string | null | undefined | readonly (string | null | undefined)[],
	session: ClientSession | null | undefined,
): Promise<void> {
	const given = typeof orderIds === 'string' || !orderIds ? [orderIds] : orderIds;
	const ids = [...new Set(given.filter((id): id is string => !!id))];
	if (!ids.length) return;
	const at = new Date();
	await InsightOrderChangeModel.insertMany(
		ids.map((orderId) => ({ orderId, at })),
		{ session: session ?? undefined },
	);
}

/**
 * Says that the Insights rows of every order that sold from these categories are out of date: a row keeps its category's
 * line of parents and its kind of saree. Listed on the session that moves the categories, and made again by the same
 * queued refresh as an order's own change, so what sold before the move is counted where the category stands now.
 */
export async function categoriesMoved(
	categoryIds: readonly string[],
	session: ClientSession | null | undefined,
): Promise<void> {
	if (!categoryIds.length) return;
	const orders = await AnalyticsDailyAggregateModel.aggregate<{ _id: string }>([
		{ $match: { grain: 'sales', 'dims.categoryId': { $in: [...categoryIds] } } },
		{ $group: { _id: '$dims.orderId' } },
	])
		.session(session ?? null)
		.exec();
	await orderChanged(
		orders.map((row) => row._id),
		session,
	);
}

/**
 * Says that the Insights rows of a product now filed under another main category are out of date. A line keeps the
 * categories of the day it was sold; one that has none (a piece of a set, or a line from before they were kept) is
 * counted where its product stands, so only the orders with such a line of it are listed, on the session that files it.
 * They are found by the product's items, which the rows are indexed by; a line that names no item stands under none.
 */
export async function productRefiled(productId: string, session: ClientSession | null | undefined): Promise<void> {
	const items = await ProductVariantModel.distinct('_id', { productId })
		.session(session ?? null)
		.exec();
	const rows = await AnalyticsDailyAggregateModel.aggregate<{ _id: string }>([
		{ $match: { grain: 'sales', 'dims.variantId': { $in: [...items, null] }, 'dims.productId': productId } },
		{ $group: { _id: '$dims.orderId' } },
	])
		.session(session ?? null)
		.exec();
	const unfiled = await OrderModel.distinct('_id', {
		_id: { $in: rows.map((row) => row._id) },
		lines: { $elemMatch: { productId, mainCategoryId: null, 'categoryIds.0': { $exists: false } } },
	})
		.session(session ?? null)
		.exec();
	await orderChanged(unfiled, session);
}

/**
 * Makes a store's write of an order's money or goods and lists the order for the Insights refresh, as one: in the
 * caller's transaction, or in one of their own when the caller has none. `write` answers what the store answers and
 * the order it was for.
 */
export async function withOrderListed<T>(
	context: TransactionContext | undefined,
	write: (session: ClientSession | undefined) => Promise<{ answer: T; orderId: string | null | undefined }>,
): Promise<T> {
	const run = async (within: TransactionContext | undefined): Promise<T> => {
		const session = sessionFrom(within);
		const { answer, orderId } = await write(session);
		await orderChanged(orderId, session);
		return answer;
	};
	return sessionFrom(context) ? run(context) : new MongoTransactionManager().withTransaction(run);
}

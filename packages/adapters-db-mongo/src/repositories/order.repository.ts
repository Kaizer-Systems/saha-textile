import { type Order, type OrderStatus, PURCHASED_STORED_ORDER_STATUSES } from '@saha-textile/contracts';
import {
	leftOutOf,
	type OrderRepository,
	type PageQuery,
	type PaidOrderLine,
	type Paginated,
	type PurchasedOrder,
	type PurchasedProduct,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import { type OrderDoc, OrderModel, ProductModel } from '../models/index';
import { withOrderListed } from './insight-order-changes';

export class MongoOrderRepository implements OrderRepository {
	async findById(id: string): Promise<Order | null> {
		const doc = await OrderModel.findById(id).lean<OrderDoc>().exec();
		return doc ? toOrder(doc) : null;
	}

	async findByOrderNumber(orderNumber: string): Promise<Order | null> {
		const doc = await OrderModel.findOne({ orderNumber }).lean<OrderDoc>().exec();
		return doc ? toOrder(doc) : null;
	}

	async listByUser(userId: string, query: PageQuery): Promise<Paginated<Order>> {
		const page = query.page && query.page > 0 ? query.page : 1;
		const pageSize = query.pageSize && query.pageSize > 0 ? query.pageSize : 20;
		const [docs, total] = await Promise.all([
			OrderModel.find({ userId })
				.sort({ createdAt: -1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<OrderDoc[]>()
				.exec(),
			OrderModel.countDocuments({ userId }).exec(),
		]);
		return { items: docs.map(toOrder), total, page, pageSize };
	}

	async listPurchased(): Promise<PurchasedOrder[]> {
		const [docs, fabrics] = await Promise.all([
			OrderModel.find({ status: { $in: PURCHASED_STORED_ORDER_STATUSES } })
				.lean<OrderDoc[]>()
				.exec(),
			ProductModel.distinct('_id', { soldBy: 'metre' }).exec(),
		]);
		// A line of fabric holds tenths of a metre, so 5.5 m would outrank 54 sarees.
		const cuts = new Set(fabrics.map(String));
		return docs.map(toOrder).map((order) => ({
			placedAt: order.createdAt ?? new Date(0).toISOString(),
			lines: order.lines.flatMap(({ productId, quantity, ...line }) => {
				const kept = quantity - leftOutOf(line);
				return kept > 0 ? [{ productId, quantity: cuts.has(productId) ? 1 : kept }] : [];
			}),
		}));
	}

	async paidTotalsBetween(from: string, to: string): Promise<{ orders: number; totalINR: number }> {
		const [row] = await OrderModel.aggregate<{ orders: number; totalINR: number }>([
			{
				$match: {
					status: { $in: [...PURCHASED_STORED_ORDER_STATUSES] },
					createdAt: { $gte: new Date(from), $lt: new Date(to) },
				},
			},
			{ $group: { _id: null, orders: { $sum: 1 }, totalINR: { $sum: '$totalINR' } } },
		]).exec();
		return { orders: row?.orders ?? 0, totalINR: row?.totalINR ?? 0 };
	}

	async hasLinesFor(productId: string): Promise<boolean> {
		return (await OrderModel.exists({ 'lines.productId': productId }).exec()) !== null;
	}

	async listPaidLinesBetween(from: string, to: string, productIds: readonly string[]): Promise<PaidOrderLine[]> {
		if (!productIds.length) return [];
		const docs = await OrderModel.find({
			status: { $in: PURCHASED_STORED_ORDER_STATUSES },
			createdAt: { $gte: new Date(from), $lt: new Date(to) },
			'lines.productId': { $in: [...productIds] },
		})
			.lean<OrderDoc[]>()
			.exec();
		const wanted = new Set(productIds);
		return docs.map(toOrder).flatMap((order) =>
			order.lines
				.filter((line) => wanted.has(line.productId))
				.map((line) => ({
					orderId: order.id,
					productId: line.productId,
					sku: line.sku,
					quantity: line.quantity,
					unitPriceINR: line.unitPriceINR,
				})),
		);
	}

	async listRecentlyPurchased(since: string, limit: number): Promise<PurchasedProduct[]> {
		const docs = await OrderModel.find({
			status: { $in: PURCHASED_STORED_ORDER_STATUSES },
			createdAt: { $gte: new Date(since) },
		})
			.sort({ createdAt: -1 })
			.limit(limit)
			.lean<OrderDoc[]>()
			.exec();
		const newest = new Map<string, string>();
		for (const order of docs.map(toOrder)) {
			const paid = order.statusTimeline.find((event) => event.status === 'placed')?.at ?? order.createdAt;
			if (!paid) continue;
			for (const line of order.lines) {
				if (!newest.has(line.productId)) newest.set(line.productId, paid);
			}
		}
		return [...newest]
			.map(([productId, purchasedAt]) => ({ productId, purchasedAt }))
			.sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt));
	}

	async save(order: Order, context?: TransactionContext): Promise<Order> {
		const { id, ...rest } = order;
		// The Insights rows are a copy of the order: it is listed for their refresh in this same write.
		return withOrderListed(context, async (session) => {
			const doc = await OrderModel.findByIdAndUpdate(
				id,
				{ $set: rest },
				{ upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, session },
			)
				.lean<OrderDoc>()
				.exec();
			return { answer: toOrder(doc as OrderDoc), orderId: id };
		});
	}

	async updateStatus(id: string, status: OrderStatus, note?: string): Promise<Order> {
		const event = { status, at: new Date().toISOString(), note };
		return withOrderListed(undefined, async (session) => {
			const doc = await OrderModel.findByIdAndUpdate(
				id,
				{ $set: { status }, $push: { statusTimeline: event } },
				{ returnDocument: 'after', session },
			)
				.lean<OrderDoc>()
				.exec();
			if (!doc) throw new Error(`Order not found: ${id}`);
			return { answer: toOrder(doc), orderId: id };
		});
	}
}

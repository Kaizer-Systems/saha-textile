import { LEGACY_ORDER_STATUS, type Order, OrderStatus, PURCHASED_STORED_ORDER_STATUSES } from '@saha-textile/contracts';
import {
	leftOutOf,
	lineTrail,
	type OrderRepository,
	type PaidOrderLine,
	type PaidSaleLine,
	type Paginated,
	type PurchasedOrder,
	type PurchasedProduct,
	type TransactionContext,
	type CustomerOrderListQuery,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import { type OrderDoc, OrderModel, ProductModel } from '../models/index';
import { withOrderListed } from './insight-order-changes';

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The stored statuses whose name of today holds the words ("awaiting pay" finds an old row's `pending` too). */
const statusesNamed = (words: string): string[] => {
	const wanted = words.toLowerCase().replace(/\s+/g, '_');
	const today: Array<[string, string]> = OrderStatus.options.map((status) => [status, status]);
	return [...today, ...Object.entries(LEGACY_ORDER_STATUS)]
		.filter(([, name]) => name.includes(wanted))
		.map(([stored]) => stored);
};

const userOrdersFilter = (userId: string, query: CustomerOrderListQuery): Record<string, unknown> => {
	const search = query.search?.trim();
	const words = search ? new RegExp(escapeRegex(search), 'i') : null;
	const placed = {
		...(query.from ? { $gte: new Date(query.from) } : {}),
		...(query.to ? { $lt: new Date(query.to) } : {}),
	};
	return {
		userId,
		...(query.from || query.to ? { createdAt: placed } : {}),
		...(search && words
			? { $or: [{ orderNumber: words }, { _id: words }, { status: { $in: statusesNamed(search) } }] }
			: {}),
	};
};

/** What the weekly count reads of an order, and how many orders MongoDB sends at once. */
interface CountedOrder {
	createdAt?: Date;
	lines?: Array<Pick<Order['lines'][number], 'productId' | 'quantity' | 'leftOut'>>;
}
const COUNTED_AT_ONCE = 1_000;

export class MongoOrderRepository implements OrderRepository {
	async findById(id: string): Promise<Order | null> {
		const doc = await OrderModel.findById(id).lean<OrderDoc>().exec();
		return doc ? toOrder(doc) : null;
	}

	async findByOrderNumber(orderNumber: string): Promise<Order | null> {
		const doc = await OrderModel.findOne({ orderNumber }).lean<OrderDoc>().exec();
		return doc ? toOrder(doc) : null;
	}

	async listByUser(userId: string, query: CustomerOrderListQuery): Promise<Paginated<Order>> {
		const page = query.page && query.page > 0 ? query.page : 1;
		const pageSize = query.pageSize && query.pageSize > 0 ? query.pageSize : 20;
		const filter = userOrdersFilter(userId, query);
		const [docs, total] = await Promise.all([
			OrderModel.find(filter)
				.sort({ createdAt: -1, _id: -1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<OrderDoc[]>()
				.exec(),
			OrderModel.countDocuments(filter).exec(),
		]);
		return { items: docs.map(toOrder), total, page, pageSize };
	}

	async *eachPurchased(): AsyncIterable<PurchasedOrder> {
		// A line of fabric holds tenths of a metre, so 5.5 m would outrank 54 sarees.
		const cuts = new Set((await ProductModel.distinct('_id', { soldBy: 'metre' }).exec()).map(String));
		const orders = OrderModel.find(
			{ status: { $in: PURCHASED_STORED_ORDER_STATUSES } },
			// Only what is counted: an order whole, with its addresses and its lines as they were sold, is many times that.
			{ createdAt: 1, 'lines.productId': 1, 'lines.quantity': 1, 'lines.leftOut.quantity': 1 },
		)
			// In an order that no change moves an order in, so none is read twice or passed over while it is sent or paid.
			.sort({ _id: 1 })
			.lean<CountedOrder>()
			.cursor({ batchSize: COUNTED_AT_ONCE });
		for await (const { createdAt, lines } of orders) {
			yield {
				placedAt: (createdAt ?? new Date(0)).toISOString(),
				lines: (lines ?? []).flatMap(({ productId, quantity, ...line }) => {
					const kept = quantity - leftOutOf(line);
					return kept > 0 ? [{ productId, quantity: cuts.has(productId) ? 1 : kept }] : [];
				}),
			};
		}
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
					lineTotalINR: line.lineTotalINR,
				})),
		);
	}

	async listPaidLinesInSale(saleEventId: string): Promise<PaidSaleLine[]> {
		const docs = await OrderModel.find({
			status: { $in: PURCHASED_STORED_ORDER_STATUSES },
			// `$type` as the partial index has it: without it MongoDB reads every paid order instead.
			'lines.pricing.saleEventId': { $eq: saleEventId, $type: 'string' },
		})
			.lean<OrderDoc[]>()
			.exec();
		return docs.map(toOrder).flatMap((order) => {
			const itemOf = (line: Order['lines'][number]) => ({
				lineId: line.lineId as string,
				productId: line.productId,
				title: line.title.en,
				sku: line.sku,
				quantity: line.quantity,
			});
			const loweredSets = new Map<string | null | undefined, PaidSaleLine['set']>(
				order.lines
					.filter((line) => line.set?.saleEventId === saleEventId)
					.map((line) => [line.lineId, itemOf(line)]),
			);
			return order.lines.flatMap((line): PaidSaleLine[] => {
				const { pricing } = line;
				if (pricing?.saleEventId !== saleEventId) return [];
				// Without what a stock-out note left out, as the order page splits the line.
				const went = lineTrail({ lines: [line] }).find((row) => row.part === 'going');
				return [
					{
						orderId: order.id,
						...itemOf(line),
						soldBy: line.soldBy ?? 'piece',
						sold: { quantity: went?.quantity ?? 0, totalINR: went?.totalINR ?? 0 },
						regularUnitINR: pricing.regularUnitINR,
						// The sale price stands on every line that names its sale.
						saleUnitINR: pricing.saleUnitINR as number,
						set: loweredSets.get(line.parentLineId) ?? null,
					},
				];
			});
		});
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

import {
	type DashboardRange,
	type I18nString,
	type Order,
	PURCHASED_STORED_ORDER_STATUSES,
	type Review,
} from '@saha-textile/contracts';
import {
	type DashboardLocationSales,
	type DashboardMonthReturns,
	type DashboardMonthRevenue,
	type DashboardProductSales,
	type DashboardRepository,
	type DashboardSalesTotals,
	type DashboardVariantStock,
	billedUnits,
	istDay,
	roundMoney,
} from '@saha-textile/core-domain';

import { toOrder } from '../mappers';
import {
	CreditNoteModel,
	CustomerModel,
	type OrderDoc,
	OrderModel,
	ProductModel,
	ProductVariantModel,
	type ReviewDoc,
	ReviewModel,
} from '../models/index';
import { toReview } from './content.repository';

/** Months on the chart group in India time, not UTC, so a late-night order lands correctly. */
const SHOP_TIME_ZONE = 'Asia/Kolkata';

/** Enough for any real category. Past it, the report reads the first products in the category. */
const CATEGORY_PRODUCT_CAP = 2000;

const purchasedWithin = (range: DashboardRange) => ({
	status: { $in: [...PURCHASED_STORED_ORDER_STATUSES] },
	createdAt: { $gte: new Date(range.from), $lt: new Date(range.to) },
});

/** What an order comes to without the pieces its stock-out notes left out, whose money goes back to the buyer. */
const BILLED = { $subtract: ['$totalINR', { $ifNull: ['$balance.leftOutINR', 0] }] };

export class MongoDashboardRepository implements DashboardRepository {
	async salesTotals(range: DashboardRange): Promise<DashboardSalesTotals> {
		const [totals] = await OrderModel.aggregate<DashboardSalesTotals>([
			{ $match: purchasedWithin(range) },
			{ $group: { _id: null, revenueINR: { $sum: BILLED }, orders: { $sum: 1 } } },
		]).exec();
		return { revenueINR: totals?.revenueINR ?? 0, orders: totals?.orders ?? 0 };
	}

	revenueByMonth(range: DashboardRange): Promise<DashboardMonthRevenue[]> {
		return OrderModel.aggregate<DashboardMonthRevenue>([
			{ $match: purchasedWithin(range) },
			{
				$group: {
					_id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: SHOP_TIME_ZONE } },
					revenueINR: { $sum: BILLED },
					orders: { $sum: 1 },
				},
			},
			{ $project: { _id: 0, month: '$_id', revenueINR: 1, orders: 1 } },
			{ $sort: { month: 1 } },
		]).exec();
	}

	/** A credit note's own `date` is an India day, so the range's instants become India days (the end exclusive). */
	returnsByMonth(range: DashboardRange): Promise<DashboardMonthReturns[]> {
		const lastDay = istDay(new Date(new Date(range.to).getTime() - 1));
		return CreditNoteModel.aggregate<DashboardMonthReturns>([
			{ $match: { status: 'issued', date: { $gte: istDay(range.from), $lte: lastDay } } },
			{ $group: { _id: { $substrBytes: ['$date', 0, 7] }, returnsINR: { $sum: '$totalINR' } } },
			{ $project: { _id: 0, month: '$_id', returnsINR: 1 } },
			{ $sort: { month: 1 } },
		]).exec();
	}

	salesByLocation(range: DashboardRange): Promise<DashboardLocationSales[]> {
		return OrderModel.aggregate<DashboardLocationSales>([
			{ $match: purchasedWithin(range) },
			{
				$group: {
					_id: { $ifNull: ['$shipsFromLocationId', null] },
					revenueINR: { $sum: BILLED },
					orders: { $sum: 1 },
				},
			},
			{ $project: { _id: 0, locationId: '$_id', revenueINR: 1, orders: 1 } },
			{ $sort: { revenueINR: -1, locationId: 1 } },
		]).exec();
	}

	async recentOrders(limit: number, locationIds?: readonly string[] | null): Promise<Order[]> {
		if (locationIds && !locationIds.length) return [];
		const ids = locationIds ? [...locationIds] : null;
		// An order split between locations is each location's order; one with no location yet is everyone's.
		const filter = ids
			? {
					$or: [
						{ shipsFromLocationId: { $in: ids } },
						{ 'lines.fromLocationId': { $in: ids } },
						{ shipsFromLocationId: null },
					],
				}
			: {};
		const docs = await OrderModel.find(filter).sort({ createdAt: -1 }).limit(limit).lean<OrderDoc[]>().exec();
		return docs.map(toOrder);
	}

	async topProducts(range: DashboardRange, limit: number): Promise<DashboardProductSales[]> {
		const rows = await OrderModel.aggregate<{
			_id: string;
			title: I18nString;
			lastSoldAt: Date;
			orders: number;
			soldBy: 'piece' | 'metre';
			units: number;
			cuts: number;
			revenueINR: number;
		}>([
			{ $match: purchasedWithin(range) },
			{ $sort: { createdAt: 1 } },
			{ $unwind: '$lines' },
			// What Insights counts as sold: a set's own line holds no money and its pieces are lines of their own, and
			// pieces a stock-out note left out stay on the line but are never invoiced or sent.
			{ $match: { 'lines.role': { $ne: 'bundle' } } },
			{ $addFields: { kept: { $subtract: ['$lines.quantity', { $sum: '$lines.leftOut.quantity' }] } } },
			{ $match: { kept: { $gt: 0 } } },
			{
				$addFields: {
					// The line's amount after its coupon, for the pieces that go.
					sales: {
						$divide: [
							{
								$multiply: [
									{ $subtract: ['$lines.lineTotalINR', { $ifNull: ['$lines.couponINR', 0] }] },
									'$kept',
								],
							},
							'$lines.quantity',
						],
					},
				},
			},
			{
				$group: {
					_id: '$lines.productId',
					title: { $last: '$lines.title' },
					lastSoldAt: { $last: '$createdAt' },
					// da-top (19 Dec 2026): each order once, however many of its lines carry the product.
					orderIds: { $addToSet: '$_id' },
					units: { $sum: '$kept' },
					cuts: { $sum: 1 },
					revenueINR: { $sum: '$sales' },
				},
			},
			{
				$lookup: {
					from: ProductModel.collection.name,
					localField: '_id',
					foreignField: '_id',
					pipeline: [{ $project: { soldBy: 1 } }],
					as: 'product',
				},
			},
			{
				$addFields: {
					orders: { $size: '$orderIds' },
					soldBy: { $ifNull: [{ $first: '$product.soldBy' }, 'piece'] },
				},
			},
			// A cut of fabric is one piece, so a length never outranks sarees by its tenths of a metre.
			{ $addFields: { sold: { $cond: [{ $eq: ['$soldBy', 'metre'] }, '$cuts', '$units'] } } },
			{ $sort: { sold: -1, revenueINR: -1, _id: 1 } },
			{ $limit: limit },
			{ $project: { title: 1, lastSoldAt: 1, orders: 1, soldBy: 1, units: 1, cuts: 1, revenueINR: 1 } },
		]).exec();
		return rows.map(({ _id, lastSoldAt, units, cuts, ...row }) => {
			const measured = billedUnits(units, row.soldBy);
			return {
				...row,
				productId: _id,
				lastSoldAt: new Date(lastSoldAt).toISOString(),
				quantitySold: row.soldBy === 'metre' ? cuts : units,
				metresSold: row.soldBy === 'metre' ? measured : null,
				revenueINR: roundMoney(row.revenueINR),
				// The price of one piece, or of one metre.
				averagePriceINR: Math.round(row.revenueINR / measured),
			};
		});
	}

	customerCount(): Promise<number> {
		return CustomerModel.countDocuments({ status: { $ne: 'deleted' } }).exec();
	}

	async lowestStock(input: { limit: number; categoryId?: string }): Promise<DashboardVariantStock[]> {
		const [inCategory, fabrics] = await Promise.all([
			input.categoryId ? this.liveProductIds(input.categoryId) : null,
			ProductModel.distinct('_id', { status: 'live', soldBy: 'metre' }).exec(),
		]);
		const rows = await ProductVariantModel.aggregate<{
			_id: string;
			productId: string;
			sku: string;
			stock: { quantity: number; held?: number; lowStockThreshold?: number | null };
			free: number;
			product: {
				title: I18nString;
				soldBy?: 'piece' | 'metre';
				lowStockThreshold?: number | null;
				media?: { gallery?: string[] };
			};
		}>([
			{
				$match: {
					status: 'live',
					'stock.tracked': true,
					...(inCategory ? { productId: { $in: inCategory } } : {}),
				},
			},
			// Free to sell, as the stock list says it: on hand, less held, less kept for orders and transfers.
			{
				$addFields: {
					free: {
						$subtract: [
							'$stock.quantity',
							{ $add: [{ $ifNull: ['$stock.held', 0] }, { $ifNull: ['$stock.reserved', 0] }] },
						],
					},
				},
			},
			// Fabric keeps its stock in tenths of a metre: 4 m (40) comes before 5 pieces, not after 39.
			{
				$addFields: {
					counted: { $cond: [{ $in: ['$productId', fabrics] }, { $divide: ['$free', 10] }, '$free'] },
				},
			},
			{ $sort: { counted: 1, _id: 1 } },
			{ $lookup: { from: 'products', localField: 'productId', foreignField: '_id', as: 'product' } },
			{ $unwind: '$product' },
			{ $match: { 'product.status': 'live' } },
			{ $limit: input.limit },
			{
				$project: {
					productId: 1,
					sku: 1,
					stock: 1,
					free: 1,
					'product.title': 1,
					'product.soldBy': 1,
					'product.lowStockThreshold': 1,
					'product.media.gallery': 1,
				},
			},
		]).exec();
		return rows.map((row) => ({
			variantId: row._id,
			productId: row.productId,
			sku: row.sku,
			title: row.product.title,
			galleryAssetId: row.product.media?.gallery?.[0] ?? null,
			soldBy: row.product.soldBy ?? 'piece',
			quantity: row.free,
			variantThreshold: row.stock.lowStockThreshold ?? null,
			productThreshold: row.product.lowStockThreshold ?? null,
		}));
	}

	async latestReviews(limit: number): Promise<Review[]> {
		const docs = await ReviewModel.find().sort({ createdAt: -1 }).limit(limit).lean<ReviewDoc[]>().exec();
		return docs.map(toReview);
	}

	private async liveProductIds(categoryId: string): Promise<string[]> {
		const products = await ProductModel.find({ status: 'live', categoryIds: categoryId })
			.select({ _id: 1 })
			.limit(CATEGORY_PRODUCT_CAP)
			.lean<Array<{ _id: string }>>()
			.exec();
		return products.map((product) => product._id);
	}
}

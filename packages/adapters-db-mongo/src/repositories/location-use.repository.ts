import type {
	LocationOrderLine,
	LocationShortfall,
	LocationStockLine,
	LocationTransferLine,
	LocationUse,
	LocationUsePort,
} from '@saha-textile/core-domain';

import { EmployeeModel } from '../models/bank.model';
import { CashBoxModel, CashSheetModel } from '../models/cash.model';
import { InventoryCostLayerModel } from '../models/inventory.model';
import { LocationStockModel } from '../models/location-stock.model';
import { OrderModel } from '../models/order.model';
import { ProductVariantModel } from '../models/product-variant.model';
import { ProductModel } from '../models/product.model';
import { StockTransferModel } from '../models/transfer.model';

/** Transfers still on their way: not received, rejected or cancelled. */
const OPEN_TRANSFER = ['requested', 'packing', 'in_transit'];
/** Orders placed and not yet shipped. */
const OPEN_ORDER = ['placed', 'processing', 'packed'];

/** K3: the cost layers at a location; for the default stock location also those placed before locations (F4). */
const layersAt = (locationId: string, orUnplaced: boolean) =>
	orUnplaced ? { $or: [{ locationId }, { locationId: null }, { locationId: { $exists: false } }] } : { locationId };

/** Brief 26 B8: what is still open or held at a location, counted where each is kept. */
export class MongoLocationUse implements LocationUsePort {
	async usage(locationId: string, today: string): Promise<LocationUse> {
		const boxes = (await CashBoxModel.find({ locationId }).select('_id').lean<{ _id: string }[]>().exec()).map(
			(b) => b._id,
		);
		const [openSheets, stock, staff, openTransfers, openOrders] = await Promise.all([
			boxes.length ? CashSheetModel.countDocuments({ boxId: { $in: boxes }, status: 'open' }).exec() : 0,
			LocationStockModel.aggregate<{ units: number }>([
				{ $match: { locationId } },
				{ $group: { _id: null, units: { $sum: '$onHand' } } },
			]).exec(),
			EmployeeModel.countDocuments({
				locationId,
				$or: [{ leftOn: null }, { leftOn: { $exists: false } }, { leftOn: { $gte: today } }],
			}).exec(),
			StockTransferModel.countDocuments({
				status: { $in: OPEN_TRANSFER },
				$or: [{ fromLocationId: locationId }, { toLocationId: locationId }],
			}).exec(),
			OrderModel.countDocuments({ shipsFromLocationId: locationId, status: { $in: OPEN_ORDER } }).exec(),
		]);
		return { openSheets, stockUnits: Math.max(0, stock[0]?.units ?? 0), staff, openTransfers, openOrders };
	}

	/** K3: the cost layers kept here, each remaining unit at its own cost. */
	async stockValuePaise(locationId: string, orUnplaced: boolean): Promise<number> {
		const [sum] = await InventoryCostLayerModel.aggregate<{ paise: number }>([
			{ $match: { ...layersAt(locationId, orUnplaced), quantityRemaining: { $gt: 0 } } },
			{ $group: { _id: null, paise: { $sum: { $multiply: ['$quantityRemaining', '$unitCostINR', 100] } } } },
		]).exec();
		return Math.max(0, Math.round(sum?.paise ?? 0));
	}

	async stockLines(
		locationId: string,
		filter: { variantIds?: readonly string[]; page: number; pageSize: number; orUnplaced: boolean },
	): Promise<{ lines: LocationStockLine[]; total: number }> {
		const match = {
			locationId,
			$or: [{ onHand: { $gt: 0 } }, { held: { $gt: 0 } }, { reserved: { $gt: 0 } }],
			...(filter.variantIds ? { variantId: { $in: [...filter.variantIds] } } : {}),
		};
		const [rows, total] = await Promise.all([
			LocationStockModel.find(match)
				.sort({ variantId: 1 })
				.skip((filter.page - 1) * filter.pageSize)
				.limit(filter.pageSize)
				.lean<{ variantId: string; onHand?: number; held?: number; reserved?: number }[]>()
				.exec(),
			LocationStockModel.countDocuments(match).exec(),
		]);
		const values = rows.length
			? await InventoryCostLayerModel.aggregate<{ _id: string; paise: number }>([
					{
						$match: {
							...layersAt(locationId, filter.orUnplaced),
							variantId: { $in: rows.map((r) => r.variantId) },
							quantityRemaining: { $gt: 0 },
						},
					},
					{
						$group: {
							_id: '$variantId',
							paise: { $sum: { $multiply: ['$quantityRemaining', '$unitCostINR', 100] } },
						},
					},
				]).exec()
			: [];
		const paise = new Map(values.map((v) => [v._id, Math.round(v.paise)]));
		return {
			lines: rows.map((r) => ({
				variantId: r.variantId,
				onHand: r.onHand ?? 0,
				held: r.held ?? 0,
				reserved: r.reserved ?? 0,
				valuePaise: paise.get(r.variantId) ?? 0,
			})),
			total,
		};
	}

	async cashToday(
		locationId: string,
		today: string,
	): Promise<{ state: 'open' | 'closed' | 'none'; openedAt: string | null }> {
		const boxes = (await CashBoxModel.find({ locationId }).select('_id').lean<{ _id: string }[]>().exec()).map(
			(b) => b._id,
		);
		const sheets = boxes.length
			? await CashSheetModel.find({ boxId: { $in: boxes }, date: today })
					.sort({ openedAt: 1 })
					.lean<{ status: string; openedAt: string }[]>()
					.exec()
			: [];
		const open = sheets.find((s) => s.status === 'open');
		if (open) return { state: 'open', openedAt: open.openedAt };
		return { state: sheets.length ? 'closed' : 'none', openedAt: null };
	}

	async openOrders(locationId: string, limit: number): Promise<LocationOrderLine[]> {
		const docs = await OrderModel.find({ shipsFromLocationId: locationId, status: { $in: OPEN_ORDER } })
			.sort({ createdAt: -1 })
			.limit(limit)
			.lean<
				{
					_id: string;
					orderNumber: string;
					createdAt?: Date;
					buyer?: { name?: string };
					status: string;
					totalINR: number;
				}[]
			>()
			.exec();
		return docs.map((d) => ({
			id: d._id,
			orderNumber: d.orderNumber,
			placedAt: (d.createdAt ?? new Date(0)).toISOString(),
			buyerName: d.buyer?.name ?? null,
			status: d.status,
			totalINR: d.totalINR,
		}));
	}

	async transfers(locationId: string, limit: number): Promise<LocationTransferLine[]> {
		const docs = await StockTransferModel.find({
			$or: [{ fromLocationId: locationId }, { toLocationId: locationId }],
		})
			.sort({ createdAt: -1 })
			.limit(limit)
			.lean<
				{
					_id: string;
					number?: string | null;
					fromLocationId: string;
					toLocationId: string;
					status: string;
					lines?: { soldBy?: string; quantity: number }[];
					createdAt: string;
				}[]
			>()
			.exec();
		const open = (status: string) => (OPEN_TRANSFER.includes(status) ? 0 : 1);
		return docs
			.map((d) => ({
				id: d._id,
				number: d.number ?? null,
				fromLocationId: d.fromLocationId,
				toLocationId: d.toLocationId,
				status: d.status,
				pieces: (d.lines ?? []).reduce((sum, l) => sum + (l.soldBy === 'metre' ? 1 : l.quantity), 0),
				createdAt: d.createdAt,
			}))
			.sort((a, b) => open(a.status) - open(b.status));
	}

	async belowZero(locationIds: readonly string[] | null, limit: number): Promise<LocationShortfall[]> {
		const count = (field: string) => ({ $ifNull: [field, 0] });
		const short = {
			$subtract: [{ $add: [count('$held'), count('$reserved')] }, count('$onHand')],
		};
		return LocationStockModel.aggregate<LocationShortfall>([
			{
				$match: {
					...(locationIds ? { locationId: { $in: [...locationIds] } } : {}),
					$expr: { $gt: [short, 0] },
				},
			},
			{
				$lookup: {
					from: ProductVariantModel.collection.collectionName,
					localField: 'variantId',
					foreignField: '_id',
					as: 'variant',
				},
			},
			{ $unwind: '$variant' },
			// Stock nobody tracks has no floor, so nothing about it is short.
			{ $match: { 'variant.stock.tracked': { $ne: false } } },
			{
				$lookup: {
					from: ProductModel.collection.collectionName,
					localField: 'variant.productId',
					foreignField: '_id',
					as: 'product',
				},
			},
			{ $unwind: '$product' },
			{ $sort: { updatedAt: 1, _id: 1 } },
			{ $limit: limit },
			{
				$project: {
					_id: 0,
					variantId: 1,
					locationId: 1,
					title: { $ifNull: ['$product.title.en', '$variant.sku'] },
					sku: '$variant.sku',
					short,
					soldBy: { $ifNull: ['$product.soldBy', 'piece'] },
					since: { $ifNull: ['$updatedAt', new Date(0).toISOString()] },
				},
			},
		]).exec();
	}
}

import type { LocationUse, LocationUsePort } from '@saha-textile/core-domain';

import { EmployeeModel } from '../models/bank.model';
import { CashBoxModel, CashSheetModel } from '../models/cash.model';
import { LocationStockModel } from '../models/location-stock.model';
import { OrderModel } from '../models/order.model';
import { StockTransferModel } from '../models/transfer.model';

/** Transfers still on their way: not received, rejected or cancelled. */
const OPEN_TRANSFER = ['requested', 'packing', 'in_transit'];
/** Orders placed and not yet shipped. */
const OPEN_ORDER = ['placed', 'processing', 'packed'];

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
}

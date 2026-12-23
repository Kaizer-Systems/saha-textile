import { defaultStockLocation } from '@saha-textile/core-domain';

import { InventorySettingsModel, PurchaseInvoiceModel, PurchaseOrderModel, PurchaseReturnModel } from '../models/index';
import { MongoLocationRepository } from '../repositories/location.repository';

/** Rows that name no location in `field` (never set, or set to null). */
const unplaced = (field: string) => ({ $or: [{ [field]: { $exists: false } }, { [field]: null }] });

/**
 * Migration 0022 (brief "Locations, refunds and money from abroad" §1, decision 2, approved 2026-12-07): purchase
 * orders, entries and returns made before purchases were tied to a location get the default stock location, where
 * their stock is already counted; the purchase settings' default deliver-to becomes that location when none is set.
 * An old order keeps the Deliver to text it was typed with, for its print. Only rows still without a location change,
 * so running it again changes nothing.
 */
export async function placePurchasesAtDefaultLocation(): Promise<string> {
	const locations = await new MongoLocationRepository().list();
	const place = locations.find((location) => location.id === defaultStockLocation(locations));
	if (!place) return 'no warehouse yet, so no purchases to place';
	const home = place.id;
	const [orders, entries, returns] = await Promise.all([
		PurchaseOrderModel.updateMany(unplaced('deliverToLocationId'), { $set: { deliverToLocationId: home } }).exec(),
		PurchaseInvoiceModel.updateMany(unplaced('locationId'), { $set: { locationId: home } }).exec(),
		PurchaseReturnModel.updateMany(unplaced('locationId'), { $set: { locationId: home } }).exec(),
	]);
	const settings = await InventorySettingsModel.findById('inventory').lean().exec();
	const setDefault = !!settings && !settings['defaultDeliverToLocationId'];
	if (setDefault)
		await InventorySettingsModel.updateOne(
			{ _id: 'inventory' },
			{ $set: { defaultDeliverToLocationId: home } },
		).exec();
	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	return `placed ${count(orders.modifiedCount, 'purchase order', 'purchase orders')}, ${count(entries.modifiedCount, 'entry', 'entries')} and ${count(returns.modifiedCount, 'return', 'returns')} at ${place.name}${setDefault ? '; the default deliver-to is now that location' : ''}`;
}

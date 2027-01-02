import { defaultStockLocation, offWebsiteLocations } from '@saha-textile/core-domain';

import { MongoLocationRepository } from '../repositories/location.repository';
import { MongoStockMovement } from '../repositories/purchasing.repository';
import { MongoSearchOutboxRepository } from '../repositories/search-outbox.repository';
import { MongoTransactionManager } from '../transaction-manager';

/**
 * Migration 0023 (brief "Locations, refunds and money from abroad" §2, decision 4 Option A, approved 2026-12-07): the
 * website sells only stock at the active locations that hold stock and ship online orders. Stock that has no location
 * yet is placed at the default stock location first (it ships online, so nothing about it changes for the website),
 * then each variant's free stock at the other locations is worked out from its split by location, and the products
 * whose figure changed are queued for search in the same transaction. Working it out again gives the same figures, so a
 * second run changes nothing.
 */
export async function keepStoreStockOffTheWebsite(): Promise<string> {
	const locations = await new MongoLocationRepository().list();
	const home = defaultStockLocation(locations);
	const movement = new MongoStockMovement();
	const placed = home ? await movement.placeUnlocatedStock(home) : null;
	const counted = await new MongoTransactionManager().withTransaction(async () => {
		const changed = await movement.recountOffWebsite(offWebsiteLocations(locations));
		if (changed.productIds.length) await new MongoSearchOutboxRepository().request(changed.productIds, new Date());
		return changed;
	});
	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	return `${placed ? `placed ${count(placed.variants, 'variant', 'variants')} without a location; ` : ''}${count(counted.variants, 'variant', 'variants')} now keep stock off the website, ${count(counted.productIds.length, 'product', 'products')} queued for search`;
}

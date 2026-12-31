import {
	MongoBundlePriceMethodRepository,
	MongoCategoryRepository,
	MongoProductBundleRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSearchOutboxRepository,
	MongoShopEventRepository,
} from '@saha-textile/adapters-db-mongo';
import { drainStockMoved, type BundleStockSyncResult } from '@saha-textile/core-domain';

import { BundleReader } from '../catalog/bundles/bundle-reader';
import { BundleStockService } from '../catalog/bundles/bundle-stock.service';
import { SalePriceBook } from '../events/sale-price-book';

/**
 * The worker's half of a set's stock: one pass over the products whose stock moved (`requestStockMoved`), working out
 * every set each one reaches and queueing it for search. It runs before each pass over the search changes, so a set
 * reaches search in the same round as its new stock.
 */
export function composeBundleStockSync(): () => Promise<BundleStockSyncResult> {
	const queue = new MongoSearchOutboxRepository();
	const products = new MongoProductRepository();
	// A price rule may ask whether a piece is on sale today, and so close a choice: the published sales, read once a pass.
	const sales = new SalePriceBook(new MongoShopEventRepository(), products, new MongoCategoryRepository());
	const sets = new BundleStockService(
		new MongoProductBundleRepository(),
		products,
		new BundleReader(products, new MongoProductVariantRepository(), new MongoBundlePriceMethodRepository(), sales),
	);
	return () =>
		drainStockMoved({
			queue,
			prepare: () => sales.refresh(),
			setsOf: (productId, leftCategoryIds) => sets.setsOf(productId, leftCategoryIds),
			refreshSet: (setId) => sets.refreshBundle(setId),
			queueSearch: (setIds) => queue.request(setIds, new Date()),
		});
}

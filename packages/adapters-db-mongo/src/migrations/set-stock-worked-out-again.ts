import { ProductBundleModel } from '../models/index';
import { MongoSearchOutboxRepository } from '../repositories/search-outbox.repository';

/**
 * Migration 0084. A set's stock is worked out from its pieces and kept on the set. An order that sold a piece used to
 * have it worked out again from a timer in the memory of the API copy that took the order, so a copy that stopped first,
 * or an order whose save took longer, left the set showing pieces already sold; a set with a level filled from a category
 * was not worked out at all when one of those pieces sold. The request is now written with the order.
 *
 * This step asks for every set to be worked out once, on the search change queue; the worker does it on its next passes.
 * No set, product, price, stock or order is written here.
 *
 * Safe to run twice: a set asked for again is worked out again from its pieces, to the same figure.
 */
export async function workOutEverySetAgain(): Promise<string> {
	const productIds = await ProductBundleModel.distinct('productId').exec();
	await new MongoSearchOutboxRepository().requestStockMoved(productIds, new Date());
	return `the stock of ${productIds.length} sets will be worked out again by the worker`;
}

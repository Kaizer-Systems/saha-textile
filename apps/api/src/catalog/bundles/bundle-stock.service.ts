import type { ProductBundleRepository, ProductRepository } from '@saha-textile/core-domain';

import type { BundleReader } from './bundle-reader';

/** How often one set is worked out again because it, or its saved stock, changed while it was being worked out. */
const TRIES = 10;

/**
 * Keeps each bundle's worked-out stock current (V3, approved 22 Nov 2026): whenever a piece's stock moves (purchase
 * entry, order, return, count, adjustment, the product form), every bundle holding that piece is worked out again
 * and saved, so the Bundles list and its filters stay fast on a large catalogue. The shop's set page shows the saved
 * figure too, so it follows its pieces rather than being worked out on each visit.
 *
 * Only the worker calls it (`composeBundleStockSync`). Whoever changes a piece asks for it on the search change queue, in
 * the transaction of the change (`requestStockMoved`), so a copy that stops after its commit never leaves a set behind.
 */
export class BundleStockService {
	constructor(
		private readonly bundles: ProductBundleRepository,
		private readonly products: ProductRepository,
		private readonly reader: BundleReader,
	) {}

	/**
	 * Every set a stock change of this product reaches, by product id: the sets that hold it as a piece or an extra,
	 * the sets with a level filled from one of its categories, or from one it has just left (`leftCategoryIds`), and the
	 * product itself when it is a set.
	 */
	async setsOf(productId: string, leftCategoryIds: readonly string[] = []): Promise<string[]> {
		const product = await this.products.findById(productId, 'admin');
		const holding = await this.bundles.listContaining(productId);
		const filled = await this.bundles.listFilledFrom([...(product?.categoryIds ?? []), ...leftCategoryIds]);
		return [
			...new Set([
				...(product?.type === 'bundle' ? [productId] : []),
				...[...holding, ...filled].map((bundle) => bundle.productId),
			]),
		];
	}

	/**
	 * Works out one bundle's stock now and saves it. The save holds only while nobody else saved the set or its stock
	 * since it was read, before its pieces were; otherwise it is read and worked out again. So of two copies at once the
	 * figure that stays is always one worked out after every earlier save, never the older of the two.
	 */
	async refreshBundle(bundleProductId: string): Promise<void> {
		for (let attempt = 0; attempt < TRIES; attempt += 1) {
			const read = await this.bundles.readForStock(bundleProductId);
			if (!read) return;
			const product = await this.products.findById(bundleProductId, 'admin');
			const stock = this.reader.stock(await this.reader.resolve(read.bundle), product?.lowStockThreshold ?? null);
			if (await this.bundles.saveStock(bundleProductId, stock, read.stockRevision)) return;
		}
		throw new Error(`the stock of set ${bundleProductId} changed ${TRIES} times while it was worked out`);
	}
}

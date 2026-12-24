import { Logger } from '@nestjs/common';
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
 * An order's stock move asks for it through the search change queue, in the order's own transaction, and the worker
 * does it (`composeBundleStockSync`). The other callers ask for it here, right after their own save.
 */
export class BundleStockService {
	private readonly logger = new Logger('BundleStock');

	constructor(
		private readonly bundles: ProductBundleRepository,
		private readonly products: ProductRepository,
		private readonly reader: BundleReader,
	) {}

	/**
	 * Every set a stock change of this product reaches, by product id: the sets that hold it as a piece or an extra,
	 * the sets with a level filled from one of its categories, and the product itself when it is a set.
	 */
	async setsOf(productId: string): Promise<string[]> {
		const product = await this.products.findById(productId, 'admin');
		const holding = await this.bundles.listContaining(productId);
		const filled = product ? await this.bundles.listFilledFrom(product.categoryIds) : [];
		return [
			...new Set([
				...(product?.type === 'bundle' ? [productId] : []),
				...[...holding, ...filled].map((bundle) => bundle.productId),
			]),
		];
	}

	/** Refreshes every bundle these products reach. Never throws: a stock move must not fail on it. */
	async refreshContaining(productIds: readonly string[]): Promise<number> {
		const seen = new Set<string>();
		try {
			for (const productId of new Set(productIds)) {
				for (const setId of await this.setsOf(productId)) {
					if (seen.has(setId)) continue;
					await this.refreshBundle(setId);
					seen.add(setId);
				}
			}
		} catch (error) {
			this.logger.warn(`Bundle stock not refreshed: ${error instanceof Error ? error.message : String(error)}`);
		}
		return seen.size;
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

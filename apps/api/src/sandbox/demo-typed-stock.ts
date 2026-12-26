/**
 * The demo catalogue's typed stock, for the sandbox's opening stock (brief 16.5 follow-up, 3 Dec 2026). The demo
 * catalogue seed types a quantity on each variant with no document behind it. The demo-orders tool takes those
 * quantities off the variants and posts them back as one opening-stock load through the Opening stock routes, keyed on
 * the first day of the books (1 April 2025) and standing on the day before, so no piece is sold before it was in stock.
 *
 * Taking them off is the one step no route does (stock otherwise moves only through documents), the same step the
 * local opening-stock seed takes; a row the Opening stock check refuses gets its typed quantity back.
 */

/** One variant's typed stock, as the Opening stock sheet takes it (metres for fabric). */
export interface TypedStockRow {
	sku: string;
	quantity: number;
	sellingINR: number;
}

export interface DemoTypedStock {
	/** Every variant with a typed quantity and no stock history, taken off the variant. */
	take(): Promise<TypedStockRow[]>;
	/** Puts the typed quantity back on these SKUs. */
	giveBack(skus: readonly string[]): Promise<void>;
}

interface VariantRow {
	_id: string;
	productId: string;
	sku: string;
	priceINR: number;
	salePriceINR?: number | null;
	stock?: { quantity?: number; held?: number };
}

type Query<T> = { lean(): { exec(): Promise<T> } };

/** The Mongoose models it reads and writes, as far as it uses them. */
export interface TypedStockModels {
	variants: {
		find(filter: object): Query<VariantRow[]>;
		updateMany(filter: object, update: object): { exec(): Promise<unknown> };
		updateOne(filter: object, update: object): { exec(): Promise<unknown> };
	};
	products: { find(filter: object): Query<Array<{ _id: string; soldBy?: string; type?: string }>> };
	ledger: { distinct(field: string, filter: object): { exec(): Promise<unknown[]> } };
	layers: { distinct(field: string, filter: object): { exec(): Promise<unknown[]> } };
}

export function typedStockOn(models: TypedStockModels): DemoTypedStock {
	const taken = new Map<string, VariantRow>();
	return {
		async take() {
			const variants = await models.variants
				.find({ 'stock.quantity': { $gt: 0 }, 'stock.tracked': { $ne: false } })
				.lean()
				.exec();
			const ids = variants.map((row) => row._id);
			const documented = new Set(
				[
					...(await models.ledger.distinct('variantId', { variantId: { $in: ids } }).exec()),
					...(await models.layers.distinct('variantId', { variantId: { $in: ids } }).exec()),
				].map(String),
			);
			const products = new Map(
				(
					await models.products
						.find({ _id: { $in: [...new Set(variants.map((row) => row.productId))] } })
						.lean()
						.exec()
				).map((row) => [row._id, row]),
			);
			// Bundles hold no stock of their own; a variant with history is already documented.
			const typed = variants.filter(
				(row) => !documented.has(row._id) && products.get(row.productId)?.type !== 'bundle',
			);
			if (!typed.length) return [];
			await models.variants
				.updateMany(
					{ _id: { $in: typed.map((row) => row._id) } },
					{ $set: { 'stock.quantity': 0, 'stock.held': 0 } },
				)
				.exec();
			for (const row of typed) taken.set(row.sku, row);
			return typed.map((row) => {
				const units = Math.round(row.stock?.quantity ?? 0);
				// The sheet takes metres for fabric; the stock itself is kept in tenths.
				const metre = products.get(row.productId)?.soldBy === 'metre';
				return {
					sku: row.sku,
					quantity: metre ? units / 10 : units,
					sellingINR: row.salePriceINR ?? row.priceINR,
				};
			});
		},
		async giveBack(skus) {
			for (const sku of skus) {
				const row = taken.get(sku);
				if (!row) continue;
				await models.variants
					.updateOne(
						{ _id: row._id },
						{ $set: { 'stock.quantity': row.stock?.quantity ?? 0, 'stock.held': row.stock?.held ?? 0 } },
					)
					.exec();
			}
		},
	};
}

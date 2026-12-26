import { withDatabase } from './database';

const run = Date.now().toString(36);

/** A copy of a live single-variant product with its own address, SKU and stock. */
export async function copyProduct(
	suffix: string,
	stock: number,
): Promise<{ slug: string; sku: string; id: string; variantId: string }> {
	return withDatabase(async (db) => {
		const products = db.collection('products');
		const variants = db.collection('productVariants');
		const base = await products.findOne({ status: 'live', type: 'simple' });
		if (!base) throw new Error('The demo catalogue has no live simple product to copy.');
		const id = `prd_e2e_${suffix}_${run}`;
		const slug = `e2e-${suffix}-${run}`;
		const sku = `E2E-${suffix.toUpperCase()}-${run}`.toUpperCase();
		const variantId = `var_e2e_${suffix}_${run}`;
		const variant = await variants.findOne({ productId: base['_id'] });
		await products.insertOne({
			...base,
			_id: id as never,
			slug,
			sku,
			title: { en: `E2E ${suffix}`, bn: `E2E ${suffix}` },
		});
		await variants.insertOne({
			...variant,
			_id: variantId as never,
			productId: id,
			sku,
			stock: { tracked: true, quantity: stock, held: 0, lowStockThreshold: null, allowBackorder: false },
		});
		return { slug, sku, id, variantId };
	});
}

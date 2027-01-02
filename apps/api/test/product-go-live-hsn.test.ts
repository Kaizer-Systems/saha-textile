import { Product } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { LanguageStore } from '../src/languages/language-store';
import { changeThrough } from './change-through';

/**
 * Brief 26 B8: the HSN code sets a product's tax and goes on every invoice, so a product can't go live without one:
 * on each variant, on the product, or on its main category, which an empty product HSN follows. Bundles have none.
 */

const both = { en: 'Silk saree', bn: 'রেশম শাড়ি' };
/** A product ready in every other way: both languages, an image with its alt text, no FAQ. */
const product = (over: Record<string, unknown> = {}) =>
	Product.parse({
		id: 'prd_silk',
		type: 'simple',
		sku: 'SAR-1',
		title: both,
		slug: 'silk-saree',
		shortDescription: both,
		description: both,
		seo: { title: both, description: both },
		categoryIds: ['cat_silk'],
		basePriceINR: 4_000,
		media: { gallery: ['asset_1'], compound: [], altOverrides: {} },
		status: 'disabled',
		...over,
	});
const HSN_GAP = { field: 'hsn', locale: null };

function build(
	row: Product,
	options: { category?: { hsnCode: string | null } | null; variants?: Record<string, unknown>[] } = {},
) {
	const catalog = {
		getProduct: vi.fn(async () => row),
		record: vi.fn(async () => undefined),
		syncSaved: vi.fn(async () => undefined),
		inTransaction: vi.fn(async (write: () => Promise<void>) => write()),
		askForSets: vi.fn(async () => undefined),
		followAddresses: vi.fn(async () => undefined),
		productFaq: vi.fn(async () => []),
		mainCategoryOf: vi.fn(async (_product: Product) =>
			options.category === undefined ? { hsnCode: null } : options.category,
		),
	};
	const save = vi.fn(async (next: unknown) => next);
	const products = { save, change: changeThrough(save) };
	const service = new ProductBuilderService(
		catalog as never,
		products as never,
		{ listForProduct: async () => options.variants ?? [{ priceINR: 4_000 }] } as never,
		LanguageStore.fixed(['en', 'bn']),
		{
			findById: async () => ({
				derivatives: [{ role: 'thumb' }, { role: 'card' }, { role: 'gallery' }],
				text: { alt: both },
			}),
		} as never,
	);
	return { service, catalog, products };
}

describe('Go Live needs an HSN code (B8)', () => {
	it('is refused with no HSN on the product, its variants or its main category', async () => {
		const silk = product();
		const { service, catalog, products } = build(silk, { category: { hsnCode: null } });
		expect(await service.goLive('prd_silk', 'adm_1')).toEqual({ live: false, gaps: [HSN_GAP] });
		expect(catalog.mainCategoryOf).toHaveBeenCalledWith(silk);
		expect(products.save).not.toHaveBeenCalled();
	});

	it('goes live on its main category’s HSN when the product has none of its own', async () => {
		const { service, products } = build(product(), { category: { hsnCode: '5007' } });
		expect(await service.goLive('prd_silk', 'adm_1')).toEqual({ live: true, gaps: [] });
		expect(products.save.mock.calls[0]?.[0]).toMatchObject({ status: 'live' });
	});

	it('with no main category, needs the HSN on the product or on every variant', async () => {
		const none = build(product(), { category: null });
		expect(await none.service.gapsFor(product())).toEqual([HSN_GAP]);
		expect(
			await build(product({ hsnCode: '5007' }), { category: null }).service.gapsFor(product({ hsnCode: '5007' })),
		).toEqual([]);
		const coded = [{ priceINR: 4_000, taxProfile: { hsnCode: '5007' } }];
		expect(await build(product(), { category: null, variants: coded }).service.gapsFor(product())).toEqual([]);
		// One variant without it is enough to need one higher up.
		const mixed = [...coded, { priceINR: 4_200, taxProfile: { hsnCode: null } }];
		expect(await build(product(), { category: null, variants: mixed }).service.gapsFor(product())).toEqual([
			HSN_GAP,
		]);
	});

	it('never asks a bundle for one', async () => {
		const bundle = product({ type: 'bundle', sku: 'BND-1' });
		const { service } = build(bundle, { category: null });
		expect(await service.gapsFor(bundle)).not.toContainEqual(HSN_GAP);
	});
});

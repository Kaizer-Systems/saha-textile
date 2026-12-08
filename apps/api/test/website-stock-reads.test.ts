import { Product, ProductVariant } from '@saha-textile/contracts';
import { SEEDED_PRICE_METHODS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { BundleReader } from '../src/catalog/bundles/bundle-reader';
import { CatalogPublicService } from '../src/catalog/catalog-public.service';
import { freeToSellOf, stockFor } from '../src/catalog/catalog-read-model';

/**
 * Stock for the website (brief "Locations, refunds and money from abroad" §2, decision 4 Option A, approved
 * 2026-12-07): the shop sells only free stock at locations that ship online orders; an admin order or a counter sale
 * still counts every location's, as before.
 */

type Variant = z.output<typeof ProductVariant>;
type ProductRow = z.output<typeof Product>;

const product = (overrides: Record<string, unknown> = {}): ProductRow =>
	Product.parse({
		id: 'prd_1',
		type: 'simple',
		sku: 'SKU-1',
		title: { en: 'Red saree' },
		slug: 'red-saree',
		basePriceINR: 1000,
		status: 'live',
		lifecycle: { liveAt: '2026-10-01T00:00:00.000Z' },
		...overrides,
	});
// Three pieces, all at a store that doesn't ship online.
const atStore = ProductVariant.parse({
	id: 'var_1',
	productId: 'prd_1',
	sku: 'V1',
	status: 'live',
	optionSelections: [{ attributeCode: 'size', termCode: 's' }],
	optionSelectionHash: 'size:s',
	isBaseVariant: true,
	priceINR: 1000,
	stock: { quantity: 3, offWebsite: 3 },
}) as Variant;

const set = product({ id: 'prd_set', type: 'bundle', slug: 'wedding-set', sku: 'BND-0001', basePriceINR: 0 });
const withFree = product({
	id: 'prd_gift',
	slug: 'gift-saree',
	sku: 'SKU-GIFT',
	freeWith: {
		items: [{ productId: 'prd_1', variantId: null, quantity: 1 }],
		take: 'all',
		count: null,
		from: null,
		required: true,
	},
});
const bundle = {
	id: 'bnd_1',
	productId: 'prd_set',
	levels: [
		{
			code: 'piece-1',
			label: { en: 'Saree' },
			take: 1,
			source: { kind: 'items' },
			items: [{ productId: 'prd_1', variantId: null, quantity: 1, priceInSetINR: null }],
			priceMode: 'difference',
		},
	],
	extras: [{ productId: 'prd_1', variantId: 'var_1', quantity: 1, priceInSetINR: null }],
	pricing: {
		methodId: 'bpm_pieces_added_up',
		params: {},
		rules: [],
		combine: 'all',
		capAtSeparately: false,
		roundTo: 'one',
	},
	saleWindow: null,
	styledPhoto: null,
	dearerReason: null,
	stock: null,
	status: 'live',
};

function build() {
	const rows = [product(), set, withFree];
	const products = {
		findBySlug: vi.fn(async (slug: string) => rows.find((row) => row.slug === slug) ?? null),
		findById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
	};
	const variants = { listForProduct: vi.fn(async () => [atStore]) };
	const methods = {
		findById: vi.fn(
			async (id: string) =>
				SEEDED_PRICE_METHODS.map((seed) => ({
					...seed,
					id: `bpm_${seed.code}`,
					seeded: true,
					version: 1,
				})).find((method) => method.id === id) ?? null,
		),
	};
	return new CatalogPublicService(
		products as never,
		variants as never,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		{ findByProductId: vi.fn(async () => bundle) } as never,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		new BundleReader(products as never, variants as never, methods as never, null),
	);
}

describe('stock for the website, and for an admin sale', () => {
	it('counts free stock less what sits off the website; every location drops that', () => {
		expect(freeToSellOf(atStore)).toBe(0);
		expect(stockFor([atStore], 'website')[0]).toEqual(atStore);
		const everywhere = stockFor([atStore], 'everywhere')[0] as Variant;
		expect(everywhere.stock).not.toHaveProperty('offWebsite');
		expect(freeToSellOf(everywhere)).toBe(3);
	});

	it('shows a piece held only at a store sold out on the shop, but sellable at the counter', async () => {
		const shop = await build().cartRead('prd_1');
		expect(shop?.page?.selected).toMatchObject({ quantity: 0, buyable: false });
		const counter = await build().cartRead('prd_1', 'everywhere');
		expect(counter?.page?.selected).toMatchObject({ quantity: 3, buyable: true });
	});

	it('works a set’s pieces and a free item out the same way', async () => {
		const shopSet = await build().page('wedding-set');
		expect(shopSet.bundle?.levels[0]?.items[0]?.inStock).toBe(false);
		const counterSet = await build().cartRead('prd_set', 'everywhere');
		expect(counterSet?.page?.bundle?.levels[0]?.items[0]?.inStock).toBe(true);
		expect(counterSet?.page?.bundle?.extras[0]?.inStock).toBe(true);
		expect((await build().page('gift-saree')).freeWith?.items[0]?.inStock).toBe(false);
		expect((await build().cartRead('prd_gift', 'everywhere'))?.page?.freeWith?.items[0]?.inStock).toBe(true);
	});
});

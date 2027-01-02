import { NotFoundException } from '@nestjs/common';
import { CatalogPlacementQuery, Product, ProductVariant, SeoRoute } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { withCatalogLocale } from '../src/catalog/catalog-locale';
import { CatalogPublicService } from '../src/catalog/catalog-public.service';
import { catalogEtag, CatalogEtagInterceptor } from '../src/catalog/catalog-etag.interceptor';
import { pricedRow, productReadModel, skuView } from '../src/catalog/catalog-read-model';
import { lastValueFrom, of } from 'rxjs';
import { LanguageStore } from '../src/languages/language-store';
import { BundleReader } from '../src/catalog/bundles/bundle-reader';
import { SEEDED_PRICE_METHODS } from '@saha-textile/core-domain';

import { mostAtOnce } from './most-at-once';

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

const variant = (overrides: Record<string, unknown> = {}): Variant =>
	ProductVariant.parse({
		id: 'var_1',
		productId: 'prd_1',
		sku: 'V1',
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: 's' }],
		optionSelectionHash: 'size:s',
		isBaseVariant: true,
		priceINR: 1000,
		stock: { quantity: 2 },
		...overrides,
	});

const asset = (id: string, role: string) => ({
	id,
	visibility: 'public',
	width: 300,
	height: 400,
	dominantColor: null,
	thumbHash: null,
	text: { alt: {}, title: {}, caption: {} },
	derivatives: [
		{ role, storageKey: `k/${id}`, width: 300, height: 400, byteSize: 1, format: 'image/webp', roleVersion: 1 },
	],
});

const query = (overrides: Record<string, unknown> = {}) => CatalogPlacementQuery.parse({ ...overrides });

interface Options {
	rows?: ProductRow[];
	variants?: Variant[];
	withAll?: boolean;
	languages?: string[];
	assets?: unknown[];
	placement?: unknown;
	category?: unknown;
	bundle?: unknown;
	template?: unknown;
	route?: unknown;
	relations?: unknown[];
	retired?: string[];
	live?: string[];
	canonical?: unknown;
	faqs?: unknown;
}

const build = (options: Options = {}) => {
	const rows = options.rows ?? [product()];
	const variantRows = options.variants ?? [variant()];
	const products = {
		findBySlug: vi.fn(async (slug: string) => rows.find((row) => row.slug === slug) ?? null),
		findById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
		list: vi.fn(async ({ page = 1 }: { page?: number }) => ({
			items: page === 1 ? rows : [],
			total: rows.length,
			page,
			pageSize: 500,
		})),
		listPublicSlugs: vi.fn(async () => rows.map((row) => row.slug)),
		findPublicSlugBySku: vi.fn(async (sku: string) => rows.find((row) => row.sku === sku)?.slug ?? null),
	};
	const variants = {
		listForProduct: vi.fn(async () => variantRows),
		listForProducts: vi.fn(async () => variantRows),
	};
	const placements = {
		findByPath: vi.fn(async () => options.placement ?? null),
		findCanonical: vi.fn(async (_id: string): Promise<unknown> => options.canonical ?? null),
		listLivePaths: vi.fn(async () => options.live ?? []),
		listRetiredPaths: vi.fn(async () => options.retired ?? []),
	};
	const media = { findManyByIds: vi.fn(async () => options.assets ?? []) };
	const storage = { getUrl: (key: string) => `https://cdn.test/${key}` };
	const relations = { listForProduct: vi.fn(async () => options.relations ?? []) };
	const templates = { findByCode: vi.fn(async () => options.template ?? null) };
	const bundles = { findByProductId: vi.fn(async () => options.bundle ?? null) };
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
	const categories = {
		findBySlug: vi.fn(async () => options.category ?? null),
		findById: vi.fn(async () => options.category ?? null),
	};
	const seo = {
		find: vi.fn(async () => options.route ?? null),
	};
	const service =
		options.withAll === false
			? new CatalogPublicService(products as never, variants as never)
			: new CatalogPublicService(
					products as never,
					variants as never,
					placements as never,
					media as never,
					storage as never,
					relations as never,
					templates as never,
					bundles as never,
					categories as never,
					seo as never,
					undefined,
					options.languages ? LanguageStore.fixed(options.languages) : undefined,
					options.faqs as never,
					undefined,
					new BundleReader(products as never, variants as never, methods as never, null),
				);
	return { service, products, variants, placements, media, seo };
};

describe('product page FAQ', () => {
	const entry = (id: string, productIds: string[], en: string) => ({
		id,
		productIds,
		question: { en: `${en}?`, bn: `${en} বাংলা?` },
		answer: { en: 'Yes', bn: 'হ্যাঁ' },
	});

	it('shows the product’s own questions first, then its categories’ and parents’, never shop-wide', async () => {
		const faqs = {
			resolveForSurface: vi.fn(async () => [
				entry('f_cat', [], 'Category'),
				entry('f_own', ['prd_1'], 'Own'),
				{ ...entry('f_blank', [], 'Blank'), answer: { en: ' ' } },
			]),
		};
		const page = await build({
			rows: [product({ faqEnabled: true, categoryIds: ['cat_silk'] })],
			canonical: { pathCategoryIds: ['cat_saree', 'cat_silk'] },
			faqs,
		}).service.page('red-saree');
		expect(page.faq).toEqual([
			{ question: 'Own?', answer: 'Yes' },
			{ question: 'Category?', answer: 'Yes' },
		]);
		expect(faqs.resolveForSurface).toHaveBeenCalledWith({
			productId: 'prd_1',
			categoryIds: ['cat_silk', 'cat_saree'],
			includeGlobal: false,
		});
	});

	it('is empty while switched off, and without placements reads the product’s own categories', async () => {
		const faqs = { resolveForSurface: vi.fn(async () => [entry('f_own', ['prd_1'], 'Own')]) };
		expect((await build({ faqs }).service.page('red-saree')).faq).toEqual([]);
		expect(faqs.resolveForSurface).not.toHaveBeenCalled();
		const bare = new CatalogPublicService(
			{ findBySlug: async () => product({ faqEnabled: true, categoryIds: ['c1'] }) } as never,
			{ listForProduct: async () => [variant()] } as never,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
			faqs as never,
		);
		expect((await bare.page('red-saree')).faq).toHaveLength(1);
		expect(faqs.resolveForSurface).toHaveBeenLastCalledWith(expect.objectContaining({ categoryIds: ['c1'] }));
	});
});

describe('product page', () => {
	it('refuses an unknown product, and finds one by id', async () => {
		await expect(build().service.page('none')).rejects.toBeInstanceOf(NotFoundException);
		expect((await build().service.page('prd_1')).slug).toBe('red-saree');
	});

	it('works with nothing but the product and its variants', async () => {
		const page = await build({ withAll: false, rows: [product({ media: { gallery: ['m1'] } })] }).service.page(
			'red-saree',
		);
		expect(page).toMatchObject({
			description: '',
			estimatedDeliveryText: null,
			gallery: [],
			measurements: null,
			bundle: null,
			breadcrumb: [],
			variants: [],
		});
	});

	it('builds groups from old attributes, with colours and swatches', async () => {
		const row = product({
			attributes: [
				{
					code: 'colour',
					label: { en: 'Colour' },
					usedForVariations: true,
					terms: [
						{ code: 'red', label: { en: 'Red' }, hex: '#ff0000', swatch: 'sw1' },
						{ code: 'blue', label: { en: 'Blue' } },
					],
				},
				{
					code: 'fabric',
					label: { en: 'Fabric' },
					usedForVariations: false,
					terms: [{ code: 'silk', label: { en: 'Silk' } }],
				},
			],
		});
		const page = await build({
			rows: [row],
			variants: [
				variant({
					optionSelections: [
						{ attributeCode: 'colour', termCode: 'red' },
						{ attributeCode: 'row', termCode: 'x' },
					],
					optionSelectionHash: 'colour:red',
				}),
			],
			assets: [asset('sw1', 'swatch_image')],
		}).service.page('red-saree');
		expect(page.optionGroups[0]).toMatchObject({
			role: 'variation_axis',
			displayStyle: 'color_swatch',
			required: true,
		});
		expect(page.optionGroups[0]?.terms[0]).toMatchObject({ hex: '#ff0000' });
		expect(page.optionGroups[0]?.terms[0]?.image?.assetId).toBe('sw1');
		expect(page.optionGroups[0]?.terms[1]).toMatchObject({ hex: null, image: null, priceDeltaINR: null });
		expect(page.optionGroups[1]).toMatchObject({ role: 'filter_only', displayStyle: 'rectangle' });
		expect(page.variants[0]?.selections).toEqual({ colour: 'red' });
	});

	it('sends every colour of a value of several, and nothing more for one of a single colour', async () => {
		const row = product({
			optionGroups: [
				{
					attributeCode: 'colour',
					label: { en: 'Colour' },
					semanticRole: 'variation_axis',
					displayStyle: 'color_swatch',
					terms: [
						{ code: 'black-green', label: { en: 'Black and green' }, hex: '#000000', moreHex: ['#2e7d32'] },
						{ code: 'black', label: { en: 'Black' }, hex: '#000000' },
					],
				},
			],
		});
		const [both, one] = (await build({ rows: [row] }).service.page('red-saree')).optionGroups[0]!.terms;
		expect(both).toMatchObject({ hex: '#000000', moreHex: ['#2e7d32'] });
		expect(one).toMatchObject({ hex: '#000000' });
		expect(one).not.toHaveProperty('moreHex');
	});

	it('draws a swatch from the version the product stored, not the one the website would pick', async () => {
		const swatch = {
			...asset('sw2', 'swatch_image'),
			versions: [
				{ id: 'ver_a', state: 'ready' },
				{ id: 'ver_b', state: 'ready' },
			],
			derivatives: ['ver_a', 'ver_b'].map((versionId) => ({
				role: 'swatch_image',
				storageKey: `k/sw2-${versionId}`,
				width: 96,
				height: 96,
				byteSize: 1,
				format: 'image/webp',
				roleVersion: 1,
				versionId,
			})),
		};
		const terms = (versionId?: string) => [
			{
				code: 'red',
				label: { en: 'Red' },
				swatchAssetId: 'sw2',
				...(versionId ? { swatchVersionId: versionId } : {}),
			},
		];
		const shown = async (versionId?: string) => {
			const row = product({
				optionGroups: [
					{
						attributeCode: 'colour',
						label: { en: 'Colour' },
						semanticRole: 'variation_axis',
						displayStyle: 'image_swatch',
						terms: terms(versionId),
					},
				],
			});
			const page = await build({ rows: [row], assets: [swatch] }).service.page('red-saree');
			return page.optionGroups[0]?.terms[0]?.image?.roles['swatch_image']?.[0]?.url;
		};
		expect(await shown('ver_b')).toBe('https://cdn.test/k/sw2-ver_b');
		// Without a stored version, the first ready one, as before.
		expect(await shown()).toBe('https://cdn.test/k/sw2-ver_a');
	});

	it('shows the photo’s own swatch while its cut is being made, then the cut (brief P11)', async () => {
		const photoRow = asset('ph1', 'swatch_image');
		const cut = (state: string) => ({
			...asset('cut1', 'swatch_image'),
			cutFrom: { assetId: 'ph1', region: { x: 0, y: 0, width: 0.5, height: 0.375 } },
			processing: { state, attempts: 0, error: null, processedAt: null },
		});
		const shown = async (state: string) => {
			const row = product({
				optionGroups: [
					{
						attributeCode: 'print',
						label: { en: 'Print' },
						semanticRole: 'variation_axis',
						displayStyle: 'image_swatch',
						terms: [{ code: 'floral', label: { en: 'Floral' }, swatchAssetId: 'cut1' }],
					},
				],
			});
			const page = await build({ rows: [row], assets: [photoRow, cut(state)] }).service.page('red-saree');
			return page.optionGroups[0]?.terms[0]?.image?.roles['swatch_image']?.[0]?.url;
		};
		expect(await shown('processing')).toBe('https://cdn.test/k/ph1');
		expect(await shown('queued')).toBe('https://cdn.test/k/ph1');
		expect(await shown('ready')).toBe('https://cdn.test/k/cut1');
	});

	it('finds a variant photo in the gallery, and copes when it is not there', async () => {
		const row = product({
			media: { gallery: ['m1', 'gone'] },
			description: { en: 'Soft' },
			estimatedDeliveryText: { en: 'Soon' },
			optionGroups: [
				{
					attributeCode: 'size',
					label: { en: 'Size' },
					semanticRole: 'variation_axis',
					displayStyle: 'circle',
					requiredSelection: true,
					terms: [{ code: 's', label: { en: 'S' } }],
				},
			],
		});
		const page = await build({
			rows: [row],
			variants: [
				variant({ media: { primaryAssetId: 'm1' } }),
				variant({
					id: 'var_2',
					sku: 'V2',
					isBaseVariant: false,
					optionSelectionHash: 'b',
					media: { primaryAssetId: 'other' },
				}),
				variant({ id: 'var_3', sku: 'V3', isBaseVariant: false, optionSelectionHash: 'c' }),
			],
			assets: [asset('m1', 'gallery')],
		}).service.page('red-saree');
		expect(page).toMatchObject({ description: 'Soft', estimatedDeliveryText: 'Soon' });
		expect(page.gallery).toHaveLength(1);
		expect(page.variants.map((row2) => row2.galleryIndex)).toEqual([0, null, null]);
	});

	it('answers no selection when a product has no variants', async () => {
		expect((await build({ variants: [] }).service.page('red-saree')).selected).toBeNull();
	});

	it('skips an image that resolves to no matching role', async () => {
		const row = product({ media: { gallery: ['m1'] } });
		const page = await build({ rows: [row], assets: [asset('m1', 'card')] }).service.page('red-saree');
		expect(page.gallery).toEqual([]);
		const hidden = await build({
			rows: [row],
			assets: [{ ...asset('m1', 'gallery'), visibility: 'private' }],
		}).service.page('red-saree');
		expect(hidden.gallery).toEqual([]);
	});
});

describe('shop menu', () => {
	const category = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		name: { en: id, bn: `${id} bn` },
		slug: id,
		description: { en: 'About' },
		...over,
	});
	const placement = (categoryId: string, over: Record<string, unknown> = {}) => ({
		categoryId,
		parentCategoryId: null,
		depth: 0,
		displayOrder: 0,
		pathSlugs: [categoryId],
		...over,
	});
	const service = (
		categories: unknown[],
		placements: unknown[],
		locales = ['en', 'bn'],
		assets: unknown[] = [],
		summaries: unknown[] = [],
	) =>
		new CatalogPublicService(
			{ categorySummaries: async () => summaries } as never,
			{} as never,
			{ listCanonicalLive: async () => placements } as never,
			{ findManyByIds: async () => assets } as never,
			{ getUrl: (key: string) => `https://cdn.test/${key}` } as never,
			null,
			null,
			null,
			{ tree: async () => categories } as never,
			null,
			null,
			LanguageStore.fixed(locales),
		);

	it('is empty without its repositories', async () => {
		expect(await build({ withAll: false }).service.menu()).toEqual([]);
		const noPlacements = new CatalogPublicService(
			{} as never,
			{} as never,
			null,
			null,
			null,
			null,
			null,
			null,
			{} as never,
		);
		expect(await noPlacements.menu()).toEqual([]);
	});

	it('lists parents first, in order, with their level and path', async () => {
		const rows = await service(
			[category('b'), category('a'), category('c')],
			[
				placement('c', { parentCategoryId: 'a', depth: 1, pathSlugs: ['a', 'c'] }),
				placement('b', { displayOrder: 2 }),
				placement('a', { displayOrder: 1 }),
			],
		).menu();
		expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'c']);
		expect(rows[2]).toMatchObject({ parentId: 'a', level: 2, path: 'a/c', imageUrl: null, iconUrl: null });
		expect(rows[0]).toMatchObject({ name: 'a', description: 'About' });
	});

	it('leaves out a category missing a language, and everything under it', async () => {
		const rows = await service(
			[category('a', { name: { en: 'A', bn: ' ' } }), category('b'), category('c', { name: { en: 'C' } })],
			[placement('a'), placement('b', { parentCategoryId: 'a', depth: 1 }), placement('c')],
		).menu();
		expect(rows).toEqual([]);
	});

	it('counts products up the tree and borrows a child photo when a category has no image', async () => {
		const image = {
			id: 'med',
			visibility: 'public',
			width: 400,
			height: 500,
			text: {},
			derivatives: [{ role: 'card', width: 400, height: 500, format: 'image/webp', storageKey: 'k' }],
		};
		const rows = await service(
			[category('a'), category('b')],
			[placement('a'), placement('b', { parentCategoryId: 'a', depth: 1 })],
			['en', 'bn'],
			[image],
			[{ categoryId: 'b', productCount: 3, coverAssetId: 'med' }],
		).menu();
		expect(rows.map((row) => [row.id, row.productCount, row.coverUrl])).toEqual([
			['a', 3, 'https://cdn.test/k'],
			['b', 3, 'https://cdn.test/k'],
		]);
	});

	it('has no photo for a category whose products have none', async () => {
		const rows = await service(
			[category('a')],
			[placement('a')],
			['en', 'bn'],
			[],
			[{ categoryId: 'a', productCount: 2, coverAssetId: null }],
		).menu();
		expect(rows[0]).toMatchObject({ productCount: 2, coverUrl: null });
	});

	it('skips a placement with no category', async () => {
		expect(await service([], [placement('gone')]).menu()).toEqual([]);
	});

	it('needs only the shop default language without settings', async () => {
		const plain = new CatalogPublicService(
			{ categorySummaries: async () => [] } as never,
			{} as never,
			{ listCanonicalLive: async () => [placement('a')] } as never,
			null,
			null,
			null,
			null,
			null,
			{ tree: async () => [category('a', { name: { en: 'A' } })] } as never,
		);
		expect((await plain.menu()).map((row) => row.name)).toEqual(['A']);
	});

	it('resolves images, whichever size the library holds', async () => {
		const media = { bannerImage: 'm1', iconImage: 'm2' };
		const rows = await service(
			[category('a', { media })],
			[placement('a')],
			['en', 'bn'],
			[asset('m1', 'card'), asset('m2', 'category_icon')],
		).menu();
		expect(rows[0]).toMatchObject({ imageUrl: 'https://cdn.test/k/m1', iconUrl: 'https://cdn.test/k/m2' });
	});

	it('ignores an image with no usable size', async () => {
		const images = await service([], [], ['en'], [asset('m1', 'banner')]).categoryImages(['m1']);
		expect(images.size).toBe(0);
	});
});

describe('cart read', () => {
	it('gives the page of a live product', async () => {
		const read = await build().service.cartRead('prd_1');
		expect(read).toMatchObject({ slug: 'red-saree', title: 'Red saree', page: { id: 'prd_1' } });
	});

	it('names a retired product without a page, and knows when one is gone', async () => {
		const { service, products } = build();
		products.findById.mockImplementationOnce(async () => null);
		expect(await service.cartRead('prd_1')).toEqual({ slug: 'red-saree', title: 'Red saree', page: null });
		products.findById.mockImplementation(async () => null);
		expect(await service.cartRead('prd_1')).toBeNull();
		expect(products.findById).toHaveBeenCalledWith('prd_1', 'admin');
	});

	/** The repositories as they are: the public audience is given live rows only. */
	const offSale = (status: 'disabled' | 'draft' | 'discontinued', over: Record<string, unknown> = {}) => {
		const made = build();
		const seen = (row: ProductRow) => async (_key: string, audience?: string) =>
			audience === 'admin' ? row : null;
		const row = product({ status, ...over });
		made.products.findById.mockImplementation(seen(row) as never);
		made.products.findBySlug.mockImplementation(seen(row) as never);
		made.variants.listForProduct.mockImplementation((async (_id: string, audience?: string) =>
			audience === 'admin' ? [variant({ status: 'disabled' })] : []) as never);
		return made.service;
	};

	it('reads an item a paper leaf sold whatever its state now, and nothing of one that never was', async () => {
		for (const status of ['disabled', 'draft', 'discontinued'] as const) {
			const read = await offSale(status).soldRead('prd_1');
			expect(read).toMatchObject({ slug: 'red-saree', title: 'Red saree', page: { id: 'prd_1' } });
			expect(read?.page?.selected?.sku).toBe(variant().sku);
		}
		// One kept off the shop, or made to order, is no different.
		expect(
			(await offSale('draft', { showOnShop: false, madeToOrder: true }).soldRead('prd_1'))?.page?.madeToOrder,
		).toBe(true);
		const { service, products } = build();
		products.findById.mockImplementation(async () => null);
		expect(await service.soldRead('prd_1')).toBeNull();
	});

	it('reads a set a paper leaf sold only while it is on sale: off sale it is no item, and holds no stock', async () => {
		for (const status of ['disabled', 'draft', 'discontinued'] as const)
			expect((await offSale(status, { type: 'bundle' }).soldRead('prd_1'))?.page).toBeNull();
		const live = build({ rows: [product({ type: 'bundle' })] }).service;
		expect(await live.soldRead('prd_1')).toEqual(await live.cartRead('prd_1', 'everywhere'));
		expect((await live.soldRead('prd_1'))?.page?.slug).toBe('red-saree');
	});

	it('never gives the shop such an item: its page, its gallery and the cart’s read know nothing of it', async () => {
		for (const status of ['disabled', 'draft', 'discontinued'] as const) {
			const service = offSale(status);
			for (const asked of ['red-saree', 'prd_1']) {
				await expect(service.page(asked)).rejects.toMatchObject({ status: 404 });
				await expect(service.page(asked, null, 'everywhere')).rejects.toMatchObject({ status: 404 });
				await expect(service.gallery(asked)).rejects.toMatchObject({ status: 404 });
			}
			expect((await service.cartRead('prd_1', 'everywhere'))?.page).toBeNull();
		}
	});
});

describe('measurements', () => {
	const field = { code: 'chest', label: 'Chest', unit: 'in', min: 1, max: 2, step: 1 };

	it('uses the template, with the product price first', async () => {
		const template = { code: 'blouse', priceINR: 500, fields: [field], sizeGuide: [] };
		const own = product({ addonTemplateCode: 'blouse', addonPriceINR: 300 });
		expect((await build({ rows: [own], template }).service.page('red-saree')).measurements).toMatchObject({
			templateCode: 'blouse',
			priceINR: 300,
		});
		const fallback = product({ addonTemplateCode: 'blouse' });
		expect((await build({ rows: [fallback], template }).service.page('red-saree')).measurements?.priceINR).toBe(
			500,
		);
	});

	it('falls back to the product number fields when a template is empty or missing', async () => {
		const row = product({
			addonTemplateCode: 'blouse',
			addons: [
				{ code: 'waist', label: { en: 'Waist' }, type: 'number', unit: 'cm', required: false },
				{ code: 'hip', label: { en: 'Hip' }, type: 'number', required: false },
				{ code: 'note', label: { en: 'Note' }, type: 'text', required: false },
			],
		});
		const page = await build({
			rows: [row],
			template: { code: 'x', priceINR: 1, fields: [], sizeGuide: [] },
		}).service.page('red-saree');
		expect(page.measurements).toMatchObject({ templateCode: null, priceINR: 0 });
		expect(page.measurements?.fields.map((entry) => entry.unit)).toEqual(['cm', 'in']);
		const priced = product({ addonPriceINR: 50, addons: row.addons });
		expect((await build({ rows: [priced] }).service.page('red-saree')).measurements?.priceINR).toBe(50);
	});
});

describe('page text and compound photos', () => {
	it('falls back to the name and description when the shorter fields are empty', async () => {
		const page = await build({ rows: [product({ description: { en: 'Long' } })] }).service.page('red-saree');
		expect(page).toMatchObject({
			description: 'Long',
			shortDescription: 'Long',
			metaTitle: 'Red saree',
			metaDescription: 'Long',
		});
	});

	it('uses each field in the language asked for', async () => {
		const row = product({
			shortDescription: { en: 'Short', bn: 'Court' },
			seo: { title: { bn: 'Titre' }, description: { bn: 'সারাংশ' } },
		});
		const page = await withCatalogLocale('bn', () => build({ rows: [row] }).service.page('red-saree'));
		expect(page).toMatchObject({ shortDescription: 'Court', metaTitle: 'Titre', metaDescription: 'সারাংশ' });
	});

	it('gives each variant its own photos in compound mode', async () => {
		const axis = {
			attributeCode: 'size',
			label: { en: 'Size' },
			semanticRole: 'variation_axis',
			displayStyle: 'rectangle',
			terms: [
				{ code: 's', label: { en: 'S' }, isBase: true },
				{ code: 'm', label: { en: 'M' } },
			],
		};
		const row = product({
			optionGroups: [axis],
			imageMode: 'compound',
			media: {
				gallery: [],
				compound: [
					{ selectionHash: 'size:s', gallery: ['m1', 'm2', 'gone'] },
					{ selectionHash: 'size:m', gallery: ['m2'] },
				],
			},
		});
		const rows = [
			variant(),
			variant({ id: 'var_2', sku: 'V2', optionSelectionHash: 'size:m', isBaseVariant: false }),
			variant({ id: 'var_3', sku: 'V3', optionSelectionHash: 'size:l', isBaseVariant: false }),
		];
		const page = await build({
			rows: [row],
			variants: rows,
			assets: [asset('m1', 'gallery'), asset('m2', 'gallery')],
		}).service.page('red-saree');
		expect(page.variants.map((entry) => entry.galleryIndexes)).toEqual([[0, 1], [1], []]);
		expect(page.variants.map((entry) => entry.galleryIndex)).toEqual([0, 1, null]);
	});

	it('shares the gallery in simple mode', async () => {
		const axis = {
			attributeCode: 'size',
			label: { en: 'Size' },
			semanticRole: 'variation_axis',
			displayStyle: 'rectangle',
			terms: [{ code: 's', label: { en: 'S' }, isBase: true }],
		};
		const page = await build({
			rows: [product({ optionGroups: [axis], media: { gallery: ['m1'] } })],
			assets: [asset('m1', 'gallery')],
		}).service.page('red-saree');
		expect(page.variants[0]?.galleryIndexes).toEqual([]);
	});
});

describe('add-on prices', () => {
	const term = (code: string, over: Record<string, unknown> = {}) => ({
		code,
		label: { en: code },
		isBase: code === 'none',
		...over,
	});
	const stitched = product({
		addonTemplateCode: 'blouse',
		optionGroups: [
			{
				attributeCode: 'stitch',
				label: { en: 'Stitch' },
				semanticRole: 'named_add_on',
				displayStyle: 'rectangle',
				defaultTermCode: 'none',
				terms: [
					term('none'),
					term('plain', { requiresMeasurements: true }),
					term('fancy', { requiresMeasurements: true, priceDeltaINR: 900 }),
				],
			},
		],
	});
	const template = {
		code: 'blouse',
		priceINR: 600,
		fields: [{ code: 'bust', label: { en: 'Bust', bn: 'বুক' }, unit: 'in', min: null, max: null, step: null }],
		sizeGuide: [],
	};

	it('charges the template amount unless the product overrides it', async () => {
		const page = await build({ rows: [stitched], template }).service.page('red-saree');
		const prices = page.optionGroups[0]?.terms.map((row) => row.priceDeltaINR);
		expect(prices).toEqual([null, 600, 900]);
	});

	it('offers no made-to-measure value once the template is gone: it has no limits and no price (B-18)', async () => {
		const page = await build({ rows: [stitched] }).service.page('red-saree');
		expect(page.optionGroups[0]?.terms.map((row) => row.code)).toEqual(['none']);
		expect(page.optionGroups[0]?.defaultTermCode).toBe('none');
		expect(page.measurements).toBeNull();
	});

	it('names each measurement in the language asked for', async () => {
		const page = await withCatalogLocale('bn', () =>
			build({ rows: [stitched], template }).service.page('red-saree'),
		);
		expect(page.measurements?.fields[0]?.label).toBe('বুক');
	});
});

describe('bundles', () => {
	const set = product({ id: 'prd_set', type: 'bundle', slug: 'wedding-set', sku: 'BND-0001', basePriceINR: 0 });
	const item = (productId: string, extra: Record<string, unknown> = {}) => ({
		productId,
		variantId: null,
		quantity: 1,
		priceInSetINR: null,
		...extra,
	});
	const level = (code: string, take: number, items: unknown[]) => ({
		code,
		label: { en: code },
		take,
		source: { kind: 'items' },
		items,
		priceMode: 'difference',
	});
	const bundle = (overrides: Record<string, unknown> = {}) => ({
		id: 'bnd_1',
		productId: 'prd_set',
		levels: [level('piece-1', 1, [item('prd_1', { quantity: 2 })])],
		extras: [],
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
		...overrides,
	});
	const rows = [
		set,
		product(),
		product({ id: 'prd_2', slug: 'maroon', sku: 'SKU-2', basePriceINR: 1800 }),
		product({ id: 'prd_3', slug: 'petticoat', sku: 'SKU-3', basePriceINR: 600 }),
	];

	it('adds up the pieces, each with its photo, price in the set and stock', async () => {
		const page = await build({ rows, bundle: bundle() }).service.page('wedding-set');
		expect(page.bundle).toMatchObject({ heading: 'components', priceINR: 2000, fromPrice: false, buyable: true });
		expect(page.bundle?.levels[0]?.items[0]).toMatchObject({
			key: 'prd_1',
			sku: 'V1',
			sellingINR: 1000,
			inStock: true,
			quantity: 2,
		});
		expect(page.bundle?.levels[0]?.items[0]).toHaveProperty('image');
		expect(page.bundle?.stock).toMatchObject({ setsPossible: 1, state: 'low_stock' });
	});

	it('uses one fixed price, and adds the difference for a dearer pick (owner, 21 Nov 2026)', async () => {
		const fixed = bundle({
			levels: [level('saree', 1, [item('prd_1'), item('prd_2'), item('prd_3')])],
			extras: [item('prd_3', { priceInSetINR: 0 })].map((row) => ({ ...row, productId: 'prd_2' })),
			pricing: {
				methodId: 'bpm_fixed_price',
				params: { setPrice: 7300 },
				rules: [],
				combine: 'all',
				capAtSeparately: false,
				roundTo: 'one',
			},
		});
		const page = await build({ rows, variants: [], bundle: fixed }).service.page('wedding-set');
		expect(page.bundle).toMatchObject({
			heading: 'choose',
			priceINR: 7300,
			fromPrice: true,
			lowINR: 7300,
			highINR: 8100,
		});
		expect(page.bundle?.levels[0]).toMatchObject({ choice: true, take: 1 });
		expect(page.bundle?.extras[0]).toMatchObject({ key: 'prd_2', priceInSetINR: 0 });
		expect(page.bundle?.pricing).toMatchObject({
			base: { kind: 'fixed', input: 'setPrice' },
			params: { setPrice: 7300 },
		});
	});

	it('leaves out items that are gone, and a set with nothing left', async () => {
		const page = await build({
			rows,
			bundle: bundle({ levels: [level('a', 1, [item('gone')]), level('b', 1, [item('prd_1')])] }),
		}).service.page('wedding-set');
		expect(page.bundle?.levels.map((row) => [row.code, row.items.length])).toEqual([
			['a', 0],
			['b', 1],
		]);
		expect(page.bundle?.buyable).toBe(false);
		const empty = await build({ rows, bundle: bundle({ levels: [level('a', 1, [item('gone')])] }) }).service.page(
			'wedding-set',
		);
		expect(empty.bundle).toBeNull();
	});

	it('falls back to the product price when an item has no live rows, then it is out of stock', async () => {
		const page = await build({ rows, bundle: bundle(), variants: [] }).service.page('wedding-set');
		expect(page.bundle?.levels[0]?.items[0]).toMatchObject({ sku: 'SKU-1', sellingINR: 1000, inStock: false });
		expect(page.bundle?.stock).toMatchObject({ setsPossible: 0, state: 'out_of_stock', soldOutPieces: ['prd_1'] });
	});

	it('marks a made-to-order item in stock', async () => {
		const page = await build({
			bundle: bundle(),
			rows: [set, product({ madeToOrder: true })],
			variants: [variant({ stock: { quantity: 0 } })],
		}).service.page('wedding-set');
		expect(page.bundle?.levels[0]?.items[0]?.inStock).toBe(true);
	});

	it("shows a product's free items, and hides a product kept off the shop", async () => {
		const withFree = product({
			freeWith: {
				items: [{ productId: 'prd_3', variantId: null, quantity: 1 }],
				take: 'all',
				count: null,
				from: null,
				required: true,
			},
		});
		const page = await build({ rows: [withFree, rows[3] as ProductRow] }).service.page('red-saree');
		expect(page.freeWith).toMatchObject({
			given: true,
			min: 1,
			max: 1,
			items: [{ productId: 'prd_3', title: 'Red saree' }],
		});
		const hidden = product({ showOnShop: false });
		await expect(build({ rows: [hidden] }).service.page('red-saree')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('breadcrumbs', () => {
	const placement = (overrides: Record<string, unknown> = {}) => ({
		pathSlugs: ['sarees', 'silk'],
		pathCategoryIds: ['cat_1', 'cat_2'],
		pathLabel: 'Sarees',
		status: 'live',
		...overrides,
	});
	const row = product({ categoryIds: ['cat_1'] });

	it('names each step in the language asked for', async () => {
		const category = { name: { en: 'Sarees', bn: 'শাড়ি' } };
		const { service } = build({ rows: [row], canonical: placement(), category });
		const page = await withCatalogLocale('bn', () => service.page('red-saree'));
		expect(page.breadcrumb.map((step) => step.name)).toEqual(['শাড়ি', 'শাড়ি']);
	});

	it('walks the canonical placement, naming a missing label by its slug', async () => {
		const page = await build({ rows: [row], canonical: placement() }).service.page('red-saree');
		expect(page.breadcrumb).toEqual([
			{ name: 'Sarees', path: '/collections/sarees' },
			{ name: 'silk', path: '/collections/sarees/silk' },
		]);
	});

	it('walks to the deepest live category the product sits in', async () => {
		const deep = product({ categoryIds: ['cat_top', 'cat_deep', 'cat_draft', 'cat_none'] });
		const { service, placements } = build({ rows: [deep] });
		placements.findCanonical.mockImplementation(async (id: string) => {
			if (id === 'cat_top') return placement({ pathSlugs: ['sarees'], pathCategoryIds: ['cat_top'] });
			if (id === 'cat_deep')
				return placement({ pathSlugs: ['sarees', 'silk', 'banarasi'], pathCategoryIds: ['a', 'b', 'c'] });
			if (id === 'cat_draft') return placement({ pathSlugs: ['x', 'y', 'z', 'w'], status: 'draft' });
			return null;
		});
		const page = await service.page('red-saree');
		expect(page.breadcrumb.map((step) => step.path)).toEqual([
			'/collections/sarees',
			'/collections/sarees/silk',
			'/collections/sarees/silk/banarasi',
		]);
	});

	it('reads each of its categories once for the trail and the FAQ, one after the other', async () => {
		const faqs = { resolveForSurface: vi.fn(async () => []) };
		const many = product({ categoryIds: ['cat_1', 'cat_2', 'cat_3'], faqEnabled: true });
		const { service, placements } = build({ rows: [many], canonical: placement(), faqs });
		const read = placements.findCanonical;
		const most = mostAtOnce(placements, 'findCanonical');
		await service.page('red-saree');
		expect([most(), read.mock.calls]).toEqual([1, [['cat_1'], ['cat_2'], ['cat_3']]]);
	});

	it('shows none for a retired or missing placement', async () => {
		expect(
			(await build({ rows: [row], canonical: placement({ status: 'draft' }) }).service.page('red-saree'))
				.breadcrumb,
		).toEqual([]);
		expect((await build({ rows: [row] }).service.page('red-saree')).breadcrumb).toEqual([]);
	});
});

describe('home', () => {
	it('builds every rail', async () => {
		const home = await build().service.home();
		expect(home.newArrivals).toHaveLength(1);
		expect(home.bestsellers).toHaveLength(1);
		expect(home.featured).toHaveLength(1);
		expect(home.sale).toHaveLength(1);
	});
});

describe('placement listings', () => {
	const placement = { categoryId: 'cat_1', pathSlugs: ['sarees'], pathLabel: 'Sarees' };

	it('lists everything when no path is given, and needs placements for a path', async () => {
		const all = await build({ withAll: false }).service.placement(query());
		expect(all).toMatchObject({ path: '', title: 'All products', breadcrumb: [], total: 1, indexable: true });
		await expect(build({ withAll: false }).service.placement(query({ path: 'sarees' }))).rejects.toThrow(
			'Catalogue placements are unavailable',
		);
		await expect(build().service.placement(query({ path: 'none' }))).rejects.toThrow('Category not found');
	});

	it('names the page from its placement', async () => {
		const page = await build({ placement }).service.placement(query({ path: 'sarees' }));
		expect(page).toMatchObject({ path: 'sarees', title: 'Sarees' });
		expect(page.breadcrumb).toEqual([{ name: 'Sarees', path: '/collections/sarees' }]);
	});

	it('carries the category FAQ on the plain first page only', async () => {
		const faqs = {
			resolveForSurface: vi.fn(async () => [
				{ scope: 'category', question: { en: 'Silk?', bn: 'সিল্ক?' }, answer: { en: 'Yes' } },
				{ scope: 'product', question: { en: 'Own?' }, answer: { en: 'Yes' } },
				{ scope: 'mixed', question: { en: 'Blank?' }, answer: { en: ' ' } },
			]),
		};
		const withPath = { ...placement, pathCategoryIds: ['cat_root', 'cat_1'] };
		const page = await build({ placement: withPath, faqs }).service.placement(query({ path: 'sarees' }));
		expect(page.faq).toEqual([{ question: 'Silk?', answer: 'Yes' }]);
		expect(faqs.resolveForSurface).toHaveBeenCalledWith({
			categoryIds: ['cat_root', 'cat_1'],
			includeGlobal: false,
		});
		const sorted = await build({ placement: withPath, faqs }).service.placement(
			query({ path: 'sarees', sortBy: 'low-high' } as never),
		);
		expect(sorted.faq).toEqual([]);
		const empty = { ...placement, pathCategoryIds: [] };
		const noIds = await build({ placement: empty, faqs }).service.placement(query({ path: 'sarees' }));
		expect(noIds.faq).toEqual([]);
		expect((await build({ placement: withPath }).service.placement(query({ path: 'sarees' }))).faq).toEqual([]);
	});

	it('names a crumb by its slug when the label runs out', async () => {
		const page = await build({
			placement: { categoryId: 'cat_1', pathSlugs: ['sarees', 'silk'], pathLabel: 'Sarees' },
		}).service.placement(query({ path: 'sarees/silk' }));
		expect(page.breadcrumb[1]?.name).toBe('silk');
	});

	it('reads every page of products', async () => {
		const { service, products } = build();
		products.list.mockImplementation(async ({ page = 1 }: { page?: number }) => ({
			items: page < 3 ? [product({ id: `prd_${page}`, slug: `p-${page}` })] : [],
			total: 5,
			page,
			pageSize: 500,
		}));
		expect((await service.placement(query())).total).toBe(2);
	});

	it('filters by rating, category, price and attribute, and calls such a page unindexable', async () => {
		const rows = [
			product({
				ratingsSummary: { avg: 4.5, count: 2 },
				categoryIds: ['cat_1'],
				optionGroups: [
					{
						attributeCode: 'fabric',
						label: { en: 'Fabric' },
						semanticRole: 'filter_only',
						displayStyle: 'rectangle',
						requiredSelection: false,
						terms: [{ code: 'silk', label: { en: 'Silk' } }],
					},
					{
						attributeCode: 'blouse',
						label: { en: 'Blouse' },
						semanticRole: 'named_add_on',
						displayStyle: 'rectangle',
						requiredSelection: false,
						defaultTermCode: 'none',
						terms: [{ code: 'none', label: { en: 'None' }, isBase: true }],
					},
				],
			}),
		];
		const page = await build({ rows, category: { id: 'cat_1' } }).service.placement(
			query({ rating: '4,5', category: 'silk', price: '0-2000', attribute: 'fabric:silk' }),
		);
		expect(page).toMatchObject({ total: 1, indexable: false });
		expect(page.facets.map((facet) => facet.code)).toEqual(['fabric']);
		const repeated = await build({ rows }).service.placement(
			query({ attribute: ['fabric:silk', 'fabric:cotton'] }),
		);
		expect(repeated.total).toBe(1);
	});

	it('empties the list for a category slug that matches nothing', async () => {
		expect((await build().service.placement(query({ category: 'none' }))).total).toBe(0);
	});

	it('ignores the category filter when categories are not wired in', async () => {
		expect((await build({ withAll: false }).service.placement(query({ category: 'none' }))).total).toBe(1);
	});

	it('is not indexable past the first page', async () => {
		expect((await build().service.placement(query({ page: 2 }))).indexable).toBe(false);
	});

	it('prices rows by range, single and no price at all', async () => {
		const rows = [
			product({ id: 'prd_a', slug: 'a', title: { en: 'A' } }),
			product({ id: 'prd_b', slug: 'b', title: { en: 'B' } }),
			product({ id: 'prd_c', slug: 'c', title: { en: 'C' }, basePriceINR: 7 }),
		];
		const variants = [
			variant({ productId: 'prd_a', priceINR: 100 }),
			variant({ id: 'v2', sku: 'V2', productId: 'prd_a', priceINR: 300, optionSelectionHash: 'x' }),
			variant({
				id: 'v3',
				sku: 'V3',
				productId: 'prd_b',
				priceINR: 200,
				compareAtPriceINR: 400,
				salePriceINR: 200,
				optionSelectionHash: 'y',
			}),
			variant({ id: 'v4', sku: 'V4', productId: 'prd_c', status: 'draft', optionSelectionHash: 'z' }),
		];
		const low = await build({ rows, variants }).service.placement(query({ sortBy: 'low-high' }));
		expect(low.products.map((row) => row.id)).toEqual(['prd_c', 'prd_a', 'prd_b']);
		const discount = await build({ rows, variants }).service.placement(query({ sortBy: 'discount-high-low' }));
		expect(discount.products[0]?.id).toBe('prd_b');
	});

	it('gives a product with no variants its base price', async () => {
		const page = await build({ variants: [] }).service.placement(query());
		expect(page.products[0]?.price).toMatchObject({ kind: 'single', sellingINR: 1000 });
	});
});

describe('gallery and swatches', () => {
	it('keeps only frames that resolve', async () => {
		const row = product({ media: { gallery: ['m1', 'gone'] } });
		const gallery = await build({ rows: [row], assets: [asset('m1', 'gallery')] }).service.gallery('red-saree');
		expect(gallery.frames).toHaveLength(1);
	});

	it('lists swatches with and without a picture', async () => {
		const row = product({
			attributes: [
				{
					code: 'colour',
					label: { en: 'Colour' },
					terms: [
						{ code: 'red', label: { en: 'Red' }, hex: '#ff0000', swatch: 's1' },
						{ code: 'blue', label: { en: 'Blue' } },
					],
				},
			],
		});
		const swatches = await build({ rows: [row], assets: [asset('s1', 'swatch_image')] }).service.swatches(
			'red-saree',
		);
		expect(swatches[0]).toMatchObject({ attributeCode: 'colour', hex: '#ff0000' });
		expect(swatches[0]?.image?.assetId).toBe('s1');
		expect(swatches[1]).toMatchObject({ hex: null, image: null });
	});

	it('shows a default picture’s photo while its cut is being made (brief P11)', async () => {
		const row = product({
			attributes: [
				{
					code: 'print',
					label: { en: 'Print' },
					terms: [{ code: 'floral', label: { en: 'Floral' }, swatch: 'cut1' }],
				},
			],
		});
		const cut = (state: string) => ({
			...asset('cut1', 'swatch_image'),
			cutFrom: { assetId: 'ph1', region: { x: 0, y: 0, width: 0.5, height: 0.375 } },
			processing: { state, attempts: 0, error: null, processedAt: null },
		});
		const shown = async (state: string) =>
			(
				await build({ rows: [row], assets: [asset('ph1', 'swatch_image'), cut(state)] }).service.swatches(
					'red-saree',
				)
			)[0]?.image?.assetId;
		expect(await shown('processing')).toBe('ph1');
		expect(await shown('ready')).toBe('cut1');
	});
});

describe('cards', () => {
	it('skips unknown slugs and ids, and takes at most twelve slugs', async () => {
		const { service, products } = build();
		expect(await service.cardsForSlugs(['red-saree', 'gone'])).toHaveLength(1);
		products.findBySlug.mockClear();
		await service.cardsForSlugs(Array.from({ length: 20 }, (_, index) => `s-${index}`));
		expect(products.findBySlug).toHaveBeenCalledTimes(12);
		expect(await service.cardsForIds(['prd_1', 'gone'])).toHaveLength(1);
	});

	it('shows a primary photo and the badges', async () => {
		const row = product({ media: { gallery: ['m1'] }, featured: true });
		const cards = await build({ rows: [row], assets: [asset('m1', 'card')] }).service.cardsForIds(['prd_1']);
		expect(cards[0]?.image?.assetId).toBe('m1');
		expect(cards[0]?.badges).toContain('featured');
	});

	it('names the pieces left only while the low-stock fact shows', async () => {
		const low = product({ lowStockThreshold: 3 });
		const stock = { tracked: true, quantity: 2, lowStockThreshold: null, allowBackorder: false };
		const cards = await build({ rows: [low], variants: [variant({ stock })] }).service.cardsForIds(['prd_1']);
		expect(cards[0]).toMatchObject({ lowStockLeft: 2, badges: ['low_stock'] });
	});

	it('falls back to the product SKU and shows made to order in stock', async () => {
		const cards = await build({ rows: [product({ madeToOrder: true })], variants: [] }).service.cardsForIds([
			'prd_1',
		]);
		expect(cards[0]).toMatchObject({ sku: 'SKU-1', inStock: true, image: null });
	});

	it('needs no media lookup when there is nothing to look up', async () => {
		const { service, media } = build();
		await service.cardsForIds(['prd_1']);
		expect(media.findManyByIds).not.toHaveBeenCalled();
	});
});

describe('relations', () => {
	const relation = (relationType: string, targetId: string) => ({
		relationType,
		targetType: 'product',
		targetId,
		status: 'live',
		rank: 0,
		startsAt: null,
		endsAt: null,
	});

	it('answers empty lists when relations are not wired in', async () => {
		expect(await build({ withAll: false }).service.relationCards('red-saree')).toEqual({
			related: [],
			upsell: [],
			crossSell: [],
			boughtTogether: [],
		});
	});

	it('groups by type and drops a target that vanished', async () => {
		const rows = [product(), product({ id: 'prd_2', slug: 'b' }), product({ id: 'prd_3', slug: 'c' })];
		const built = build({
			rows,
			relations: [
				relation('related', 'prd_2'),
				relation('upsell', 'prd_3'),
				relation('cross_sell', 'prd_2'),
				relation('bought_together', 'prd_3'),
			],
		});
		const cards = await built.service.relationCards('red-saree');
		expect(cards.related.map((card) => card.id)).toEqual(['prd_2']);
		expect(cards.upsell.map((card) => card.id)).toEqual(['prd_3']);
		expect(cards.crossSell.map((card) => card.id)).toEqual(['prd_2']);
		expect(cards.boughtTogether.map((card) => card.id)).toEqual(['prd_3']);
		built.products.findById.mockResolvedValue(null);
		expect((await built.service.relationCards('red-saree')).related).toEqual([]);
	});

	it("tops related up from the product's own category, deepest first, never itself or a bundle", async () => {
		const rows = [
			product({ categoryIds: ['cat_sarees', 'cat_silk'] }),
			product({ id: 'prd_2', slug: 'b' }),
			product({ id: 'prd_3', slug: 'c' }),
			product({ id: 'prd_4', slug: 'd', type: 'bundle' }),
			product({ id: 'prd_5', slug: 'e' }),
		];
		const built = build({ rows, relations: [relation('related', 'prd_3')] });
		const cards = await built.service.relationCards('red-saree');
		expect(cards.related.map((card) => card.id)).toEqual(['prd_3', 'prd_2', 'prd_5']);
		expect(built.products.list).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ audience: 'public', categoryId: 'cat_silk' }),
		);
		expect(built.products.list).toHaveBeenCalledTimes(2);
	});

	it('leaves related alone once six are picked', async () => {
		const ids = ['prd_2', 'prd_3', 'prd_4', 'prd_5', 'prd_6', 'prd_7'];
		const rows = [
			product({ categoryIds: ['cat_silk'] }),
			...ids.map((id) => product({ id, slug: id.replace('_', '-') })),
		];
		const built = build({ rows, relations: ids.map((id) => relation('related', id)) });
		expect((await built.service.relationCards('red-saree')).related.map((card) => card.id)).toEqual(ids);
		expect(built.products.list).not.toHaveBeenCalled();
	});
});

describe('addresses', () => {
	it('lists live paths with or without placements', async () => {
		expect(await build({ live: ['sarees'] }).service.livePaths()).toEqual({
			products: ['red-saree'],
			collections: ['sarees'],
		});
		expect(await build({ withAll: false }).service.livePaths()).toEqual({
			products: ['red-saree'],
			collections: [],
		});
	});

	it('finds the product behind a short address, as typed or in capitals', async () => {
		const { service } = build({ rows: [product({ sku: 'KATA-1001' })] });
		expect(await service.slugForCode('KATA-1001')).toBe('red-saree');
		expect(await service.slugForCode('kata-1001')).toBe('red-saree');
		expect(await service.slugForCode('KATA-9')).toBeNull();
	});

	it('turns a retired collection into a row, unless it is live again', async () => {
		const rows = await build({
			retired: ['sarees/old', 'sarees'],
			live: ['sarees'],
		}).service.retiredCollectionRows();
		expect(rows.map((row) => row.sourcePath)).toEqual(['/collections/sarees/old']);
		expect(await build({ withAll: false }).service.retiredCollectionRows()).toEqual([]);
	});

	it('returns what is stored for any other address, with a plain description', async () => {
		const route = { path: '/x', description: `<p>Soft   <b>silk</b></p>${'x'.repeat(200)}` };
		const found = await build({ route }).service.seoRoute('/x', 'en');
		expect(found?.description.startsWith('Soft silk')).toBe(true);
		expect(found?.description).toHaveLength(160);
		expect(await build({ route }).service.seoRoute('/collections', 'en')).toMatchObject({ path: '/x' });
		expect(await build().service.seoRoute('/x', 'en')).toBeNull();
		expect(await build({ withAll: false }).service.seoRoute('/x', 'en')).toBeNull();
	});

	it('reads a product’s head from the product, in the language asked for, else in English', async () => {
		const rows = [
			product({
				title: { en: 'Red saree', bn: 'লাল শাড়ি' },
				description: { en: '<p>Soft <b>silk</b></p>' },
				seo: { title: { en: 'Red silk saree | Saha Textile' }, description: { bn: 'নরম সিল্ক' } },
			}),
		];
		const { service } = build({ rows });
		expect(SeoRoute.parse(await service.seoRoute('/product/red-saree', 'en'))).toEqual({
			id: 'seo_en_product_red-saree',
			path: '/product/red-saree',
			locale: 'en',
			title: 'Red silk saree | Saha Textile',
			description: 'Soft silk',
			canonicalPath: '/en/product/red-saree',
			robots: 'index,follow',
			indexable: true,
			entityType: 'product',
			entityId: 'prd_1',
		});
		expect(await service.seoRoute('/product/red-saree', 'bn')).toMatchObject({
			title: 'Red silk saree | Saha Textile',
			description: 'নরম সিল্ক',
			canonicalPath: '/bn/product/red-saree',
		});
		const plain = build({ rows: [product({ title: { en: 'Red saree', bn: 'লাল শাড়ি' } })] });
		expect(await plain.service.seoRoute('/product/red-saree', 'bn')).toMatchObject({
			title: 'লাল শাড়ি',
			description: '',
		});
	});

	it('keeps what is stored about listing, and has no head for a product that is not on the shop', async () => {
		const route = { title: 'Old name', description: 'Old words', robots: 'noindex,follow', indexable: false };
		const { service } = build({ rows: [product({ title: { en: 'Red saree' } })], route });
		expect(await service.seoRoute('/product/red-saree', 'en')).toMatchObject({
			title: 'Red saree',
			robots: 'noindex,follow',
			indexable: false,
		});
		// The address it had before it was renamed still has its row.
		expect(await service.seoRoute('/product/crimson-saree', 'en')).toBeNull();
	});

	it('reads a category’s head from the category, and names its home address', async () => {
		const placement = {
			id: 'plc_1',
			categoryId: 'cat_silk',
			pathSlugs: ['sarees', 'silk'],
			pathLabel: 'Sarees / Silk',
			isCanonical: true,
		};
		const category = {
			name: { en: 'Silk', bn: 'সিল্ক' },
			description: { en: 'Body text' },
			seo: { title: { en: 'Silk sarees' }, description: { en: 'Woven in <i>Bengal</i>' } },
		};
		const silk = build({ placement, category });
		expect(SeoRoute.parse(await silk.service.seoRoute('/collections/sarees/silk', 'en'))).toMatchObject({
			title: 'Silk sarees',
			description: 'Woven in Bengal',
			canonicalPath: '/en/collections/sarees/silk',
			entityType: 'category',
			entityId: 'plc_1',
		});
		expect(silk.placements.findByPath).toHaveBeenCalledWith(['sarees', 'silk'], 'public');
		expect(silk.placements.findCanonical).not.toHaveBeenCalled();

		// Standing in a second place: the page there names the first.
		const second = { ...placement, pathSlugs: ['wedding', 'silk'], isCanonical: false };
		const twice = build({ placement: second, canonical: placement, category: { name: category.name } });
		expect(await twice.service.seoRoute('/collections/wedding/silk', 'bn')).toMatchObject({
			title: 'সিল্ক',
			description: '',
			canonicalPath: '/bn/collections/sarees/silk',
		});
		// Neither a category to read nor a home address: what the place itself says.
		expect(await build({ placement: second }).service.seoRoute('/collections/wedding/silk', 'en')).toMatchObject({
			title: 'Sarees / Silk',
			canonicalPath: '/en/collections/wedding/silk',
		});
		expect(await build().service.seoRoute('/collections/sarees', 'en')).toBeNull();
		expect(await build({ withAll: false }).service.seoRoute('/collections/sarees', 'en')).toBeNull();
	});
});

describe('read model', () => {
	it('prices a row and says when it can be bought', () => {
		expect(pricedRow(variant({ stock: { quantity: 0 } }), true).buyable).toBe(true);
		expect(pricedRow(variant({ stock: { quantity: 0 } }), false).buyable).toBe(false);
		expect(pricedRow(variant({ status: 'draft' }), true)).toMatchObject({ buyable: false, live: false });
	});

	it('shows a row photo when it has one', () => {
		expect(skuView(variant({ media: { primaryAssetId: 'm1' } }), false).imageAssetId).toBe('m1');
		expect(skuView(variant(), false).imageAssetId).toBeNull();
	});

	it('honours a chosen variant and flags one it cannot find', () => {
		const rows = [variant(), variant({ id: 'v2', sku: 'V2', isBaseVariant: false, optionSelectionHash: 'b' })];
		expect(productReadModel(product(), rows, 'V2').selected?.sku).toBe('V2');
		expect(productReadModel(product(), rows, 'NOPE')).toMatchObject({
			unknownVariant: true,
			selected: { sku: 'V1' },
		});
		expect(productReadModel(product(), rows, null).unknownVariant).toBe(false);
	});

	it('reads the dates that decide a badge, and treats made to order only when live', () => {
		const row = product({
			madeToOrder: true,
			status: 'disabled',
			backInStockAt: '2026-11-01T00:00:00.000Z',
			lifecycle: { liveAt: null },
		});
		expect(productReadModel(row, []).madeToOrder).toBe(false);
	});

	it('sees a sale on any row', () => {
		const sale = variant({ compareAtPriceINR: 2000, salePriceINR: 1000 });
		expect(productReadModel(product(), [sale]).badges.primary).toBe('sale');
	});
});

describe('CatalogEtagInterceptor', () => {
	const run = (ifNoneMatch?: string) => {
		const reply = { header: vi.fn(), status: vi.fn() };
		const context = {
			switchToHttp: () => ({
				getResponse: () => reply,
				getRequest: () => ({ headers: { 'if-none-match': ifNoneMatch } }),
			}),
		};
		const result = lastValueFrom(
			new CatalogEtagInterceptor().intercept(context as never, { handle: () => of({ a: 1 }) } as never),
		);
		return { reply, result };
	};

	it('tags the body', async () => {
		const { reply, result } = run();
		expect(await result).toEqual({ a: 1 });
		expect(reply.header).toHaveBeenCalledWith('etag', catalogEtag({ a: 1 }));
		expect(reply.status).not.toHaveBeenCalled();
	});

	it('answers 304 to a matching tag', async () => {
		const { reply, result } = run(catalogEtag({ a: 1 }));
		await result;
		expect(reply.status).toHaveBeenCalledWith(304);
	});
});

describe('variant photos, a set card that cannot be read, and a share picture of any version', () => {
	const axis = {
		attributeCode: 'size',
		label: { en: 'Size' },
		semanticRole: 'variation_axis',
		displayStyle: 'rectangle',
		terms: [
			{ code: 's', label: { en: 'S' }, isBase: true },
			{ code: 'm', label: { en: 'M' } },
			{ code: 'l', label: { en: 'L' } },
		],
	};
	const withPhoto = (id: string, hash: string, media: Record<string, unknown>) =>
		variant({ id, sku: id.toUpperCase(), optionSelectionHash: hash, isBaseVariant: id === 'var_1', media });

	it('leads a compound variant with its own photo only when its group has photos', async () => {
		const row = product({
			optionGroups: [axis],
			imageMode: 'compound',
			media: {
				gallery: ['m1'],
				compound: [
					{ selectionHash: 'size:s', gallery: ['m1'] },
					{ selectionHash: 'size:m', gallery: [] },
				],
			},
		});
		const page = await build({
			rows: [row],
			variants: [
				withPhoto('var_1', 'size:s', { primaryAssetId: 'm1' }),
				withPhoto('var_2', 'size:m', { primaryAssetId: 'm1' }),
				withPhoto('var_3', 'size:l', { primaryAssetId: 'm1' }),
			],
			assets: [asset('m1', 'gallery')],
		}).service.page('red-saree');
		expect(page.variants.map((entry) => entry.id)).toEqual(['var_1', 'var_2', 'var_3']);
		expect(page.variants.every((entry) => entry.galleryIndex !== null)).toBe(true);
	});

	it('shows a variant’s photo at the gallery frame when the versions match, else as a frame of its own', async () => {
		const row = product({
			optionGroups: [axis],
			media: { gallery: ['m1', 'm2'], versions: { m1: 'ver_1' } },
		});
		const page = await build({
			rows: [row],
			variants: [
				withPhoto('var_1', 'size:s', { primaryAssetId: 'm1', primaryVersionId: 'ver_1' }),
				withPhoto('var_2', 'size:m', { primaryAssetId: 'm2', primaryVersionId: 'ver_2' }),
				withPhoto('var_3', 'size:l', { primaryAssetId: 'm1', primaryVersionId: 'ver_9' }),
			],
			assets: [asset('m1', 'gallery'), asset('m2', 'gallery')],
		}).service.page('red-saree');
		expect(page.gallery.length).toBe(4);
		expect(page.variants.map((entry) => entry.galleryIndex)).toEqual([0, 2, 3]);
	});

	it('draws a set whose pieces cannot be read as a plain card', async () => {
		const set = product({ id: 'prd_set', type: 'bundle', slug: 'wedding-set', sku: 'BND-0001', basePriceINR: 0 });
		const built = build({
			rows: [set],
			bundle: {
				id: 'bnd_1',
				productId: 'prd_set',
				levels: [
					{
						code: 'piece-1',
						label: { en: 'Piece' },
						take: 1,
						source: { kind: 'category', categoryId: 'cat_silk', limit: 3 },
						items: [],
						priceMode: 'difference',
					},
				],
				extras: [],
				pricing: { methodId: 'bpm_pieces_added_up', params: {}, rules: [], combine: 'all' },
				status: 'live',
			},
		});
		built.products.list.mockRejectedValue(new Error('catalogue down'));
		const cards = await built.service.cardsForSlugs(['wedding-set']);
		expect(cards.map((card) => card.id)).toEqual(['prd_set']);
	});

	it('shares the widest picture of any version when the product names none', async () => {
		const row = product({ media: { gallery: [], shareImage: { assetId: 'm1', versionId: null } } });
		const page = await build({ rows: [row], assets: [asset('m1', 'gallery')] }).service.page('red-saree');
		expect(page.shareImageUrl).toBe('https://cdn.test/k/m1');
	});
});

describe('card options', () => {
	const axis = {
		attributeCode: 'colour',
		label: { en: 'Colour' },
		semanticRole: 'variation_axis',
		displayStyle: 'color_swatch',
		terms: [{ code: 'red', label: { en: 'Red' } }],
	};
	const addOn = {
		attributeCode: 'fall',
		label: { en: 'Fall and pico' },
		semanticRole: 'named_add_on',
		displayStyle: 'rectangle',
		defaultTermCode: 'none',
		terms: [{ code: 'none', label: { en: 'None' }, isBase: true }],
	};
	const hasOptions = async (overrides: Record<string, unknown>, variants: Variant[] = [variant()]) =>
		(await build({ rows: [product(overrides)], variants }).service.cardsForIds(['prd_1']))[0]?.hasOptions;

	it('says a product with variants to pick has options, as the cart needs one picked', async () => {
		expect(await hasOptions({ optionGroups: [axis] })).toBe(true);
		// Products saved before option groups: an attribute used for variations is the axis.
		const colour = {
			code: 'colour',
			label: { en: 'Colour' },
			usedForVariations: true,
			terms: [{ code: 'red', label: { en: 'Red' } }],
		};
		expect(await hasOptions({ attributes: [colour] })).toBe(true);
	});

	it('says an add-on is an option too, with or without variants', async () => {
		expect(await hasOptions({ optionGroups: [addOn] }, [])).toBe(true);
	});

	it('has none for a plain product, or a variant axis with no variants to sell', async () => {
		expect(await hasOptions({})).toBe(false);
		expect(await hasOptions({ optionGroups: [axis] }, [])).toBe(false);
	});
});

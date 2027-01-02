import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { Product } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminProductsController } from '../src/catalog/admin-products.controller';
import { AdminTaxonomyController } from '../src/catalog/admin-taxonomy.controller';
import { applyProductContent, syncVariantRows } from '../src/catalog/product-content';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { refusalCodeOf } from '../src/common/coded-refusal';
import { LanguageStore } from '../src/languages/language-store';
import { changeThrough } from './change-through';

const both = { en: 'Text', bn: 'Texte' };
/** The transaction a save runs in. */
const TX = { session: 'tx' };
const product = (over: Record<string, unknown> = {}) =>
	Product.parse({
		id: 'prd_1',
		type: 'simple',
		sku: 'S',
		title: both,
		slug: 'saree',
		shortDescription: both,
		description: both,
		seo: { title: both, description: both },
		categoryIds: ['c'],
		basePriceINR: 100,
		media: { gallery: ['a'], compound: [], altOverrides: {} },
		status: 'disabled',
		...over,
	});

const content = (over: Record<string, unknown> = {}) =>
	({
		title: { en: ' Name ', bn: 'Nom' },
		shortDescription: both,
		description: { bn: 'Texte' },
		metaTitle: both,
		metaDescription: both,
		estimatedDeliveryText: {},
		categoryIds: ['c'],
		optionGroups: [],
		addonTemplateCode: null,
		imageMode: 'compound',
		gallery: ['a'],
		compound: [{ selectionHash: 'h', gallery: ['a'] }],
		altOverrides: { a: { bn: 'Alt' } },
		...over,
	}) as never;

/** The code a step is refused with. */
const refusalOf = (step: () => unknown): string => {
	try {
		step();
		return 'not refused';
	} catch (error) {
		return refusalCodeOf(error);
	}
};

describe('applyProductContent', () => {
	it('keeps lead-time text only once it has English', () => {
		const text = { en: ' Soon ', bn: 'শিগগিরই' };
		expect(applyProductContent(product(), content({ estimatedDeliveryText: text })).estimatedDeliveryText).toEqual({
			en: 'Soon',
			bn: 'শিগগিরই',
		});
		const bengali = content({ estimatedDeliveryText: { bn: 'শিগগিরই' } });
		expect(applyProductContent(product(), bengali).estimatedDeliveryText).toBeNull();
	});

	it('takes every language-bound field and the images', () => {
		const next = applyProductContent(product(), content());
		expect(next.title).toEqual({ en: 'Name', bn: 'Nom' });
		expect(next.description).toEqual({ en: '', bn: 'Texte' });
		expect(next.seo).toEqual({ title: both, description: both });
		expect(next.imageMode).toBe('compound');
		expect(next.media?.altOverrides).toEqual({ a: { bn: 'Alt' } });
	});

	it('refuses a product with no English name', () => {
		for (const title of [{ bn: 'Nom' }, { en: ' ' }])
			expect(refusalOf(() => applyProductContent(product(), content({ title })))).toBe('english_name_needed');
	});
});

describe('syncVariantRows', () => {
	const axis = (...codes: string[]) => ({
		attributeCode: 'color',
		label: both,
		semanticRole: 'variation_axis',
		displayStyle: 'rectangle',
		requiredSelection: false,
		terms: codes.map((code) => ({ code, label: both })),
	});
	const row = (hash: string, over: Record<string, unknown> = {}) =>
		({
			id: `var_${hash}`,
			sku: hash,
			optionSelectionHash: hash,
			status: 'live',
			isBaseVariant: false,
			stock: { tracked: true, quantity: 4, lowStockThreshold: null, allowBackorder: false },
			...over,
		}) as never;

	it('does nothing without an axis', () => {
		expect(syncVariantRows(product(), [row('base:base')])).toEqual([]);
	});

	it('adds new combinations from the base row with no stock, and disables dropped ones', () => {
		const changed = syncVariantRows(product({ optionGroups: [axis('red', 'pure silk')] }), [
			row('base:base', { isBaseVariant: true }),
			row('color:red'),
		]);
		const added = changed.find((entry) => entry.optionSelectionHash === 'color:pure silk');
		expect(added).toMatchObject({ sku: 'S-PURE-SILK', status: 'live', stock: { quantity: 0 } });
		expect(changed.find((entry) => entry.optionSelectionHash === 'base:base')).toMatchObject({
			status: 'disabled',
			isBaseVariant: false,
		});
		expect(changed.some((entry) => entry.optionSelectionHash === 'color:red')).toBe(false);
	});

	it('uses the first row when none is the base, and leaves disabled rows alone', () => {
		const changed = syncVariantRows(product({ optionGroups: [axis('red')] }), [
			row('old:one', { status: 'disabled', sku: 'X' }),
		]);
		expect(changed).toHaveLength(1);
		expect(changed[0]?.isBaseVariant).toBe(true);
	});
});

describe('ProductBuilderService', () => {
	const build = (rows: Product[] = [], options: { media?: boolean; bundles?: boolean } = {}) => {
		const catalog = {
			getProduct: vi.fn(async (id: string) => {
				const found = rows.find((row) => row.id === id || row.slug === id);
				if (!found) throw new NotFoundException('no');
				return found;
			}),
			record: vi.fn(async () => undefined),
			syncSaved: vi.fn(async (_before: unknown, _after: unknown) => undefined),
			inTransaction: vi.fn(async (write: () => Promise<void>) => write()),
			askForSets: vi.fn(async () => undefined),
			followAddresses: vi.fn(async () => undefined),
			productFaq: vi.fn(async () => [{ question: { en: 'Silk?' }, answer: { en: 'Yes' } }]),
			// Brief 26 B8: the main category's HSN, which an empty product HSN follows.
			mainCategoryOf: vi.fn(async () => ({ hsnCode: '5007' })),
		};
		const save = vi.fn(async (row: unknown) => row);
		const products = {
			findBySlug: vi.fn(async (slug: string) => rows.find((row) => row.slug === slug) ?? null),
			findById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
			save,
			change: changeThrough(save),
		};
		const variants = {
			save: vi.fn(async (row: unknown) => row),
			listForProduct: vi.fn(async () => [{ priceINR: 100 }]),
		};
		const media = {
			findById: vi.fn(async () => ({
				derivatives: [{ role: 'thumb' }, { role: 'card' }, { role: 'gallery' }],
				text: { alt: both },
			})),
		};
		const bundles = {
			findByProductId: vi.fn(async (): Promise<unknown> => null),
			isBundleProduct: vi.fn(async () => false),
			save: vi.fn(async (row: unknown) => row),
		};
		const service = new ProductBuilderService(
			catalog as never,
			products as never,
			variants as never,
			LanguageStore.fixed(['en', 'bn']),
			options.media === false ? null : (media as never),
			options.bundles === false ? null : (bundles as never),
		);
		return { service, catalog, products, variants, media, bundles };
	};

	it('creates a disabled product with one base row and a free address', async () => {
		const { service, products, variants, catalog } = build([product({ slug: 'silk-saree' })]);
		const made = await service.create(
			{ type: 'simple', sku: 'NEW', title: { en: 'Silk Saree!' }, basePriceINR: 900 },
			'adm_1',
		);
		expect(made.slug).toBe('silk-saree-2');
		expect(products.save.mock.calls[0]?.[0]).toMatchObject({ status: 'disabled', sku: 'NEW' });
		expect(variants.save.mock.calls[0]?.[0]).toMatchObject({ isBaseVariant: true, priceINR: 900 });
		expect(catalog.record).toHaveBeenCalledOnce();
	});

	it('answers a second save of a new product with its id and address, while it is there', async () => {
		const { service } = build([product({ slug: 'silk-saree' })]);
		expect(await service.created('prd_1')).toEqual({ id: 'prd_1', slug: 'silk-saree' });
		await expect(service.created('prd_gone')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('refuses a name with nothing to make an address from', async () => {
		const { service } = build();
		await expect(
			service.create({ type: 'simple', sku: 'N', title: { en: '!!!' }, basePriceINR: 0 }, null),
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it('goes live when ready, once', async () => {
		const { service, products, catalog } = build([product()]);
		await expect(service.goLive('prd_1', 'adm_1')).resolves.toEqual({ live: true, gaps: [] });
		expect(products.save.mock.calls[0]?.[0]).toMatchObject({ status: 'live' });
		// In search, and in Trending, which starts afresh when a product comes onto the shop.
		expect(catalog.syncSaved).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ status: 'disabled' }),
			expect.objectContaining({ status: 'live' }),
		);
		// Its address is a page from now on, and leads nowhere else.
		expect(catalog.followAddresses).toHaveBeenCalledExactlyOnceWith(
			{ moves: [], live: [`/product/${product().slug}`], about: { reason: 'slug_change' } },
			'adm_1',
			undefined,
		);
		const already = build([product({ status: 'live', lifecycle: { liveAt: '2026-01-01T00:00:00.000Z' } })]);
		await expect(already.service.goLive('prd_1', null)).resolves.toMatchObject({ live: true });
		expect(already.products.save).not.toHaveBeenCalled();
		// One that is sold only inside sets has no page of its own.
		const hidden = build([product({ showOnShop: false })]);
		await expect(hidden.service.goLive('prd_1', null)).resolves.toMatchObject({ live: true });
		expect(hidden.catalog.followAddresses).not.toHaveBeenCalled();
	});

	it('checks again a product saved while it was being checked, and puts it live as it stands then', async () => {
		const read = product({ updatedAt: '2026-12-29T06:00:00.000Z' });
		const rows = [read];
		const { service, products, catalog } = build(rows);
		// Somebody saves it without its Bengali name after it was read: the first try writes nothing.
		products.change.mockImplementationOnce(async () => {
			rows[0] = product({ title: { en: 'Only English' }, updatedAt: '2026-12-29T06:00:01.000Z' });
			return null;
		});
		const refused = await service.goLive('prd_1', 'adm_1');
		expect(refused.live).toBe(false);
		expect(refused.gaps).toContainEqual({ field: 'title', locale: 'bn' });
		expect(products.change).toHaveBeenCalledExactlyOnceWith(
			read,
			expect.objectContaining({ status: 'live' }),
			expect.objectContaining({ while: { updatedAt: '2026-12-29T06:00:00.000Z' } }),
		);
		expect([catalog.record.mock.calls, catalog.syncSaved.mock.calls]).toEqual([[], []]);
	});

	it('checks the product’s FAQ questions only while its FAQ is on', async () => {
		const on = build([product({ faqEnabled: true })]);
		const result = await on.service.goLive('prd_1', null);
		expect(result.live).toBe(false);
		expect(result.gaps).toContainEqual({ field: 'faq_question:1', locale: 'bn' });
		const off = build([product()]);
		await off.service.goLive('prd_1', null);
		expect(off.catalog.productFaq).not.toHaveBeenCalled();
	});

	it('keeps an earlier first-live date', async () => {
		const { service, products } = build([product({ lifecycle: { liveAt: '2026-01-01T00:00:00.000Z' } })]);
		await service.goLive('prd_1', null);
		expect(products.save.mock.calls[0]?.[0]).toMatchObject({ lifecycle: { liveAt: '2026-01-01T00:00:00.000Z' } });
	});

	it('lists the gaps and changes nothing when not ready', async () => {
		const { service, products } = build([product({ title: { en: 'Only English' } })]);
		const result = await service.goLive('prd_1', null);
		expect(result.live).toBe(false);
		expect(result.gaps).toContainEqual({ field: 'title', locale: 'bn' });
		expect(products.save).not.toHaveBeenCalled();
	});

	it('copes with no image and no media library, and refuses a discontinued product', async () => {
		const noImage = build([product({ media: { gallery: [], compound: [], altOverrides: {} } })]);
		expect((await noImage.service.goLive('prd_1', null)).gaps).toContainEqual({
			field: 'primary_image',
			locale: null,
		});
		const noLibrary = build([product()], { media: false });
		expect((await noLibrary.service.goLive('prd_1', null)).gaps).toContainEqual({
			field: 'image_alt',
			locale: 'bn',
		});
		const gone = build([product({ status: 'discontinued' })]);
		await expect(gone.service.goLive('prd_1', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'product_discontinued' }] },
		});
	});

	const level = {
		code: 'g',
		label: both,
		take: 1,
		source: { kind: 'items' },
		items: [{ productId: 'prd_1', variantId: null, quantity: 1, priceInSetINR: null }],
		priceMode: 'difference',
	};
	const write = {
		levels: [level],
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
	} as never;

	it('reads and saves a bundle', async () => {
		const parent = product({ id: 'prd_b', slug: 'kit', type: 'bundle' });
		const { service, bundles, catalog } = build([parent, product()]);
		await expect(service.bundle('kit')).resolves.toBeNull();
		await service.saveBundle('kit', write, 'adm_1');
		expect(bundles.save.mock.calls[0]?.[0]).toMatchObject({ productId: 'prd_b', status: 'draft' });
		expect(catalog.record).toHaveBeenCalledOnce();
		bundles.findByProductId.mockResolvedValueOnce({ id: 'bnd_1', status: 'live' });
		await service.saveBundle('kit', write, null);
		// The set follows its product's status: a disabled product's set is a draft.
		expect(bundles.save.mock.calls[1]?.[0]).toMatchObject({ id: 'bnd_1', status: 'draft' });
		bundles.findByProductId.mockResolvedValueOnce({ id: 'bnd_1' });
		await expect(service.bundle('kit')).resolves.toEqual({ id: 'bnd_1' });
	});

	it('refuses bad bundles', async () => {
		const parent = product({ id: 'prd_b', slug: 'kit', type: 'bundle' });
		const notBundle = build([product()]);
		await expect(notBundle.service.saveBundle('prd_1', write, null)).rejects.toThrow('Only a bundle');
		const nested = build([parent, product()]);
		nested.bundles.isBundleProduct.mockResolvedValueOnce(true);
		await expect(nested.service.saveBundle('kit', write, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'set_inside_a_set' }] },
		});
		const missing = build([parent]);
		await expect(missing.service.saveBundle('kit', write, null)).rejects.toBeInstanceOf(NotFoundException);
		const off = build([parent], { bundles: false });
		await expect(off.service.bundle('kit')).rejects.toThrow('unavailable');
	});
});

describe('TaxonomyService', () => {
	const category = (over: Record<string, unknown> = {}) => ({
		id: 'cat_1',
		name: { en: 'Sarees' },
		slug: 'sarees',
		parentId: null,
		path: ['cat_1'],
		ancestors: [],
		depth: 0,
		isBannerCollection: false,
		displayOrder: 0,
		description: {},
		...over,
	});
	const placement = (over: Record<string, unknown> = {}) => ({
		id: 'plc_1',
		categoryId: 'cat_1',
		parentCategoryId: null,
		pathCategoryIds: ['cat_1'],
		pathSlugs: ['sarees'],
		pathLabel: 'Sarees',
		depth: 0,
		isCanonical: true,
		displayOrder: 0,
		status: 'live',
		...over,
	});
	const body = (over: Record<string, unknown> = {}) =>
		({
			name: { en: 'Sarees', bn: 'Sarees' },
			description: {},
			seoTitle: {},
			seoDescription: {},
			slug: 'sarees',
			parentId: null,
			alsoUnder: [],
			displayOrder: 0,
			expectedUpdatedAt: null,
			...over,
		}) as never;

	let rows: Array<ReturnType<typeof category>>;
	let spots: Array<ReturnType<typeof placement>>;
	const repositories = () => {
		const catalog = {
			inTransaction: vi.fn(async (write: (context: object) => Promise<unknown>) => write(TX)),
			record: vi.fn(async () => undefined),
			followAddresses: vi.fn(async () => undefined),
			pricesMoved: vi.fn(async () => undefined),
			askForSearch: vi.fn(async (_ids: readonly string[]) => undefined),
			searchNow: vi.fn(async (_ids: readonly string[]) => undefined),
			keepLeftBehindSwatches: vi.fn(async () => ['the old picture']),
			sendMediaJobs: vi.fn(async () => undefined),
			leaveCollections: vi.fn(async () => undefined),
		};
		const categories = {
			uses: vi.fn(async (): Promise<unknown[]> => []),
			tree: vi.fn(async () => rows),
			findById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
			findBySlug: vi.fn(async (slug: string) => rows.find((row) => row.slug === slug) ?? null),
			save: vi.fn(async (row: unknown) => row),
			hold: vi.fn(async (ids: readonly string[]) => [...ids]),
			savePlaces: vi.fn(async () => undefined),
			deleteById: vi.fn(async () => undefined),
		};
		const placements = {
			listForCategory: vi.fn(async (id: string) => spots.filter((row) => row.categoryId === id)),
			findCanonical: vi.fn(
				async (id: string) => spots.find((row) => row.categoryId === id && row.isCanonical) ?? null,
			),
			findById: vi.fn(async (id: string) => spots.find((row) => row.id === id) ?? null),
			listChildren: vi.fn(async (id: string | null) => spots.filter((row) => row.parentCategoryId === id)),
			listSubtree: vi.fn(async () => spots),
			moveSubtree: vi.fn(async () => []),
			save: vi.fn(async (row: ReturnType<typeof placement>) => {
				spots = [...spots.filter((spot) => spot.id !== row.id), row];
				return row;
			}),
			deleteById: vi.fn(async (id: string) => {
				spots = spots.filter((row) => row.id !== id);
			}),
		};
		const attributes = {
			listAll: vi.fn(async () => ['attr']),
			findByCode: vi.fn(async (): Promise<unknown> => null),
			save: vi.fn(async (row: unknown) => row),
			deleteByCode: vi.fn(async () => undefined),
		};
		const save = vi.fn(async (row: unknown) => row);
		const products = {
			list: vi.fn(async (_filter: { ids: string[] }): Promise<unknown> => ({ items: [], total: 0 })),
			anyInCategory: vi.fn(async () => false),
			save,
			change: changeThrough(save),
			anyOffering: vi.fn(async (_code: string) => false),
			valuesOffered: vi.fn(async (_code: string): Promise<string[]> => []),
			followAttribute: vi.fn(async (): Promise<string[]> => []),
			listByMainCategory: vi.fn(async (): Promise<unknown[]> => []),
		};
		const changes = {
			ask: vi.fn(async () => undefined),
			next: vi.fn(async (): Promise<unknown> => null),
			moveOn: vi.fn(async () => undefined),
			end: vi.fn(async () => undefined),
			endAll: vi.fn(async () => undefined),
		};
		const service = new TaxonomyService(
			catalog as never,
			categories as never,
			placements as never,
			attributes as never,
			products as never,
			changes as never,
			{ categoryImages: async () => new Map([['a1', 'https://cdn.test/a1']]) } as never,
		);
		return { service, catalog, categories, placements, attributes, products, changes };
	};

	beforeEach(() => {
		rows = [category()];
		spots = [placement()];
	});

	it('keeps HSN and returnability unless a save sets them, and refills only the products that follow (F03)', async () => {
		const { service, categories, products, catalog } = repositories();
		rows = [category({ hsnCode: '5007', returnable: true })];
		await service.saveCategory('cat_1', body(), null);
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({ hsnCode: '5007', returnable: true });
		const followers = [
			{ id: 'p1', sku: 'ST-1', title: { en: 'A' }, hsnCode: '5007' },
			{ id: 'p2', sku: 'ST-2', title: { en: 'B' }, hsnCode: null },
			{ id: 'p3', sku: 'ST-3', title: { en: 'C' }, hsnCode: '5208' },
		];
		products.listByMainCategory.mockResolvedValue(followers);
		expect(await service.hsnImpact('cat_1')).toEqual({
			categoryHsn: '5007',
			using: 2,
			own: [{ id: 'p3', sku: 'ST-3', title: 'C', hsnCode: '5208' }],
		});
		// Without the tick, products keep their HSN.
		await service.saveCategory('cat_1', body({ hsnCode: '5407', returnable: false }), 'adm_1');
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({ hsnCode: '5407', returnable: false });
		expect(products.save).not.toHaveBeenCalled();
		// With it, only the products on the old code (or none) move to the new one.
		rows = [category({ hsnCode: '5007' })];
		await service.saveCategory('cat_1', body({ hsnCode: '5208', updateProductsHsn: true }), 'adm_1');
		expect(products.save.mock.calls.map((call) => call[0])).toEqual([
			expect.objectContaining({ id: 'p1', hsnCode: '5208' }),
			expect.objectContaining({ id: 'p2', hsnCode: '5208' }),
		]);
		expect(catalog.record.mock.lastCall).toEqual([
			'adm_1',
			'catalog.category.save',
			'cat_1',
			expect.objectContaining({ hsnFrom: '5007', hsnTo: '5208', productsUpdated: ['ST-1', 'ST-2'] }),
			undefined,
			// The save's own transaction.
			TX,
		]);
		// One given a code of its own while the category was being saved keeps it, and the log doesn't name it.
		rows = [category({ hsnCode: '5007' })];
		products.change.mockResolvedValueOnce(null);
		await service.saveCategory('cat_1', body({ hsnCode: '5208', updateProductsHsn: true }), 'adm_1');
		expect(products.change.mock.calls.slice(-2).map((call) => call[2])).toEqual([
			{ while: { hsnCode: '5007' }, context: TX },
			{ while: { hsnCode: null }, context: TX },
		]);
		expect(catalog.record.mock.lastCall).toContainEqual(expect.objectContaining({ productsUpdated: ['ST-2'] }));
		// The code taken off the category: the products that followed it have none either.
		rows = [category({ hsnCode: '5007' })];
		await service.saveCategory('cat_1', body({ hsnCode: null, updateProductsHsn: true }), 'adm_1');
		expect(products.save.mock.lastCall?.[0]).toMatchObject({ id: 'p2', hsnCode: null });
		expect(products.save.mock.calls.at(-2)?.[0]).toMatchObject({ id: 'p1', hsnCode: null });
	});

	it('saves a category’s shipping charges, weight and box, and keeps them when a save leaves them out', async () => {
		const { service, categories } = repositories();
		const shipping = {
			domesticINR: 100,
			internationalFirstINR: 2000,
			internationalFurtherINR: 900,
			weightGrams: 650,
			lengthCm: 35,
			widthCm: 25,
			heightCm: 5,
		};
		await service.saveCategory('cat_1', body({ shipping }), 'adm_1');
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({ shipping });
		rows = [category({ shipping })];
		await service.saveCategory('cat_1', body(), 'adm_1');
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({ shipping });
	});

	it('lists categories with their address and product count', async () => {
		const { service, products } = repositories();
		products.list.mockResolvedValue({ items: [], total: 3 });
		rows = [category({ seo: { title: both, description: both } }), category({ id: 'cat_2', slug: 'two' })];
		spots = [placement(), placement({ id: 'x', isCanonical: false, parentCategoryId: 'cat_9' })];
		const [first, second] = await service.listCategories();
		expect(first).toMatchObject({ path: 'sarees', productCount: 3, alsoUnder: ['cat_9'], seoTitle: both });
		expect(second).toMatchObject({ path: null, alsoUnder: [], seoTitle: {} });
	});

	it('shows a saved image, and hides one the library no longer has', async () => {
		const { service } = repositories();
		rows = [category({ media: { bannerImage: 'a1', iconImage: 'gone' } })];
		const [row] = await service.listCategories();
		expect(row?.image).toEqual({ id: 'a1', url: 'https://cdn.test/a1' });
		expect(row?.icon).toBeNull();
	});

	it('keeps images and order unless a save changes them', async () => {
		const { service, categories } = repositories();
		rows = [category({ displayOrder: 7, media: { bannerImage: 'a1', iconImage: 'a2' } })];
		await service.saveCategory('cat_1', body({ displayOrder: undefined }), null);
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({
			displayOrder: 7,
			media: { bannerImage: 'a1', iconImage: 'a2' },
		});
		await service.saveCategory(null, body({ slug: 'fresh', displayOrder: undefined }), null);
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({ displayOrder: 0 });
		await service.saveCategory('cat_1', body({ imageId: null, iconId: 'a3', displayOrder: 2 }), null);
		const saved = categories.save.mock.lastCall?.[0] as { media: object; displayOrder: number };
		expect(saved.displayOrder).toBe(2);
		expect(saved.media).toEqual({ iconImage: 'a3' });
	});

	it('keeps the version each of its pictures was chosen with, and only for its own (R4-1, media step 4d)', async () => {
		const { service, categories } = repositories();
		rows = [category({ media: { bannerImage: 'a1', iconImage: 'a2', versions: { a1: 'category_3x4.white' } } })];
		// A save that leaves the pictures out keeps them and their versions.
		await service.saveCategory('cat_1', body({ displayOrder: 1 }), null);
		expect(categories.save.mock.lastCall?.[0]).toMatchObject({
			media: { bannerImage: 'a1', iconImage: 'a2', versions: { a1: 'category_3x4.white' } },
		});
		// A new choice brings its version; a picture taken off drops its version.
		await service.saveCategory(
			'cat_1',
			body({ imageId: null, iconId: 'a3', imageVersions: { a3: 'square_1x1.crop', a9: 'x.y' } }),
			null,
		);
		expect((categories.save.mock.lastCall?.[0] as { media: object }).media).toEqual({
			iconImage: 'a3',
			versions: { a3: 'square_1x1.crop' },
		});
		const [row] = await service.listCategories();
		expect(row?.imageVersions).toEqual({ a1: 'category_3x4.white' });
	});

	it('adds a top-level and a child category with their placements', async () => {
		const { service, placements } = repositories();
		await service.saveCategory(null, body({ slug: 'dress' }), 'adm_1');
		expect(placements.save.mock.calls[0]?.[0]).toMatchObject({ pathSlugs: ['dress'], isCanonical: true, depth: 0 });
		await service.saveCategory(null, body({ slug: 'silk', parentId: 'cat_1' }), null);
		expect(placements.save.mock.calls[1]?.[0]).toMatchObject({
			pathSlugs: ['sarees', 'silk'],
			parentCategoryId: 'cat_1',
			depth: 1,
		});
	});

	it('refuses a category’s form made from an older copy, and one deleted while it was being saved', async () => {
		const updatedAt = '2027-01-01T04:30:00.000Z';
		rows = [category({ updatedAt })];
		const { service, categories } = repositories();
		for (const expectedUpdatedAt of ['2026-12-31T00:00:00.000Z', null])
			await expect(service.saveCategory('cat_1', body({ expectedUpdatedAt }), null)).rejects.toMatchObject({
				response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] },
			});
		expect(await service.listCategories()).toMatchObject([{ id: 'cat_1', updatedAt }]);
		categories.tree.mockResolvedValue([]);
		const gone = service.saveCategory('cat_1', body({ expectedUpdatedAt: updatedAt }), null);
		await expect(gone).rejects.toMatchObject({ response: { issues: [{ code: 'category_not_found' }] } });
		expect(categories.save).not.toHaveBeenCalled();
	});

	it('refuses bad categories', async () => {
		const { service } = repositories();
		await expect(service.saveCategory(null, body({ name: { en: ' ' } }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'english_name_needed', path: 'name' }] },
		});
		const gone = service.saveCategory('nope', body({ slug: 'x' }), null);
		await expect(gone).rejects.toBeInstanceOf(NotFoundException);
		await expect(gone).rejects.toMatchObject({
			response: { issues: [{ code: 'category_not_found', path: 'id' }] },
		});
		await expect(service.saveCategory(null, body(), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'web_address_taken', path: 'slug' }] },
		});
		await expect(service.saveCategory(null, body({ slug: 'x', parentId: 'nope' }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'picked_category_not_found', path: 'parentId' }] },
		});
		await expect(service.saveCategory(null, body({ slug: 'x', alsoUnder: ['nope'] }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'picked_category_not_found', path: 'alsoUnder' }] },
		});
		await expect(service.saveCategory('cat_1', body({ parentId: 'cat_1' }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_under_itself', path: 'parentId' }] },
		});
		rows = [category(), category({ id: 'cat_2', slug: 'two', ancestors: ['cat_1'], parentId: 'cat_1' })];
		await expect(service.saveCategory('cat_1', body({ parentId: 'cat_2' }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_under_itself', path: 'parentId' }] },
		});
		spots = [];
		await expect(service.saveCategory(null, body({ slug: 'y', parentId: 'cat_1' }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_parent_has_no_address' }] },
		});
	});

	it('renames in the paths and writes the forward', async () => {
		const { service, catalog, placements } = repositories();
		spots = [
			placement(),
			placement({
				id: 'plc_child',
				categoryId: 'cat_9',
				pathCategoryIds: ['cat_1', 'cat_9'],
				pathSlugs: ['sarees', 'silk'],
				isCanonical: true,
			}),
		];
		await service.saveCategory('cat_1', body({ slug: 'sarees-new' }), null);
		expect(placements.save.mock.calls[0]?.[0]).toMatchObject({ pathSlugs: ['sarees-new'] });
		expect(placements.save.mock.calls[1]?.[0]).toMatchObject({ pathSlugs: ['sarees-new', 'silk'] });
		// Both addresses in the step that saves the category.
		expect(catalog.followAddresses).toHaveBeenCalledExactlyOnceWith(
			{
				moves: [
					{ from: '/collections/sarees', to: '/collections/sarees-new' },
					{ from: '/collections/sarees/silk', to: '/collections/sarees-new/silk' },
				],
				live: ['/collections/sarees-new', '/collections/sarees-new/silk'],
				about: { reason: 'category_move', entityType: 'category', entityId: 'cat_1' },
			},
			null,
			TX,
		);
		expect(catalog.inTransaction).toHaveBeenCalledTimes(1);
	});

	it('moves under a new parent, and writes nothing when the path stands', async () => {
		rows = [category(), category({ id: 'cat_2', slug: 'two' })];
		const { service, placements, catalog } = repositories();
		await service.saveCategory('cat_1', body({ parentId: 'cat_2' }), null);
		expect(placements.moveSubtree).toHaveBeenCalledWith({ placementId: 'plc_1', newParentCategoryId: 'cat_2' });
		await service.saveCategory('cat_1', body(), null);
		for (const [change] of catalog.followAddresses.mock.calls as unknown as [object][])
			expect(change).toMatchObject({ moves: [], live: [] });
		expect(catalog.inTransaction).toHaveBeenCalledTimes(2);
	});

	it('refuses a move that would leave one of its parents both above and under it', async () => {
		rows = [category(), category({ id: 'cat_2', slug: 'two' })];
		const { service, placements } = repositories();
		placements.moveSubtree.mockResolvedValueOnce([
			placement({ id: 'plc_2', pathCategoryIds: ['cat_2', 'cat_1', 'cat_2'] }),
		] as never);
		await expect(service.saveCategory('cat_1', body({ parentId: 'cat_2' }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_under_itself', path: 'alsoUnder' }] },
		});
	});

	it('adds and removes extra placements', async () => {
		rows = [category(), category({ id: 'cat_2', slug: 'two' })];
		spots = [
			placement(),
			placement({
				id: 'plc_2',
				categoryId: 'cat_2',
				pathCategoryIds: ['cat_2'],
				pathSlugs: ['two'],
				pathLabel: 'Two',
			}),
		];
		const { service, placements } = repositories();
		await service.saveCategory('cat_1', body({ alsoUnder: ['cat_2'] }), null);
		expect(placements.save.mock.calls[0]?.[0]).toMatchObject({ isCanonical: false, pathSlugs: ['two', 'sarees'] });
		const count = placements.save.mock.calls.length;
		await service.saveCategory('cat_1', body({ alsoUnder: ['cat_2'] }), null);
		expect(placements.save.mock.calls.length).toBe(count);
		await service.saveCategory('cat_1', body(), null);
		expect(placements.deleteById).toHaveBeenCalledOnce();
	});

	it('deletes only an empty category', async () => {
		const { service, catalog, categories, placements, products } = repositories();
		await expect(service.deleteCategory('nope', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_not_found', path: 'id' }] },
		});
		rows = [category(), category({ id: 'cat_2', slug: 'two', parentId: 'cat_1' })];
		await expect(service.deleteCategory('cat_1', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_has_children' }] },
		});
		// Its main parent is another one, or none: named by its English name.
		rows = [category(), category({ id: 'cat_2', slug: 'two' })];
		const own = spots;
		const under = placement({ id: 'plc_2', categoryId: 'cat_2', parentCategoryId: 'cat_1', isCanonical: false });
		spots = [...own, under];
		await expect(service.deleteCategory('cat_1', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_is_second_parent', params: { names: 'Sarees' } }] },
		});
		// One whose own category is gone is nobody's to take off, so it stops nothing.
		rows = [category()];
		products.anyInCategory.mockResolvedValueOnce(true);
		await expect(service.deleteCategory('cat_1', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_has_products' }] },
		});
		expect(categories.uses).not.toHaveBeenCalled();
		await service.deleteCategory('cat_1', 'adm_1');
		expect(categories.uses).toHaveBeenCalledExactlyOnceWith('cat_1', expect.any(Date), TX);
		expect(placements.deleteById).toHaveBeenCalledWith('plc_1', TX);
		expect(catalog.leaveCollections).toHaveBeenCalledExactlyOnceWith(['/collections/sarees'], TX);
		expect(categories.deleteById).toHaveBeenCalledWith('cat_1');
	});

	it('says what still names a category that is not deleted, by kind, and what of it is not in use at present', async () => {
		const { service, categories, placements } = repositories();
		const long = 'A question that goes on and on '.repeat(5);
		categories.uses.mockResolvedValueOnce([
			{ kind: 'sale', name: 'Puja', inUse: true },
			{ kind: 'sale', name: 'Diwali', inUse: true },
			{ kind: 'sale', name: 'Eid', inUse: false },
			{ kind: 'delivery_exception', name: null, inUse: true },
			{ kind: 'faq', name: long, inUse: true },
			{ kind: 'page', name: 'Winter', inUse: true, pageType: 'home' },
			{ kind: 'page', name: 'Story', inUse: true, pageType: 'about' },
		]);
		const issue = (kind: string, names: string, over: object = {}) => ({
			code: 'category_in_use',
			path: 'id',
			message: `Still named by ${kind}: ${names}`,
			params: { kind, names, resting: 0, ...over },
		});
		await expect(service.deleteCategory('cat_1', null)).rejects.toMatchObject({
			status: 409,
			response: {
				issues: [
					issue('sale', 'Puja, Diwali'),
					issue('sale', 'Eid', { resting: 1 }),
					issue('delivery_exception', ''),
					issue('faq', `${long.slice(0, 99)}…`),
					issue('page', 'Winter', { pageType: 'home' }),
					issue('page', 'Story', { pageType: 'about' }),
				],
			},
		});
		expect([placements.deleteById, categories.deleteById].map((call) => call.mock.calls.length)).toEqual([0, 0]);
	});

	const attribute = (over: Record<string, unknown> = {}) =>
		({
			expectedUpdatedAt: null,
			code: 'color',
			label: { en: 'Colour' },
			defaultRole: 'filter_only',
			defaultDisplayStyle: 'rectangle',
			valueType: 'term',
			terms: [{ code: 'red', label: { en: 'Red' }, slug: 'red', aliases: [], isBase: false, hidden: false }],
			...over,
		}) as never;

	it('lists and saves attributes', async () => {
		const { service, attributes, catalog } = repositories();
		await expect(service.listAttributes()).resolves.toEqual(['attr']);
		await service.saveAttribute(attribute(), 'adm_1');
		expect(attributes.save.mock.calls[0]?.[0]).toMatchObject({ id: 'attr_color' });
		attributes.findByCode.mockResolvedValueOnce({ id: 'attr_old' });
		await service.saveAttribute(attribute(), null);
		expect(attributes.save.mock.calls[1]?.[0]).toMatchObject({ id: 'attr_old' });
		expect(catalog.record).toHaveBeenCalledTimes(2);
		// A default picture replaced: the old one goes to the worker, which deletes it only if it is an unused cut.
		attributes.findByCode.mockResolvedValueOnce({
			id: 'attr_old',
			terms: [{ code: 'red', swatchAssetId: 'med_old' }],
		});
		await service.saveAttribute(attribute(), null);
		expect(catalog.keepLeftBehindSwatches).toHaveBeenLastCalledWith(
			['med_old'],
			(attribute() as { terms: { swatchAssetId?: string }[] }).terms.map((term) => term.swatchAssetId),
			TX,
		);
		expect(catalog.sendMediaJobs).toHaveBeenLastCalledWith(['the old picture']);
		await expect(service.saveAttribute(attribute({ label: { en: ' ' } }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'english_name_needed' }] },
		});
	});

	it('refuses a form made from an older copy, and a new one whose code is in use, with nothing saved', async () => {
		const { service, attributes, catalog, changes } = repositories();
		const AT = '2026-12-31T10:00:00.000Z';
		attributes.findByCode.mockResolvedValue({ id: 'attr_color', updatedAt: AT });
		for (const expectedUpdatedAt of ['2026-12-31T09:55:00.000Z', null])
			await expect(service.saveAttribute(attribute({ expectedUpdatedAt }), null)).rejects.toMatchObject({
				response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] },
			});
		expect([attributes.save, changes.ask, catalog.record].map((call) => call.mock.calls)).toEqual([[], [], []]);
		await service.saveAttribute(attribute({ expectedUpdatedAt: AT }), null);
		// The copy is no part of the attribute.
		expect(attributes.save.mock.calls[0]?.[0]).not.toHaveProperty('expectedUpdatedAt');
	});

	it('refuses to drop a value a product uses, and saves nothing', async () => {
		const { service, attributes, products, catalog, changes } = repositories();
		products.valuesOffered.mockResolvedValue(['blue', 'red']);
		await expect(service.saveAttribute(attribute({ terms: [] }), null)).rejects.toMatchObject({
			response: { issues: [{ code: 'attribute_values_in_use', params: { values: 'blue, red' } }] },
		});
		expect([attributes.save, changes.ask, catalog.record].map((call) => call.mock.calls)).toEqual([[], [], []]);
	});

	it('writes down in its own step what its products have to follow, and lets the first of them follow right after it', async () => {
		const { service, attributes, products, catalog, changes } = repositories();
		attributes.findByCode.mockResolvedValue({
			id: 'attr_color',
			terms: [{ code: 'red', label: { en: 'Old red' }, hex: '#b00020' }],
		});
		const corrections = [{ termCode: 'red', was: { hex: '#b00020' }, becomes: { hex: '#c00020' } }];
		changes.next.mockResolvedValueOnce({ id: 'atc_1', corrections, after: '' });
		products.followAttribute.mockResolvedValueOnce(['p1', 'p2']);
		const body = attribute({
			label: { en: 'Colour', bn: 'রং' },
			terms: [{ code: 'red', slug: 'red', label: { en: 'Red', bn: 'লাল' }, hex: '#c00020', aliases: [] }],
		});
		const saved = await service.saveAttribute(body, 'adm_1');
		expect(saved).toMatchObject({ label: { en: 'Colour', bn: 'রং' }, terms: [{ label: { bn: 'লাল' } }] });
		expect(attributes.save).toHaveBeenCalledExactlyOnceWith(saved, TX);
		expect(changes.ask).toHaveBeenCalledExactlyOnceWith('color', corrections, expect.any(Date), TX);
		expect(products.followAttribute).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'attr_color' }),
			corrections,
			{ after: '', limit: 500 },
			TX,
		);
		expect(catalog.askForSearch).toHaveBeenCalledExactlyOnceWith(['p1', 'p2']);
		expect(changes.end).toHaveBeenCalledExactlyOnceWith('atc_1', TX);
		expect(catalog.searchNow).toHaveBeenCalledExactlyOnceWith(['p1', 'p2']);
		expect(catalog.record).toHaveBeenCalledExactlyOnceWith(
			'adm_1',
			'catalog.attribute.save',
			'attr_color',
			{ code: 'color' },
			undefined,
			TX,
		);
		// No product is written whole.
		expect([products.save.mock.calls, products.change.mock.calls]).toEqual([[], []]);
	});

	it('is saved all the same when its first products cannot follow at once: the worker takes them up', async () => {
		const { service, changes, catalog } = repositories();
		const warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		changes.next.mockRejectedValueOnce(new Error('the connection is lost'));
		expect(await service.saveAttribute(attribute(), null)).toMatchObject({ code: 'color' });
		expect(warned).toHaveBeenCalledExactlyOnceWith(
			"The products of attribute color follow it with the worker's next pass: Error: the connection is lost",
		);
		expect(catalog.searchNow).not.toHaveBeenCalled();
		warned.mockRestore();
	});

	it('deletes only an unused attribute, with what was still to follow it', async () => {
		const { service, attributes, products, changes } = repositories();
		await expect(service.deleteAttribute('color', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'attribute_not_found' }] },
		});
		attributes.findByCode.mockResolvedValue({ id: 'attr_color' });
		products.anyOffering.mockResolvedValueOnce(true);
		await expect(service.deleteAttribute('color', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'attribute_in_use' }] },
		});
		await service.deleteAttribute('color', 'adm_1');
		expect(attributes.deleteByCode).toHaveBeenCalledExactlyOnceWith('color', TX);
		expect(changes.endAll).toHaveBeenCalledExactlyOnceWith('color', TX);
	});
});

describe('admin builder routes', () => {
	const signedIn = { userId: 'adm_1' } as never;

	it('passes product builder calls through, with or without a signed-in actor', async () => {
		const builder = {
			create: vi.fn(async () => 'made'),
			goLive: vi.fn(async () => 'live'),
			bundle: vi.fn(async () => 'bundle'),
			saveBundle: vi.fn(async () => 'saved'),
		};
		const controller = new AdminProductsController({} as never, builder as never, {} as never, {} as never);
		expect(await controller.create({} as never, signedIn)).toBe('made');
		expect(await controller.create({} as never, undefined)).toBe('made');
		expect(await controller.goLive('p', signedIn)).toBe('live');
		expect(await controller.goLive('p', undefined)).toBe('live');
		expect(await controller.bundle('p')).toBe('bundle');
		expect(await controller.saveBundle('p', {} as never, signedIn)).toBe('saved');
		expect(await controller.saveBundle('p', {} as never, undefined)).toBe('saved');
	});

	it('passes category and attribute calls through', async () => {
		const taxonomy = {
			listCategories: vi.fn(async () => 'cats'),
			saveCategory: vi.fn(async () => 'cat'),
			deleteCategory: vi.fn(async () => undefined),
			listAttributes: vi.fn(async () => 'attrs'),
			saveAttribute: vi.fn(async () => 'attr'),
			deleteAttribute: vi.fn(async () => undefined),
		};
		const controller = new AdminTaxonomyController(taxonomy as never);
		expect(await controller.categories()).toBe('cats');
		for (const who of [signedIn, undefined]) {
			expect(await controller.createCategory({} as never, who)).toBe('cat');
			expect(await controller.updateCategory('c', {} as never, who)).toBe('cat');
			await controller.deleteCategory('c', who);
			expect(await controller.saveAttribute({} as never, who)).toBe('attr');
			await controller.deleteAttribute('a', who);
		}
		expect(await controller.attributes()).toBe('attrs');
	});
});

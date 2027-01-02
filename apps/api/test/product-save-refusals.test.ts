import { ForbiddenException, type HttpException } from '@nestjs/common';
import {
	type Category,
	Product,
	ProductMerchandisingWrite,
	ProductOptionGroup,
	ProductVariant,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import type { ProductRights } from '../src/catalog/product-rights';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { LanguageStore } from '../src/languages/language-store';
import { changeThrough } from './change-through';

/**
 * What a save of the catalogue refuses, and what else moves with it: prices and the live state for someone without the
 * right to them, a live product left without a price, an add-on template deleted meanwhile, and the notes a saved
 * category or set brings back.
 */

const both = { en: 'Silk saree', bn: 'সিল্ক শাড়ি' };
const product = (over: Record<string, unknown> = {}) =>
	Product.parse({
		id: 'prd_1',
		type: 'simple',
		sku: 'SAR-1',
		title: both,
		slug: 'silk-saree',
		basePriceINR: 4_000,
		status: 'live',
		lifecycle: { liveAt: '2026-10-01T06:00:00.000Z' },
		categoryIds: ['cat_silk'],
		hsnCode: '5007',
		...over,
	});
const variant = (id: string, over: Record<string, unknown> = {}) =>
	ProductVariant.parse({
		id,
		productId: 'prd_1',
		sku: id.toUpperCase(),
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: id }],
		optionSelectionHash: `size:${id}`,
		priceINR: 4_000,
		...over,
	});
/** One variant's row of the form, as the page sends back what it was given. */
const row = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	sku: id.toUpperCase(),
	mrpINR: null,
	sellingINR: 4_000,
	quantity: 0,
	available: true,
	weightGrams: null,
	lengthCm: null,
	widthCm: null,
	heightCm: null,
	barcode: null,
	hsnCode: null,
	...over,
});
const form = (over: Record<string, unknown> = {}) =>
	ProductMerchandisingWrite.parse({
		sku: 'SAR-1',
		status: 'live',
		featured: false,
		madeToOrder: false,
		estimatedDeliveryText: null,
		lowStockThreshold: null,
		pinnedBadges: [],
		hiddenBadges: [],
		addonPriceINR: null,
		shipping: { weightGrams: null, lengthCm: null, widthCm: null, heightCm: null },
		hsnCode: '5007',
		variants: [row('var_a')],
		...over,
	});
const content = (over: Record<string, unknown> = {}) => ({
	title: both,
	shortDescription: {},
	description: {},
	metaTitle: {},
	metaDescription: {},
	estimatedDeliveryText: {},
	categoryIds: ['cat_silk'],
	optionGroups: [],
	addonTemplateCode: null,
	imageMode: 'simple',
	gallery: [],
	compound: [],
	altOverrides: {},
	...over,
});

interface Shelf {
	product?: Product;
	variants?: ProductVariant[];
	/** The add-on templates that are still there. */
	templates?: string[];
	tags?: boolean;
	category?: Partial<Category> | null;
	/** The categories that are still there; every one by default. */
	categories?: string[];
	/** The values the colour attribute still has; without them no attributes are kept. */
	colours?: string[];
}

function shop(shelf: Shelf = {}) {
	let stored = shelf.product ?? product();
	const templates = new Set(shelf.templates ?? []);
	const save = vi.fn(async (saved: Product) => (stored = saved));
	const products = {
		findById: vi.fn(async (id: string) => (id === stored.id ? stored : null)),
		findBySlug: vi.fn(async (slug: string) => (slug === stored.slug ? stored : null)),
		list: vi.fn(async (_query: Record<string, unknown>) => ({ items: [], total: 0, page: 1, pageSize: 20 })),
		save,
		change: changeThrough(save),
	};
	const variants = {
		listForProduct: vi.fn(async () => shelf.variants ?? [variant('var_a')]),
		listForProducts: vi.fn(async () => shelf.variants ?? [variant('var_a')]),
		save: vi.fn(async (saved: ProductVariant) => saved),
	};
	const addons = {
		claim: vi.fn(async (code: string) => templates.has(code)),
		findByCode: vi.fn(async (code: string) => (templates.has(code) ? { code } : null)),
	};
	const tags = {
		hold: vi.fn(async (ids: readonly string[]) => [...ids]),
		idsNamed: vi.fn(async (_text: string) => ['ptag_puja']),
		changeOnProduct: vi.fn(async () => true),
	};
	const categories = {
		findById: async () => shelf.category ?? null,
		tree: async () => [],
		hold: vi.fn(async (ids: readonly string[]) => ids.filter((id) => shelf.categories?.includes(id) ?? true)),
	};
	const attributes = {
		hold: vi.fn(async (_codes: readonly string[]) => undefined),
		listAll: async () => [],
		listByCodes: vi.fn(async () => [
			{
				code: 'colour',
				label: { en: 'Shade' },
				terms: (shelf.colours ?? []).map((code) => ({ code, label: { en: `${code} now` } })),
			},
		]),
	};
	const hsnRates = { refuseUnratedSave: vi.fn(async (_before: object, _after: object) => undefined) };
	const sales = { changed: vi.fn(async () => undefined) };
	const search = { indexProducts: vi.fn(), removeProduct: vi.fn(async (_id: string) => undefined) };
	const none = null as never;
	const service = new CatalogService(
		products as never,
		categories as never,
		variants as never,
		{} as never,
		(shelf.templates ? addons : null) as never,
		none,
		none,
		none,
		none,
		none,
		none,
		search as never,
		none,
		(shelf.colours ? attributes : null) as never,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		none,
		hsnRates as never,
		(shelf.tags === false ? null : tags) as never,
		sales as never,
	);
	return { service, products, variants, addons, tags, categories, attributes, hsnRates, sales, search };
}
const refusal = (work: Promise<unknown>) =>
	work.then(
		() => null,
		(error: HttpException) => {
			const issue = (error.getResponse() as { issues?: { code: string; path: string; params?: unknown }[] })
				.issues?.[0];
			return { status: error.getStatus(), code: issue?.code, field: issue?.path, params: issue?.params };
		},
	);

describe('a product saved by someone without a right', () => {
	const editor: ProductRights = { price: false, publish: false };

	it('goes through while the prices and the live state come back as they were', async () => {
		const { service, products } = shop({ product: product({ addonPriceINR: 250 }) });
		expect(
			await refusal(service.updateMerchandising('prd_1', form({ addonPriceINR: 250 }), 'adm_1', editor)),
		).toBeNull();
		// A form that sends Show on shop as it is changes nothing either.
		const same = form({ addonPriceINR: 250, featured: true, showOnShop: true });
		expect(await refusal(service.updateMerchandising('prd_1', same, 'adm_1', editor))).toBeNull();
		expect(products.save.mock.lastCall?.[0]).toMatchObject({ featured: true, addonPriceINR: 250, status: 'live' });
	});

	it('never takes a product off the shop or hides it without the right to', async () => {
		const { service, products } = shop();
		const hold = { status: 403, code: 'product_publish_not_allowed', params: { permission: 'product.publish' } };
		const off = service.updateMerchandising('prd_1', form({ status: 'disabled' }), 'adm_1', editor);
		expect(await refusal(off)).toEqual({ ...hold, field: 'status' });
		const hidden = service.updateMerchandising('prd_1', form({ showOnShop: false }), 'adm_1', editor);
		expect(await refusal(hidden)).toEqual({ ...hold, field: 'showOnShop' });
		expect(products.save).not.toHaveBeenCalled();
		// With the right, both go through.
		const may = { price: false, publish: true };
		await service.updateMerchandising('prd_1', form({ showOnShop: false }), 'adm_1', may);
		await service.updateMerchandising('prd_1', form({ status: 'disabled' }), 'adm_1', may);
		expect(products.save.mock.lastCall?.[0]).toMatchObject({ status: 'disabled', showOnShop: false });
	});

	it('may finish a draft, which was never on the shop', async () => {
		const { service, products } = shop({ product: product({ status: 'draft', lifecycle: {} }) });
		await service.updateMerchandising('prd_1', form({ status: 'disabled' }), 'adm_1', editor);
		expect(products.save.mock.lastCall?.[0]).toMatchObject({ status: 'disabled' });
	});

	it('never changes the add-on price, an MRP or a selling price without Change prices', async () => {
		const rows = [variant('var_a', { priceINR: 5_000, compareAtPriceINR: 5_000, salePriceINR: 4_000 })];
		const { service, products, variants } = shop({ variants: rows });
		const save = (over: object) =>
			refusal(service.updateMerchandising('prd_1', form(over as never), 'adm_1', editor));
		const hold = { status: 403, code: 'product_price_not_allowed', params: { permission: 'product.price' } };
		expect(await save({ addonPriceINR: 300 })).toEqual({ ...hold, field: 'addonPriceINR' });
		// The MRP, the selling price, and the sale taken off by naming the MRP alone.
		for (const prices of [
			{ mrpINR: 5_500, sellingINR: 4_000 },
			{ mrpINR: 5_000, sellingINR: 3_900 },
			{ mrpINR: null, sellingINR: 5_000 },
		])
			expect(await save({ variants: [row('var_a', prices)] })).toEqual({ ...hold, field: 'variants' });
		expect(variants.save).not.toHaveBeenCalled();
		expect(products.save).not.toHaveBeenCalled();
		expect(await save({ variants: [row('var_a', { mrpINR: 5_000, sellingINR: 4_000 })] })).toBeNull();
	});
});

describe('a live product without a price', () => {
	const unpriced = [variant('var_a'), variant('var_b', { priceINR: 0 })];
	const asSent = [row('var_a'), row('var_b', { sellingINR: 0 })];

	it('is refused, naming the variants no bag would take', async () => {
		const { service, products } = shop({ variants: unpriced });
		expect(await refusal(service.updateMerchandising('prd_1', form({ variants: asSent }), 'adm_1'))).toEqual({
			status: 400,
			code: 'product_no_price',
			field: 'variants',
			params: { sku: 'VAR_B' },
		});
		expect(products.save).not.toHaveBeenCalled();
	});

	it('still saves for someone who can’t change prices, when the price was missing before', async () => {
		const { service, products } = shop({ variants: unpriced });
		const editor = { price: false, publish: true };
		expect(
			await refusal(service.updateMerchandising('prd_1', form({ variants: asSent }), 'adm_1', editor)),
		).toBeNull();
		expect(products.save).toHaveBeenCalledOnce();
	});
});

describe('what a save checks and holds', () => {
	it('checks the tax codes with the main category’s, before and after', async () => {
		const filed = shop({ category: { id: 'cat_silk', name: { en: 'Silk' }, slug: 'silk', hsnCode: '5007' } });
		await filed.service.updateMerchandising('prd_1', form({ hsnCode: null }), 'adm_1');
		const [before, after] = filed.hsnRates.refuseUnratedSave.mock.lastCall ?? [];
		expect(before).toMatchObject({ categoryHsn: '5007', product: { hsnCode: '5007' } });
		expect(after).toMatchObject({ categoryHsn: '5007', product: { hsnCode: null } });
		// Filed nowhere: there is no code to fall back on.
		const loose = shop({ product: product({ categoryIds: [] }) });
		await loose.service.updateMerchandising('prd_1', form(), 'adm_1');
		for (const side of loose.hsnRates.refuseUnratedSave.mock.lastCall ?? [])
			expect(side).toMatchObject({ categoryHsn: null });
	});

	it('refuses an add-on template deleted meanwhile, and leaves one the product already names', async () => {
		const named = (code: string) => form({ content: content({ addonTemplateCode: code }) });
		const gone = shop({ templates: ['blouse'] });
		expect(await refusal(gone.service.updateMerchandising('prd_1', named('petticoat'), 'adm_1'))).toMatchObject({
			status: 400,
			code: 'addon_template_missing',
			field: 'addonTemplateCode',
		});
		expect(gone.products.save).not.toHaveBeenCalled();
		await gone.service.updateMerchandising('prd_1', named('blouse'), 'adm_1');
		expect(gone.products.save.mock.lastCall?.[0]).toMatchObject({ addonTemplateCode: 'blouse' });
		const kept = shop({ product: product({ addonTemplateCode: 'petticoat' }), templates: [] });
		await kept.service.updateMerchandising('prd_1', named('petticoat'), 'adm_1');
		expect(kept.addons.claim).not.toHaveBeenCalled();
		expect(kept.products.save).toHaveBeenCalledOnce();
	});

	it('moves a product out of its category where no sets are kept', async () => {
		const { service, products } = shop();
		await service.updateMerchandising(
			'prd_1',
			form({ content: content({ categoryIds: ['cat_cotton'] }) }),
			'adm_1',
		);
		expect(products.save.mock.lastCall?.[0]).toMatchObject({ categoryIds: ['cat_cotton'] });
	});

	it('holds the categories it is newly filed in, each once, and refuses one that is gone', async () => {
		const into = (...categoryIds: string[]) => form({ content: content({ categoryIds }) });
		const { service, products, categories } = shop({ categories: ['cat_silk', 'cat_cotton'] });
		await service.updateMerchandising('prd_1', into('cat_silk'), 'adm_1');
		expect(categories.hold).not.toHaveBeenCalled();
		await service.updateMerchandising('prd_1', into('cat_silk', 'cat_cotton', 'cat_cotton'), 'adm_1');
		expect(categories.hold.mock.calls.map(([ids]) => ids)).toEqual([['cat_cotton']]);
		products.save.mockClear();
		await expect(service.updateMerchandising('prd_1', into('cat_silk', 'cat_gone'), 'adm_1')).rejects.toMatchObject(
			{ response: { issues: [{ path: 'categoryIds', code: 'product_category_missing' }] } },
		);
		expect(products.save).not.toHaveBeenCalled();
	});

	describe('with options', () => {
		const colours = (...codes: string[]): ProductOptionGroup[] => [
			ProductOptionGroup.parse({
				attributeCode: 'colour',
				label: { en: 'Colour' },
				semanticRole: 'filter_only',
				displayStyle: 'rectangle',
				terms: codes.map((code) => ({ code, label: { en: code } })),
			}),
		];
		const saved = (groups: ProductOptionGroup[]) => form({ content: content({ optionGroups: groups }) });
		const names = (row: Product | undefined) =>
			row?.optionGroups.map((group) => [group.label.en, ...group.terms.map((term) => term.label.en)]);

		it('asks nothing of the attributes when the form left the options alone', async () => {
			const { service, products, attributes } = shop({
				product: product({ optionGroups: colours('red') }),
				colours: ['red'],
			});
			await service.updateMerchandising('prd_1', saved(colours('red')), 'adm_1');
			expect(attributes.listByCodes).not.toHaveBeenCalled();
			expect(names(products.save.mock.lastCall?.[0])).toEqual([['Colour', 'red']]);
		});

		it('takes the names the attribute has now, and holds it only when the product offers something new of it', async () => {
			const { service, products, attributes } = shop({
				product: product({ optionGroups: colours('red', 'blue') }),
				colours: ['red', 'blue', 'green'],
			});
			await service.updateMerchandising('prd_1', saved(colours('blue')), 'adm_1');
			expect(names(products.save.mock.lastCall?.[0])).toEqual([['Shade', 'blue now']]);
			await service.updateMerchandising('prd_1', saved(colours('blue', 'green')), 'adm_1');
			expect(names(products.save.mock.lastCall?.[0])).toEqual([['Shade', 'blue now', 'green now']]);
			expect(attributes.hold.mock.calls.map(([codes]) => codes)).toEqual([[], ['colour']]);
		});

		it('refuses a value its attribute no longer has, by name, and saves nothing', async () => {
			const { service, products } = shop({ colours: ['red'] });
			expect(
				await refusal(service.updateMerchandising('prd_1', saved(colours('red', 'green')), 'adm_1')),
			).toEqual({
				status: 400,
				code: 'product_value_missing',
				field: 'optionGroups',
				params: { attribute: 'Shade', value: 'green' },
			});
			expect(products.save).not.toHaveBeenCalled();
		});

		it('gives a copy the names of now, each attribute held, and leaves out no value that is gone', async () => {
			const row = product({ optionGroups: colours('red', 'green') });
			const { service, attributes } = shop({ product: row, colours: ['red'] });
			expect(names({ ...row, optionGroups: await service.optionsToCopy(row) })).toEqual([
				['Shade', 'red now', 'green'],
			]);
			expect(attributes.hold.mock.calls.map(([codes]) => codes)).toEqual([['colour']]);
			// With no attributes kept, the copy has what the product has.
			expect(await shop().service.optionsToCopy(row)).toEqual(row.optionGroups);
		});
	});

	it('knows whether a template is still there; with no template store nothing is missing', async () => {
		const { service } = shop({ templates: ['blouse'] });
		expect(await service.hasAddonTemplate('blouse')).toBe(true);
		expect(await service.hasAddonTemplate('petticoat')).toBe(false);
		expect(await shop().service.hasAddonTemplate('petticoat')).toBe(true);
	});
});

describe('tags and prices beside a save', () => {
	it('changes no tag where tags are not kept', async () => {
		const { service, tags } = shop({ tags: false });
		await service.changeTags('prd_1', { putOn: ['ptag_puja'], takeOff: [] });
		expect(tags.changeOnProduct).not.toHaveBeenCalled();
	});

	it('reads the sale prices again before the moved products go to search', async () => {
		const { service, sales, search, products } = shop();
		products.list.mockResolvedValue({ items: [product()] as never[], total: 1, page: 1, pageSize: 1 });
		const order: string[] = [];
		sales.changed.mockImplementation(async () => void order.push('sale prices'));
		search.indexProducts.mockImplementation(async () => void order.push('search'));
		await service.pricesMoved(['prd_1']);
		expect(order).toEqual(['sale prices', 'search']);
	});

	it('finds products in the list by a tag’s name typed in the search box, and by the tag picked', async () => {
		const { service, products, tags } = shop();
		await service.adminList({ search: 'puja', page: 1, pageSize: 20 } as never);
		expect(tags.idsNamed).toHaveBeenCalledWith('puja');
		expect(products.list.mock.lastCall?.[0]).toMatchObject({ search: 'puja', searchTagIds: ['ptag_puja'] });
		await service.adminList({ tag: 'ptag_slow', page: 1, pageSize: 20 } as never);
		expect(products.list.mock.lastCall?.[0]).toMatchObject({ tagIds: ['ptag_slow'] });
		expect(products.list.mock.lastCall?.[0]).not.toHaveProperty('searchTagIds');
	});
});

describe('a set in the builder', () => {
	const kit = (over: Record<string, unknown> = {}) =>
		product({
			id: 'prd_set',
			slug: 'bridal-set',
			type: 'bundle',
			sku: 'BND-0001',
			shortDescription: both,
			description: both,
			seo: { title: both, description: both },
			media: { gallery: ['med_1'], compound: [], altOverrides: {} },
			...over,
		});
	const pricing = {
		methodId: 'bpm_pieces_added_up',
		params: {},
		rules: [],
		combine: 'all',
		capAtSeparately: false,
		roundTo: 'one',
	};
	const body = (over: Record<string, unknown> = {}) =>
		({
			levels: [],
			extras: [],
			pricing,
			saleWindow: null,
			styledPhoto: null,
			dearerReason: null,
			...over,
		}) as never;

	function builder(set: Product, bundle: Record<string, unknown> | null) {
		const catalog = {
			getProduct: async () => set,
			record: vi.fn(async () => undefined),
			syncSaved: vi.fn(async () => undefined),
			inTransaction: async (write: () => Promise<void>) => write(),
			askForSets: vi.fn(async () => undefined),
			followAddresses: vi.fn(async () => undefined),
			mainCategoryOf: async () => ({ hsnCode: '5007' }),
			hasAddonTemplate: vi.fn(async (_code: string) => false),
		};
		const save = vi.fn(async (saved: unknown) => saved);
		const products = { save, change: changeThrough(save) };
		const bundles = {
			findByProductId: async () => bundle,
			save: vi.fn(async (saved: unknown) => saved),
			putLive: vi.fn(async () => undefined),
		};
		const image = { derivatives: ['thumb', 'card', 'gallery'].map((role) => ({ role })), text: { alt: both } };
		const service = new ProductBuilderService(
			catalog as never,
			products as never,
			{ listForProduct: async () => [variant('var_a')] } as never,
			LanguageStore.fixed(['en', 'bn']),
			{ findById: async () => image } as never,
			bundles as never,
		);
		return { service, catalog, products, bundles };
	}

	it('goes on the shop beside a product that is live already, which is not written or recorded again', async () => {
		const { service, catalog, products, bundles } = builder(kit(), { id: 'bnd_1', status: 'draft' });
		expect(await service.goLive('bridal-set', 'adm_1')).toEqual({ live: true, gaps: [] });
		expect(bundles.putLive).toHaveBeenCalledWith('bnd_1', undefined);
		expect(catalog.askForSets).toHaveBeenCalledWith('prd_set');
		expect(products.save).not.toHaveBeenCalled();
		expect(catalog.record).not.toHaveBeenCalled();
	});

	it('does not go live while a value asks for measurements and its add-on template was deleted', async () => {
		const group = {
			attributeCode: 'stitching',
			label: both,
			semanticRole: 'variation_axis',
			displayStyle: 'rectangle',
			terms: [{ code: 'stitched', label: both, requiresMeasurements: true }],
		};
		const set = kit({ status: 'disabled', optionGroups: [group], addonTemplateCode: 'blouse' });
		const { service, catalog, products } = builder(set, null);
		expect(await service.goLive('bridal-set', 'adm_1')).toEqual({
			live: false,
			gaps: [{ field: 'addon_template', locale: null }],
		});
		expect(catalog.hasAddonTemplate).toHaveBeenCalledWith('blouse');
		expect(products.save).not.toHaveBeenCalled();
	});

	it('keeps its pricing for someone without Change prices, also the first pricing of a new set', async () => {
		const rights = { price: false, publish: true };
		const dearer = body({ pricing: { ...pricing, roundTo: 'ten' } });
		const stored = builder(kit(), { id: 'bnd_1', status: 'live', pricing });
		const hold = { status: 403, code: 'product_price_not_allowed', field: 'pricing' };
		expect(await refusal(stored.service.saveBundle('bridal-set', dearer, 'adm_1', rights))).toMatchObject(hold);
		const fresh = builder(kit(), null);
		expect(await refusal(fresh.service.saveBundle('bridal-set', body(), 'adm_1', rights))).toMatchObject(hold);
		expect(stored.bundles.save).not.toHaveBeenCalled();
		expect(fresh.bundles.save).not.toHaveBeenCalled();
		// The pricing as stored may come back with any other change; and with the right it may change.
		expect(await refusal(stored.service.saveBundle('bridal-set', body(), 'adm_1', rights))).toBeNull();
		const may = { price: true, publish: false };
		expect(await refusal(stored.service.saveBundle('bridal-set', dearer, 'adm_1', may))).toBeNull();
		expect(stored.bundles.save).toHaveBeenCalledTimes(2);
	});
});

describe('categories and attributes', () => {
	const category = {
		id: 'cat_silk',
		name: both,
		slug: 'silk',
		parentId: null,
		path: ['cat_silk'],
		ancestors: [],
		depth: 0,
		isBannerCollection: false,
		displayOrder: 0,
		description: {},
	};
	const placement = {
		id: 'plc_1',
		categoryId: 'cat_silk',
		parentCategoryId: null,
		pathCategoryIds: ['cat_silk'],
		pathSlugs: ['silk'],
		pathLabel: 'Silk',
		depth: 0,
		isCanonical: true,
		displayOrder: 0,
		status: 'live',
	};
	const write = (over: Record<string, unknown> = {}) =>
		({
			name: both,
			description: {},
			seoTitle: {},
			seoDescription: {},
			slug: 'silk',
			parentId: null,
			alsoUnder: [],
			expectedUpdatedAt: null,
			...over,
		}) as never;
	const attribute = (code: string) =>
		({
			expectedUpdatedAt: null,
			code,
			label: both,
			defaultRole: 'filter_only',
			defaultDisplayStyle: 'rectangle',
			valueType: 'term',
			terms: [],
		}) as never;

	function taxonomy(note: object | null = null) {
		const attributes = {
			findByCode: vi.fn(async (code: string) => (code === 'color' ? { id: 'attr_color', terms: [] } : null)),
			save: vi.fn(async (saved: unknown) => saved),
		};
		const hsnRates = { categoryNote: vi.fn(async (_category: object) => note) };
		const service = new TaxonomyService(
			{
				inTransaction: async (work: () => Promise<unknown>) => work(),
				record: async () => undefined,
				askForSearch: async () => undefined,
				searchNow: async () => undefined,
				pricesMoved: async () => undefined,
				keepLeftBehindSwatches: async () => [],
				sendMediaJobs: async () => undefined,
				followAddresses: async () => undefined,
			} as never,
			{
				findById: async () => category,
				findBySlug: async () => category,
				tree: async () => [category],
				hold: async () => undefined,
				savePlaces: async () => undefined,
				save: async (saved: unknown) => saved,
			} as never,
			{
				findCanonical: async () => placement,
				listForCategory: async () => [placement],
				listSubtree: async () => [placement],
				findById: async () => placement,
				save: async (saved: unknown) => saved,
			} as never,
			attributes as never,
			{
				list: async () => ({ items: [], total: 0 }),
				listByMainCategory: async () => [],
				valuesOffered: async () => [],
			} as never,
			{ ask: async () => undefined, next: async () => null } as never,
			{} as never,
			null,
			null,
			hsnRates as never,
		);
		return { service, attributes, hsnRates };
	}

	it('says after a category’s save that its code has no GST rate, and nothing when it has one', async () => {
		const note = { hsn: '9403', products: 4, live: 3 };
		const unrated = taxonomy(note);
		expect(await unrated.service.saveCategory('cat_silk', write({ hsnCode: '9403' }), 'adm_1')).toEqual({
			id: 'cat_silk',
			hsnWithoutRate: note,
		});
		expect(unrated.hsnRates.categoryNote).toHaveBeenCalledWith(expect.objectContaining({ hsnCode: '9403' }));
		const rated = taxonomy();
		expect(await rated.service.saveCategory('cat_silk', write({ hsnCode: '5007' }), 'adm_1')).toEqual({
			id: 'cat_silk',
		});
	});

	it('asks for Add attributes for a new one and Edit attributes for one that is stored', async () => {
		const { service, attributes } = taxonomy();
		const add = ['attribute.create'];
		const edit = ['attribute.edit'];
		await expect(service.saveAttribute(attribute('fabric'), 'adm_1', edit)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		await expect(service.saveAttribute(attribute('color'), 'adm_1', add)).rejects.toBeInstanceOf(
			ForbiddenException,
		);
		expect(attributes.save).not.toHaveBeenCalled();
		expect(await service.saveAttribute(attribute('fabric'), 'adm_1', add)).toMatchObject({ id: 'attr_fabric' });
		expect(await service.saveAttribute(attribute('color'), 'adm_1', edit)).toMatchObject({ id: 'attr_color' });
	});
});

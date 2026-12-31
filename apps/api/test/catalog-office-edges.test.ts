import { ForbiddenException } from '@nestjs/common';
import { BundleDetailsWrite, Product, ProductBundle, ProductVariant } from '@saha-textile/contracts';
import { SEEDED_PRICE_METHODS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { BundleAdminService } from '../src/catalog/bundles/bundle-admin.service';
import { BundleReader } from '../src/catalog/bundles/bundle-reader';
import { CatalogPublicService } from '../src/catalog/catalog-public.service';
import { stockFor } from '../src/catalog/catalog-read-model';
import { ContentService } from '../src/catalog/content.service';
import { tagsAfter } from '../src/catalog/product-content';
import { priceNotAllowed, productRightsOf, publishNotAllowed } from '../src/catalog/product-rights';
import { returnableNow } from '../src/catalog/returnable-now';
import { hsnRateTemplates } from './hsn-rates-memory';
import { changeThrough } from './change-through';

const product = (over: Record<string, unknown> = {}) =>
	Product.parse({
		id: 'prd_1',
		type: 'simple',
		sku: 'S-1',
		slug: 'red-saree',
		title: { en: 'Red saree' },
		basePriceINR: 1000,
		status: 'live',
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
		isBaseVariant: false,
		priceINR: 1000,
		stock: { quantity: 5 },
		...over,
	});

describe('who may save a question and answer', () => {
	const entry = { id: 'faq_1', scope: 'global', categoryIds: [], status: 'live' } as never;
	const content = (stored: boolean) => {
		const faqs = { findById: vi.fn(async () => (stored ? entry : null)), save: vi.fn(async (row: unknown) => row) };
		return { faqs, service: new ContentService({} as never, faqs as never) };
	};

	it('a new one needs Add, a stored one needs Edit, whichever of the two the route let through', async () => {
		const added = content(false);
		await expect(added.service.saveFaq(entry, 'adm', ['faq.edit'])).rejects.toBeInstanceOf(ForbiddenException);
		await expect(added.service.saveFaq(entry, 'adm', ['faq.create'])).resolves.toBe(entry);
		const changed = content(true);
		await expect(changed.service.saveFaq(entry, 'adm', ['faq.create'])).rejects.toBeInstanceOf(ForbiddenException);
		await expect(changed.service.saveFaq(entry, 'adm', ['faq.edit'])).resolves.toBe(entry);
		expect([added.faqs.save, changed.faqs.save].map((save) => save.mock.calls.length)).toEqual([1, 1]);
	});
});

describe('the two rights a product save is judged on', () => {
	it('come from the person’s permissions; nobody signed in has neither', () => {
		expect(productRightsOf({ permissions: ['product.price'] })).toEqual({ price: true, publish: false });
		expect(productRightsOf({ permissions: ['product.publish'] })).toEqual({ price: false, publish: true });
		expect(productRightsOf(undefined)).toEqual({ price: false, publish: false });
	});

	it('a refusal names the field and the permission it needs', () => {
		expect(priceNotAllowed('basePriceINR').getResponse()).toMatchObject({
			issues: [
				{ code: 'product_price_not_allowed', path: 'basePriceINR', params: { permission: 'product.price' } },
			],
		});
		expect(publishNotAllowed('showOnShop').getResponse()).toMatchObject({
			issues: [
				{ code: 'product_publish_not_allowed', path: 'showOnShop', params: { permission: 'product.publish' } },
			],
		});
	});
});

describe('whether a product may be returned', () => {
	it('reads its main category only when the product follows it', async () => {
		const categories = { findById: vi.fn(async () => ({ returnable: false }) as never) };
		expect(await returnableNow({ returnable: true, categoryIds: ['cat_1'] }, categories)).toBe(true);
		expect(categories.findById).not.toHaveBeenCalled();
		expect(await returnableNow({ returnable: null, categoryIds: ['cat_1'] }, categories)).toBe(false);
	});
});

describe('a product’s tags after a save', () => {
	it('lose the ones taken off, gain the ones put on once, and stay as they are without a change', () => {
		expect(tagsAfter(['a', 'b'], { takeOff: ['a'], putOn: ['b', 'c'] })).toEqual(['b', 'c']);
		expect(tagsAfter(['a', 'b'], undefined)).toEqual(['a', 'b']);
	});
});

describe('stock for a shopper with an unpaid order', () => {
	const kept = (variationId: string | null, quantity: number) => ({ productId: 'prd_1', variationId, quantity });

	it('frees their own kept pieces, on the row each was kept on, never below nothing kept', () => {
		const rows = [
			variant('var_s', { stock: { quantity: 5, reserved: 3 } }),
			variant('var_m', { stock: { quantity: 5, reserved: 1 } }),
			variant('var_l', { stock: { quantity: 5, reserved: 2 } }),
		];
		// A piece kept with no variation belongs to the base row; with no row marked so, to the first one.
		const read = stockFor(rows, { kept: [kept(null, 2), kept('var_m', 4)] });
		expect(read.map((row) => row.stock.reserved)).toEqual([1, 0, 2]);
		expect(read[2]).toBe(rows[2]);
	});

	it('reads a row that keeps nothing as keeping nothing', () => {
		const row = variant('var_s', { isBaseVariant: true });
		const { reserved: _reserved, ...stock } = row.stock;
		const [read] = stockFor([{ ...row, stock } as ProductVariant], { kept: [kept(null, 1)] });
		expect(read?.stock.reserved).toBe(0);
	});
});

describe('an add-on made to measure whose measurement template is gone', () => {
	const term = (code: string, over: Record<string, unknown> = {}) => ({
		code,
		label: { en: code },
		isBase: false,
		...over,
	});
	const group = (attributeCode: string, over: Record<string, unknown>) => ({
		attributeCode,
		label: { en: attributeCode },
		displayStyle: 'rectangle',
		...over,
	});
	const page = (row: Product) => {
		const products = { findBySlug: vi.fn(async () => row), findById: vi.fn(async () => row) };
		const variants = { listForProduct: vi.fn(async () => []), listForProducts: vi.fn(async () => []) };
		const templates = { findByCode: vi.fn(async () => null) };
		return new CatalogPublicService(
			products as never,
			variants as never,
			undefined,
			undefined,
			undefined,
			undefined,
			templates as never,
		).page('red-saree');
	};

	it('keeps the sizes, drops a group with nothing else to pick, and starts on nothing when its first pick went', async () => {
		const { optionGroups } = await page(
			product({
				addonTemplateCode: 'blouse',
				optionGroups: [
					group('size', {
						semanticRole: 'variation_axis',
						defaultTermCode: 's',
						terms: [term('s', { isBase: true })],
					}),
					group('stitch', {
						semanticRole: 'named_add_on',
						defaultTermCode: 'plain',
						terms: [term('plain', { requiresMeasurements: true, isBase: true }), term('ready')],
					}),
					group('lining', {
						semanticRole: 'named_add_on',
						defaultTermCode: 'full',
						terms: [term('full', { requiresMeasurements: true, isBase: true })],
					}),
				],
			}),
		);
		expect(optionGroups.map((row) => [row.code, row.defaultTermCode, row.terms.map((t) => t.code)])).toEqual([
			['size', 's', ['s']],
			['stitch', null, ['ready']],
		]);
	});

	it('shows no amount for one that never had a template or a price of its own', async () => {
		const { optionGroups, measurements } = await page(
			product({
				optionGroups: [
					group('stitch', {
						semanticRole: 'named_add_on',
						defaultTermCode: 'plain',
						terms: [term('plain', { requiresMeasurements: true, isBase: true })],
					}),
				],
			}),
		);
		expect(measurements).toBeNull();
		expect(optionGroups[0]?.terms[0]?.priceDeltaINR).toBeNull();
	});
});

describe('a set whose piece has no HSN of its own', () => {
	const set = product({ id: 'prd_set', type: 'bundle', sku: 'BND-1', slug: 'wedding-set', title: { en: 'Set' } });
	const piece = product({ id: 'prd_piece', sku: 'S-2', slug: 'blue-saree', categoryIds: ['cat_sarees'] });
	const build = (hsnCode: string | null) => {
		const fixed = SEEDED_PRICE_METHODS.find((seed) => seed.code === 'fixed_price');
		const method = { ...fixed, id: 'bpm_1', seeded: true, version: 1 };
		const rows = [set, piece];
		const products = {
			findById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
			save: vi.fn(async (row: Product) => row),
		};
		const variants = {
			listForProduct: vi.fn(async (id: string) => [
				variant('var_1', { productId: id, isBaseVariant: true, priceINR: 3000 }),
			]),
			listForProducts: vi.fn(async (ids: string[]) =>
				ids.map((id) => variant(`var_${id}`, { productId: id, isBaseVariant: true, priceINR: 3000 })),
			),
		};
		const methods = { list: vi.fn(async () => [method]), findById: vi.fn(async () => method) };
		const bundle = ProductBundle.parse({
			id: 'bnd_1',
			productId: set.id,
			levels: [
				{
					code: 'saree',
					label: { en: 'Saree' },
					take: 1,
					source: { kind: 'items' },
					items: [{ productId: piece.id, variantId: null, quantity: 1, priceInSetINR: null }],
					priceMode: 'difference',
				},
			],
			pricing: { methodId: 'bpm_1', params: { setPrice: 2000 } },
		});
		const catalog = {
			getProduct: vi.fn(async () => set),
			mainCategoryOf: vi.fn(async () => (hsnCode ? { hsnCode } : null)),
			productFaq: vi.fn(async () => []),
			thumbnailsFor: vi.fn(async () => new Map()),
			saveProductFaq: vi.fn(async () => undefined),
			syncSaved: vi.fn(async () => undefined),
			inTransaction: vi.fn(async (work: () => Promise<void>) => work()),
			holdNewCategories: vi.fn(async () => [] as string[]),
			changeProduct: changeThrough(products.save),
			changeTags: vi.fn(async () => undefined),
			askForSets: vi.fn(async () => undefined),
			record: vi.fn(async () => undefined),
		};
		const service = new BundleAdminService(
			catalog as never,
			products as never,
			{ findByProductId: vi.fn(async () => bundle), countUsingMethod: vi.fn(async () => 1) } as never,
			methods as never,
			new BundleReader(products as never, variants as never, methods as never, null),
			hsnRateTemplates,
			null,
		);
		return { service, catalog, products };
	};

	it('takes its main category’s, so a garment whose GST rate the set price changes is named; with none, nothing is', async () => {
		const codesOf = async (built: ReturnType<typeof build>) =>
			(await built.service.view('wedding-set')).checks.map((check) => check.code);
		const garment = build('6204');
		expect(await codesOf(garment)).toEqual(['garment_band', 'all_good']);
		expect(garment.catalog.mainCategoryOf).toHaveBeenCalledWith(piece);
		expect(await codesOf(build(null))).toEqual(['all_good']);
	});

	it('saves its Details with tags left as they were when the form says nothing of them', async () => {
		const { service, catalog, products } = build('6204');
		const details = {
			title: { en: 'Set' },
			shortDescription: {},
			description: {},
			categoryIds: [],
			seo: { title: {}, description: {} },
			faqEnabled: false,
			featured: false,
			showOnShop: true,
			lowStockThreshold: null,
		};
		await service.saveDetails('wedding-set', BundleDetailsWrite.parse(details), 'adm');
		expect(catalog.changeTags).not.toHaveBeenCalled();
		await service.saveDetails(
			'wedding-set',
			BundleDetailsWrite.parse({ ...details, tagChange: { putOn: ['ptag_puja'], takeOff: [] } }),
			'adm',
		);
		expect(catalog.changeTags).toHaveBeenCalledWith('prd_set', { putOn: ['ptag_puja'], takeOff: [] });
		expect(products.save.mock.calls.map(([row]) => row.tags)).toEqual([[], ['ptag_puja']]);
	});
});

import { BadRequestException } from '@nestjs/common';
import { Product, ProductMerchandisingWrite, ProductVariant, type SeoRedirect } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import { CatalogService } from '../src/catalog/catalog.service';
import { ZodValidationPipe } from '../src/common/zod-validation.pipe';
import { changeThrough } from './change-through';

type Variant = z.output<typeof ProductVariant>;
type ProductRow = z.output<typeof Product>;

function product(overrides: Partial<z.input<typeof Product>> = {}): ProductRow {
	return Product.parse({
		id: 'prd_kurti',
		type: 'variable',
		sku: 'KPS',
		title: { en: 'Kurti Palazzo Set' },
		slug: 'kurti-palazzo-set',
		basePriceINR: 2400,
		status: 'live',
		lifecycle: { liveAt: '2026-10-01T00:00:00.000Z' },
		...overrides,
	});
}

function variant(id: string, sku: string): Variant {
	return ProductVariant.parse({
		id,
		productId: 'prd_kurti',
		sku,
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: id }],
		optionSelectionHash: `size:${id}`,
		priceINR: 2400,
		stock: { quantity: 3 },
	});
}

function harness(start: ProductRow = product(), faqs: unknown = null) {
	let saved = start;
	const variants = new Map([
		['var_s', variant('var_s', 'KPS-1')],
		['var_m', variant('var_m', 'KPS-2')],
	]);
	const redirects: SeoRedirect[] = [];
	const products = {
		findById: async (id: string) => (id === saved.id ? saved : null),
		findBySlug: async (slug: string, audience?: string) => {
			if (slug === saved.slug) return saved;
			if (slug === 'live-saree') return product({ id: 'prd_live', slug: 'live-saree' });
			if (slug === 'draft-saree' && audience !== 'public')
				return product({ id: 'prd_draft', slug, status: 'draft' });
			return null;
		},
		change: changeThrough((row: ProductRow) => (saved = row)),
		followReplacements: async () => undefined,
	};
	const variantRepo = {
		listForProduct: async () => [...variants.values()],
		save: async (row: Variant) => {
			variants.set(row.id, row);
			return row;
		},
	};
	const redirectRepo = {
		save: async (row: SeoRedirect) => (redirects.push(row), row),
		findBySource: async () => null,
		list: async () => redirects,
	};
	const none = undefined as never;
	const catalog = new CatalogService(
		products as never,
		{ findById: async () => null, hold: async (ids: string[]) => ids } as never,
		variantRepo as never,
		redirectRepo as never,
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
		none,
		faqs as never,
	);
	return { catalog, variants, redirects, current: () => saved };
}

function form(overrides: Partial<ProductMerchandisingWrite> = {}): ProductMerchandisingWrite {
	return ProductMerchandisingWrite.parse({
		sku: 'KPS',
		status: 'live',
		featured: false,
		madeToOrder: false,
		estimatedDeliveryText: null,
		lowStockThreshold: null,
		pinnedBadges: [],
		hiddenBadges: [],
		addonPriceINR: null,
		shipping: { weightGrams: 450, lengthCm: null, widthCm: null, heightCm: null },
		hsnCode: '5007',
		variants: [
			{ ...row('var_s', 'KPS-1'), mrpINR: 2400, sellingINR: 2000 },
			{ ...row('var_m', 'KPS-2'), mrpINR: null, sellingINR: 2600 },
		],
		...overrides,
	});
}

function row(id: string, sku: string) {
	return {
		id,
		sku,
		quantity: 5,
		available: true,
		weightGrams: null,
		lengthCm: null,
		widthCm: null,
		heightCm: null,
		barcode: null,
		hsnCode: null,
	};
}

describe('admin product save', () => {
	it("stores each variant's own picture with its version, keeps it when a save omits it, clears it on null", async () => {
		const { catalog, variants } = harness();
		const picked = { assetId: 'med_red', versionId: 'product.white' };
		await catalog.updateMerchandising(
			'prd_kurti',
			form({
				variants: [
					{ ...row('var_s', 'KPS-1'), mrpINR: null, sellingINR: 2400, image: picked },
					{ ...row('var_m', 'KPS-2'), mrpINR: null, sellingINR: 2400 },
				],
			}),
		);
		expect(variants.get('var_s')?.media).toEqual({ primaryAssetId: 'med_red', primaryVersionId: 'product.white' });
		expect(variants.get('var_m')?.media).toBeUndefined();
		await catalog.updateMerchandising('prd_kurti', form());
		expect(variants.get('var_s')?.media).toEqual({ primaryAssetId: 'med_red', primaryVersionId: 'product.white' });
		await catalog.updateMerchandising(
			'prd_kurti',
			form({ variants: [{ ...row('var_s', 'KPS-1'), mrpINR: null, sellingINR: 2400, image: null }] }),
		);
		expect(variants.get('var_s')?.media).toEqual({ primaryAssetId: null, primaryVersionId: null });
	});

	it('writes every variant, with the MRP and the selling price it was given', async () => {
		const { catalog, variants, current } = harness();
		await catalog.updateMerchandising('prd_kurti', form());
		expect(variants.get('var_s')).toMatchObject({ priceINR: 2400, compareAtPriceINR: 2400, salePriceINR: 2000 });
		expect(variants.get('var_m')).toMatchObject({ priceINR: 2600, compareAtPriceINR: null, salePriceINR: null });
		expect(current()).toMatchObject({ basePriceINR: 2000, onSale: true, hsnCode: '5007' });
		expect(current().shippingDefaults.weightGrams).toBe(450);
	});

	it('saves the language-bound content with the form, and rows for new option values', async () => {
		const { catalog, variants, current } = harness();
		const axis = {
			attributeCode: 'color',
			label: { en: 'Colour', bn: 'রং' },
			semanticRole: 'variation_axis',
			displayStyle: 'rectangle',
			requiredSelection: false,
			defaultTermCode: null,
			terms: [
				{
					code: 'red',
					label: { en: 'Red', bn: 'লাল' },
					isBase: false,
					addonTemplateIds: [],
					requiresMeasurements: false,
					sortOrder: 0,
				},
			],
		};
		await catalog.updateMerchandising('prd_kurti', {
			...form(),
			content: {
				title: { en: 'Kurti', bn: 'Kurti' },
				shortDescription: { bn: 'Court' },
				description: {},
				metaTitle: {},
				metaDescription: {},
				estimatedDeliveryText: {},
				categoryIds: ['c'],
				optionGroups: [axis],
				addonTemplateCode: null,
				imageMode: 'simple',
				gallery: [],
				compound: [],
				altOverrides: {},
			},
		} as never);
		expect(current().shortDescription).toEqual({ bn: 'Court' });
		expect([...variants.values()].some((row) => row.optionSelectionHash === 'color:red')).toBe(true);
	});

	it('saves the FAQ tab as product questions in order, dropping blanks and removed ones', async () => {
		const stored = [
			{ id: 'faq_old', productIds: ['prd_kurti'], question: { en: 'Old?' }, answer: { en: 'Yes' } },
			{ id: 'faq_shared', productIds: ['prd_kurti', 'prd_other'], question: { en: 'S?' }, answer: { en: 'S' } },
			{ id: 'faq_keep', productIds: ['prd_kurti'], question: { en: 'Keep?' }, answer: { en: 'Yes' } },
		];
		const faqs = {
			listForProduct: vi.fn(async () => stored),
			save: vi.fn(async (entry: unknown) => entry),
			deleteById: vi.fn(async () => {}),
		};
		const { catalog, current } = harness(product(), faqs);
		const base = {
			title: { en: 'Kurti' },
			shortDescription: {},
			description: {},
			metaTitle: {},
			metaDescription: {},
			categoryIds: ['c'],
			optionGroups: [],
			addonTemplateCode: null,
			imageMode: 'simple',
			gallery: [],
			compound: [],
			altOverrides: {},
		};
		await catalog.updateMerchandising('prd_kurti', {
			...form(),
			content: {
				...base,
				estimatedDeliveryText: {},
				faqEnabled: true,
				faq: [
					{ id: 'faq_keep', question: { en: ' Keep? ', bn: 'রাখবেন?' }, answer: { en: 'Yes', bn: 'হ্যাঁ' } },
					{ question: { en: '' }, answer: { bn: '  ' } },
					{ id: 'faq_stranger', question: { en: 'New?' }, answer: { en: 'Yes' } },
				],
			},
		} as never);
		expect(current().faqEnabled).toBe(true);
		expect(faqs.save).toHaveBeenCalledTimes(2);
		expect(faqs.save).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				id: 'faq_keep',
				question: { en: 'Keep?', bn: 'রাখবেন?' },
				scope: 'product',
				productIds: ['prd_kurti'],
				displayOrder: 0,
				status: 'live',
			}),
		);
		const fresh = faqs.save.mock.calls[1]?.[0] as { id: string; displayOrder: number };
		expect(fresh.id).toMatch(/^faq_/);
		expect(fresh.id).not.toBe('faq_stranger');
		expect(fresh.displayOrder).toBe(1);
		expect(faqs.deleteById).toHaveBeenCalledTimes(1);
		expect(faqs.deleteById).toHaveBeenCalledWith('faq_old');
	});

	it('saves the product videos in admin order, and leaves them alone when the form sends none', async () => {
		const long = {
			videoId: 'QRP0xuczTUo',
			title: 'EP693',
			thumbnailUrl: 'u',
			kind: 'video',
			durationSeconds: 1521,
		};
		const short = {
			videoId: 'YfNsUapqTqE',
			title: 'EP679 S6D',
			thumbnailUrl: 'u',
			kind: 'short',
			durationSeconds: 48,
		};
		const { catalog, current } = harness();
		await catalog.updateMerchandising('prd_kurti', form({ videos: [short, long] as never }));
		expect(current().videos.map((video) => video.videoId)).toEqual(['YfNsUapqTqE', 'QRP0xuczTUo']);
		await catalog.updateMerchandising('prd_kurti', form());
		expect(current().videos).toHaveLength(2);
		await catalog.updateMerchandising('prd_kurti', form({ videos: [] }));
		expect(current().videos).toEqual([]);
	});

	it('refuses a sixth video and the same video twice', () => {
		const pipe = new ZodValidationPipe(ProductMerchandisingWrite);
		const video = (id: string) => ({
			videoId: id,
			title: 't',
			thumbnailUrl: 'u',
			kind: 'video',
			durationSeconds: 60,
		});
		const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee', 'fffffffffff'];
		expect(() => pipe.transform({ ...form(), videos: ids.map(video) })).toThrow(BadRequestException);
		expect(() => pipe.transform({ ...form(), videos: [video(ids[0]!), video(ids[0]!)] })).toThrow(
			BadRequestException,
		);
		expect(pipe.transform({ ...form(), videos: ids.slice(0, 5).map(video) })).toBeTruthy();
	});

	it('rejects a selling price above the MRP before it reaches the service', () => {
		const pipe = new ZodValidationPipe(ProductMerchandisingWrite);
		const body = { ...form(), variants: [{ ...row('var_s', 'KPS-1'), mrpINR: 2000, sellingINR: 2400 }] };
		expect(() => pipe.transform(body)).toThrow(BadRequestException);
	});

	it('requires a live product and a lead time for made to order', () => {
		const pipe = new ZodValidationPipe(ProductMerchandisingWrite);
		expect(() => pipe.transform({ ...form(), madeToOrder: true })).toThrow(BadRequestException);
		expect(() =>
			pipe.transform({ ...form(), status: 'disabled', madeToOrder: true, estimatedDeliveryText: '3 weeks' }),
		).toThrow(BadRequestException);
		expect(pipe.transform({ ...form(), madeToOrder: true, estimatedDeliveryText: '3 weeks' })).toMatchObject({
			madeToOrder: true,
		});
	});

	it('keeps a published SKU and a published variant SKU', async () => {
		const { catalog } = harness();
		await expect(catalog.updateMerchandising('prd_kurti', form({ sku: 'KPS-NEW' }))).rejects.toMatchObject({
			response: { issues: [{ code: 'published_sku_kept' }] },
		});
		const renamed = form();
		renamed.variants[0] = { ...renamed.variants[0]!, sku: 'KPS-9' };
		await expect(catalog.updateMerchandising('prd_kurti', renamed)).rejects.toMatchObject({
			response: { issues: [{ code: 'published_sku_kept' }] },
		});
	});

	it('lets a never-published draft change its SKU and stamps the first publish', async () => {
		const { catalog, current } = harness(product({ status: 'draft', lifecycle: { liveAt: null } }));
		await catalog.updateMerchandising('prd_kurti', form({ sku: 'KPS-RENAMED', status: 'disabled' }));
		expect(current().sku).toBe('KPS-RENAMED');
		await expect(catalog.updateMerchandising('prd_kurti', form({ sku: 'KPS-RENAMED' }))).rejects.toMatchObject({
			response: { issues: [{ code: 'product_use_go_live' }] },
		});
	});

	it('disables without discontinuing, and refuses a variant that is not the product’s', async () => {
		const { catalog, current } = harness();
		await catalog.updateMerchandising('prd_kurti', form({ status: 'disabled' }));
		expect(current().status).toBe('disabled');
		expect(current().lifecycle.disabledAt).not.toBeNull();
		const stranger = form();
		stranger.variants[1] = { ...stranger.variants[1]!, id: 'var_other' };
		await expect(catalog.updateMerchandising('prd_kurti', stranger)).rejects.toBeInstanceOf(BadRequestException);
	});

	it('discontinues to a live replacement only', async () => {
		const { catalog, redirects, current } = harness();
		await expect(catalog.discontinue('prd_kurti', '/product/draft-saree')).rejects.toMatchObject({
			response: { issues: [{ code: 'replacement_not_live' }] },
		});
		await expect(catalog.discontinue('prd_kurti', '/product/kurti-palazzo-set')).rejects.toMatchObject({
			response: { issues: [{ code: 'replacement_not_live' }] },
		});
		await catalog.discontinue('prd_kurti', '/product/live-saree');
		expect(redirects[0]).toMatchObject({ statusCode: 301, targetPath: '/product/live-saree' });
		expect(current().replacementTarget).toEqual({ kind: 'product', path: '/product/live-saree' });
		await expect(catalog.updateMerchandising('prd_kurti', form())).rejects.toMatchObject({
			response: { issues: [{ code: 'product_discontinued' }] },
		});
	});

	it('fixes Sold by once the product has stock, and asks a metre product for its cut and weight (P11, A01)', async () => {
		const { catalog, variants, current } = harness();
		await expect(catalog.updateMerchandising('prd_kurti', form({ soldBy: 'metre' }))).rejects.toMatchObject({
			response: { issues: [{ code: 'sold_by_fixed' }] },
		});
		for (const [id, row] of variants) variants.set(id, { ...row, stock: { ...row.stock, quantity: 0 } });
		await expect(catalog.updateMerchandising('prd_kurti', form({ soldBy: 'metre' }))).rejects.toMatchObject({
			response: { issues: [{ code: 'metre_fields_needed' }] },
		});
		await catalog.updateMerchandising(
			'prd_kurti',
			form({
				soldBy: 'metre',
				metre: {
					shortestCutTenths: 10,
					quickLengths: [{ tenths: 25, label: { en: 'suit', bn: 'সুট' } }],
					widthInches: 44,
					weightPerMetreGrams: 85,
				},
			}),
		);
		expect(current()).toMatchObject({
			soldBy: 'metre',
			shortestCutTenths: 10,
			widthInches: 44,
			weightPerMetreGrams: 85,
			quickLengths: [{ tenths: 25, label: { en: 'suit', bn: 'সুট' } }],
		});
		// Left out, Sold by and the metre fields stay as saved.
		await catalog.updateMerchandising('prd_kurti', form());
		expect(current()).toMatchObject({ soldBy: 'metre', shortestCutTenths: 10 });
	});

	it('keeps returnability following the category until it is set, and back again with null', async () => {
		const { catalog, current } = harness();
		await catalog.updateMerchandising('prd_kurti', form());
		expect(current().returnable).toBeNull();
		await catalog.updateMerchandising('prd_kurti', form({ returnable: false }));
		expect(current().returnable).toBe(false);
		await catalog.updateMerchandising('prd_kurti', form());
		expect(current().returnable).toBe(false);
		await catalog.updateMerchandising('prd_kurti', form({ returnable: null }));
		expect(current().returnable).toBeNull();
	});

	it('saves the product’s own shipping charges and Free shipping switch, and keeps them when a save leaves them out', async () => {
		const { catalog, current } = harness();
		await catalog.updateMerchandising('prd_kurti', form());
		expect(current().shippingCharges).toBeUndefined();
		const charges = { domesticINR: null, internationalFirstINR: 3500, internationalFurtherINR: null };
		await catalog.updateMerchandising('prd_kurti', form({ shippingCharges: charges, freeShipping: true }));
		expect(current()).toMatchObject({ shippingCharges: charges, freeShipping: true });
		await catalog.updateMerchandising('prd_kurti', form());
		expect(current()).toMatchObject({ shippingCharges: charges, freeShipping: true });
		await catalog.updateMerchandising('prd_kurti', form({ freeShipping: false }));
		expect(current().freeShipping).toBe(false);
		expect(() =>
			new ZodValidationPipe(ProductMerchandisingWrite).transform({
				...form(),
				shippingCharges: { ...charges, domesticINR: -1 },
			}),
		).toThrow(BadRequestException);
	});

	it('refuses an HSN that is not 4, 6 or 8 digits, on the product and on a variant (F02C)', async () => {
		const pipe = new ZodValidationPipe(ProductMerchandisingWrite);
		const body = form();
		expect(() => pipe.transform({ ...body, hsnCode: '54' })).toThrow(BadRequestException);
		expect(() => pipe.transform({ ...body, hsnCode: '50071' })).toThrow(BadRequestException);
		expect(() =>
			pipe.transform({ ...body, variants: [{ ...body.variants[0], hsnCode: 'ABCD' }, body.variants[1]] }),
		).toThrow(BadRequestException);
		expect(pipe.transform({ ...body, hsnCode: '52081000' })).toMatchObject({ hsnCode: '52081000' });
	});
});

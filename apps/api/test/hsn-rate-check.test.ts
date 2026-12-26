import type { HttpException } from '@nestjs/common';
import { Product, ProductVariant, type TaxRuleEntry } from '@saha-textile/contracts';
import { HSN_RATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { HsnRateCheck } from '../src/catalog/hsn-rate-check.service';

/**
 * Whether what is on sale can go on a tax invoice today: a code the GST rate list does not know is refused when a live
 * product is saved, noted when a category is saved, and listed for the Worklist. The rates are the shipped list's.
 */

const NOW = new Date('2026-12-26T06:00:00.000Z');
/** 9403 (furniture) is a real heading the textile rate list has no rate for. */
const UNRATED = '9403';
const terms = (kind: 'regular' | 'composition', from = '2020-04-01') => ({ kind, from });

const product = (over: Record<string, unknown> = {}) =>
	Product.parse({
		id: 'prd_1',
		type: 'simple',
		sku: 'SAR-1',
		title: { en: 'Silk saree' },
		slug: 'silk-saree',
		basePriceINR: 4_000,
		status: 'live',
		categoryIds: ['cat_silk'],
		hsnCode: '5007',
		...over,
	});
const variant = (sku: string, over: Record<string, unknown> = {}) =>
	ProductVariant.parse({
		id: `var_${sku}`,
		productId: 'prd_1',
		sku,
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: sku }],
		optionSelectionHash: `size:${sku}`,
		priceINR: 4_000,
		...over,
	});

interface Shelf {
	registrations?: { active: boolean; terms: { kind: string; from: string }[] }[];
	categories?: { id: string; hsnCode?: string | null }[];
	live?: Product[];
	variants?: ProductVariant[];
	filed?: Product[];
	entries?: readonly TaxRuleEntry[];
}

function build(shelf: Shelf = {}) {
	const products = {
		liveHsnCodes: vi.fn(async () => (shelf.live ?? []).flatMap((row) => row.hsnCode ?? [])),
		listLiveUnderHsn: vi.fn(async (_query: object) => shelf.live ?? []),
		listByMainCategory: vi.fn(async (_id: string) => shelf.filed ?? []),
	};
	const variants = { listForProducts: vi.fn(async (_ids: readonly string[]) => shelf.variants ?? []) };
	const ruleSetEntries = vi.fn(async () => shelf.entries ?? HSN_RATES.entries);
	const check = new HsnRateCheck(
		products as never,
		variants as never,
		{ tree: async () => shelf.categories ?? [] } as never,
		{
			listRegistrations: async () => shelf.registrations ?? [{ active: true, terms: [terms('regular')] }],
		} as never,
		{ ruleSetEntries } as never,
	);
	return { check, products, variants, ruleSetEntries };
}
const issue = (work: Promise<unknown>) =>
	work.then(
		() => null,
		(error: HttpException) => (error.getResponse() as { issues: { code: string; params: unknown }[] }).issues[0],
	);
const side = (row: Product, rows: ProductVariant[], categoryHsn: string | null = null) => ({
	product: row,
	variants: rows,
	categoryHsn,
});

describe('the rates of the day', () => {
	it('are the installed list read on India’s day', async () => {
		// 19:00 UTC is already the next day in India.
		expect(await build().check.ratesToday(new Date('2026-12-26T19:00:00.000Z'))).toEqual({
			entries: HSN_RATES.entries,
			on: '2026-12-27',
		});
	});

	it('are not needed while every active GSTIN is under composition on that day, whose bill charges no tax', async () => {
		const composition = { active: true, terms: [terms('composition')] };
		const closed = { active: false, terms: [terms('regular')] };
		const only = build({ registrations: [composition, closed] });
		expect(await only.check.ratesToday(NOW)).toBeNull();
		expect(only.ruleSetEntries).not.toHaveBeenCalled();
		// One regular GSTIN beside it, a scheme that starts later, or no GSTIN yet: the rates count.
		const later = { active: true, terms: [terms('regular'), terms('composition', '2027-04-01')] };
		for (const registrations of [[composition, { active: true, terms: [terms('regular')] }], [later], [closed], []])
			expect(await build({ registrations }).check.ratesToday(NOW)).not.toBeNull();
	});

	it('are today’s when no day is given', async () => {
		const { check } = build({ filed: [], categories: [], live: [] });
		const rates = await check.ratesToday();
		expect(rates?.on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		await expect(
			check.refuseUnratedSave(side(product(), [variant('A')]), side(product(), [variant('A')])),
		).resolves.toBeUndefined();
		expect(await check.categoryNote({ id: 'cat_silk', hsnCode: '5007' })).toBeNull();
	});
});

describe('a live product’s save', () => {
	const before = side(product(), [variant('A'), variant('B')]);

	it('is refused when a code on it has no rate, naming the code and the variants sold under it', async () => {
		const { check } = build();
		const own = { taxProfile: { hsnCode: UNRATED, taxClassId: null } };
		const after = side(product(), [variant('A'), variant('B', own), variant('C', own)]);
		expect(await issue(check.refuseUnratedSave(before, after, NOW))).toMatchObject({
			code: 'product_hsn_no_rate',
			params: { hsn: UNRATED, sku: 'B, C' },
		});
		// The product's own code, and its category's when it has none.
		expect(
			await issue(check.refuseUnratedSave(before, side(product({ hsnCode: UNRATED }), [variant('A')]), NOW)),
		).toMatchObject({ code: 'product_hsn_no_rate' });
		const following = side(product({ hsnCode: null }), [variant('A')], UNRATED);
		expect(await issue(check.refuseUnratedSave(before, following, NOW))).toMatchObject({
			code: 'product_hsn_no_rate',
		});
	});

	it('is refused when it takes the last code of a variant away, and allowed when there was none before', async () => {
		const { check } = build();
		const none = side(product({ hsnCode: null }), [variant('A'), variant('B')]);
		expect(await issue(check.refuseUnratedSave(before, none, NOW))).toMatchObject({
			code: 'product_hsn_missing',
			params: { sku: 'A, B' },
		});
		expect(await issue(check.refuseUnratedSave(none, none, NOW))).toBeNull();
	});

	it('goes through with a rated code, and with any code under composition', async () => {
		expect(await issue(build().check.refuseUnratedSave(before, before, NOW))).toBeNull();
		const composition = build({ registrations: [{ active: true, terms: [terms('composition')] }] });
		const unrated = side(product({ hsnCode: UNRATED }), [variant('A')]);
		expect(await issue(composition.check.refuseUnratedSave(before, unrated, NOW))).toBeNull();
	});
});

describe('what a saved category says of its code', () => {
	it('counts the products that take the code from it, and how many of them are on sale', async () => {
		const filed = [
			product({ id: 'follows', hsnCode: null }),
			product({ id: 'same', hsnCode: UNRATED, status: 'disabled' }),
			product({ id: 'own', hsnCode: '5007' }),
			product({ id: 'set', type: 'bundle', hsnCode: null }),
		];
		const { check, products } = build({ filed });
		expect(await check.categoryNote({ id: 'cat_silk', hsnCode: UNRATED }, NOW)).toEqual({
			hsn: UNRATED,
			products: 2,
			live: 1,
		});
		expect(products.listByMainCategory).toHaveBeenCalledWith('cat_silk');
	});

	it('is nothing with no code, a rated one, or while no invoice needs a rate', async () => {
		const { check, products, ruleSetEntries } = build();
		expect(await check.categoryNote({ id: 'cat_silk', hsnCode: null }, NOW)).toBeNull();
		expect(await check.categoryNote({ id: 'cat_silk' } as never, NOW)).toBeNull();
		expect(ruleSetEntries).not.toHaveBeenCalled();
		expect(await check.categoryNote({ id: 'cat_silk', hsnCode: '5007' }, NOW)).toBeNull();
		const composition = build({ registrations: [{ active: true, terms: [terms('composition')] }] });
		expect(await composition.check.categoryNote({ id: 'cat_silk', hsnCode: UNRATED }, NOW)).toBeNull();
		expect(products.listByMainCategory).not.toHaveBeenCalled();
	});
});

describe('the live products no tax invoice can be made for', () => {
	it('are each named with the first of their codes that has no rate, read for those codes only', async () => {
		const live = [
			product({ id: 'prd_own', hsnCode: UNRATED }),
			product({ id: 'prd_follows', hsnCode: null, categoryIds: ['cat_wood', 'cat_silk'] }),
			product({ id: 'prd_loose', hsnCode: UNRATED, categoryIds: [] }),
		];
		const variants = [
			variant('OWN-1', { productId: 'prd_own' }),
			variant('OWN-2', { productId: 'prd_own', taxProfile: { hsnCode: '5007', taxClassId: null } }),
			variant('FOL-1', { productId: 'prd_follows' }),
			variant('LOO-1', { productId: 'prd_loose' }),
		];
		const categories = [
			{ id: 'cat_silk', hsnCode: '5007' },
			{ id: 'cat_wood', hsnCode: UNRATED },
			{ id: 'cat_new', hsnCode: null },
			{ id: 'cat_old' },
		];
		const h = build({ live, variants, categories });
		const found = await h.check.liveWithoutRate(20, NOW);
		expect(found.map(({ product: row, hsn, skus }) => [row.id, hsn, skus])).toEqual([
			['prd_own', UNRATED, ['OWN-1']],
			['prd_follows', UNRATED, ['FOL-1']],
			['prd_loose', UNRATED, ['LOO-1']],
		]);
		expect(h.products.listLiveUnderHsn).toHaveBeenCalledWith({
			codes: [UNRATED],
			categoryIds: ['cat_wood'],
			limit: 20,
		});
		expect(h.variants.listForProducts).toHaveBeenCalledWith(['prd_own', 'prd_follows', 'prd_loose'], 'admin');
	});

	it('leave out a product whose own prices have a rate, though its code has none at other prices', async () => {
		const [silk] = HSN_RATES.entries.filter((entry) => entry.code === '50');
		const upTo1000 = {
			...silk,
			hsnRate: { aboveINR: null, upToINR: 1_000, priceBasis: 'tax_included_unit_price' },
		} as TaxRuleEntry;
		const live = [product({ id: 'prd_low' }), product({ id: 'prd_high' })];
		const variants = [
			variant('LOW', { productId: 'prd_low', priceINR: 900 }),
			variant('HIGH', { productId: 'prd_high', priceINR: 1_200 }),
		];
		const found = await build({ live, variants, entries: [upTo1000] }).check.liveWithoutRate(20, NOW);
		expect(found.map((row) => [row.product.id, row.skus])).toEqual([['prd_high', ['HIGH']]]);
	});

	it('are none while every code in use has a rate, or while no invoice needs one', async () => {
		const rated = build({ live: [product()], categories: [{ id: 'cat_silk', hsnCode: '5208' }] });
		expect(await rated.check.liveWithoutRate(20, NOW)).toEqual([]);
		expect(rated.products.listLiveUnderHsn).not.toHaveBeenCalled();
		const composition = build({
			live: [product({ hsnCode: UNRATED })],
			registrations: [{ active: true, terms: [terms('composition')] }],
		});
		expect(await composition.check.liveWithoutRate(20, NOW)).toEqual([]);
		expect(await build().check.liveWithoutRate(20)).toEqual([]);
	});
});

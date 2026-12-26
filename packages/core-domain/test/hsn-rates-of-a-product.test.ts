import type { Product, ProductVariant, TaxRuleEntry } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { goLiveGaps } from '../src/catalog/go-live';
import { type HsnRatesOnDay, hsnRateCover, hsnSoldUnder, hsnsWithoutRate, namedSkus } from '../src/catalog/hsn';
import { HSN_RATES } from '../src/templates/law-packs';

/**
 * Whether a product's codes give a GST rate at its own prices on a day, read from the shipped rate list. Heading 63
 * (made-up textiles) has two price bands, with a change of the bands on 22 September 2025; 9403 (furniture) has none.
 */

const ON = '2026-12-26';
const rates = (on = ON, entries: readonly TaxRuleEntry[] = HSN_RATES.entries): HsnRatesOnDay => ({ entries, on });
const UNRATED = '9403';
const text = { en: 'Bedspread', bn: 'বেডকভার' };
const product = (over: Record<string, unknown> = {}) =>
	({
		id: 'prd_1',
		type: 'simple',
		sku: 'BED-1',
		slug: 'bedspread',
		title: text,
		shortDescription: text,
		description: text,
		seo: { title: text, description: text },
		categoryIds: ['cat_bed'],
		basePriceINR: 1_500,
		status: 'disabled',
		media: { gallery: ['med_1'], compound: [], altOverrides: {} },
		hsnCode: '6304',
		optionGroups: [],
		...over,
	}) as unknown as Product;
const variant = (sku: string, over: Record<string, unknown> = {}) =>
	({
		id: `var_${sku}`,
		productId: 'prd_1',
		sku,
		status: 'live',
		optionSelections: [{ attributeCode: 'size', termCode: sku }],
		optionSelectionHash: `size:${sku}`,
		priceINR: 1_500,
		salePriceINR: null,
		...over,
	}) as unknown as ProductVariant;
const own = (hsnCode: string) => ({ taxProfile: { hsnCode, taxClassId: null } });
/** One band of a code: rated only above and up to the prices given. */
const band = (code: string, aboveINR: number | null, upToINR: number | null) =>
	({
		...HSN_RATES.entries.find((entry) => entry.code === '63'),
		code,
		from: '2020-01-01',
		to: null,
		hsnRate: { aboveINR, upToINR, priceBasis: 'tax_included_unit_price' },
	}) as TaxRuleEntry;

describe('the code a piece is sold under', () => {
	it('is its variant’s own, else its product’s, else its category’s', () => {
		expect(hsnSoldUnder('6304', '5007', '5208')).toBe('6304');
		expect(hsnSoldUnder(null, '5007', '5208')).toBe('5007');
		expect(hsnSoldUnder('', undefined, '5208')).toBe('5208');
		expect(hsnSoldUnder(undefined, null, null)).toBeNull();
	});
});

describe('codes that give no rate at a product’s prices', () => {
	it('are each named once, with every variant sold under them and whether a variant typed it itself', () => {
		const variants = [
			variant('A'),
			variant('B', own(UNRATED)),
			variant('C', own(UNRATED)),
			variant('D', own('6304')),
		];
		expect(hsnsWithoutRate(product(), variants, null, rates())).toEqual([
			{ hsn: UNRATED, skus: ['B', 'C'], onVariant: true },
		]);
		// Taken from the product, or from its category: not on the variant.
		expect(hsnsWithoutRate(product({ hsnCode: UNRATED }), [variant('A')], '6304', rates())).toEqual([
			{ hsn: UNRATED, skus: ['A'], onVariant: false },
		]);
		expect(hsnsWithoutRate(product({ hsnCode: null }), [variant('A')], UNRATED, rates())).toEqual([
			{ hsn: UNRATED, skus: ['A'], onVariant: false },
		]);
	});

	it('count both the full price and the sale price, as either may be invoiced', () => {
		const cheap = rates(ON, [band('6304', null, 1_000)]);
		const at = (priceINR: number, salePriceINR: number | null) =>
			hsnsWithoutRate(product(), [variant('A', { priceINR, salePriceINR })], null, cheap).length;
		expect([at(1_000, null), at(900, 800), at(1_200, 900), at(1_200, null)]).toEqual([0, 0, 1, 1]);
	});

	it('are read on the day asked: a list that starts later has no rate before it', () => {
		const before = hsnsWithoutRate(product(), [variant('A')], null, rates('2017-06-30'));
		expect(before).toEqual([{ hsn: '6304', skus: ['A'], onVariant: false }]);
		expect(hsnsWithoutRate(product(), [variant('A')], null, rates('2017-07-01'))).toEqual([]);
	});

	it('are none for a variant with no code at all, which is its own gap, and for a set, sold as its pieces', () => {
		expect(hsnsWithoutRate(product({ hsnCode: null }), [variant('A')], null, rates())).toEqual([]);
		expect(hsnsWithoutRate(product({ type: 'bundle', hsnCode: UNRATED }), [variant('A')], null, rates())).toEqual(
			[],
		);
	});
});

describe('whether a code gives a rate at all', () => {
	it('says at every price, at some prices only, or at none', () => {
		expect(hsnRateCover('6304', rates())).toBe('every_price');
		expect(hsnRateCover('5007', rates())).toBe('every_price');
		expect(hsnRateCover(UNRATED, rates())).toBe('none');
		// A heading alone is too short to be a code.
		expect(hsnRateCover('63', rates())).toBe('none');
		expect(hsnRateCover('6304', rates('2017-06-30'))).toBe('none');
	});

	it('finds a hole above, below or between two bands', () => {
		const cover = (...entries: TaxRuleEntry[]) => hsnRateCover('6304', rates(ON, entries));
		expect(cover(band('6304', null, 1_000))).toBe('some_prices');
		expect(cover(band('6304', 1_000, null))).toBe('some_prices');
		expect(cover(band('6304', null, 1_000), band('6304', 2_500, null))).toBe('some_prices');
		expect(cover(band('6304', null, 1_000), band('6304', 1_000, null))).toBe('every_price');
	});
});

describe('Go Live with the rates of the day', () => {
	const gaps = (row: Product, variants: ProductVariant[], categoryHsn: string | null = null) =>
		goLiveGaps({
			product: row,
			variants,
			locales: ['en', 'bn'],
			assetAlt: () => text,
			categoryHsn,
			hsnRates: rates(),
		});

	it('names the code and the variants it stops, apart when a variant typed the code itself', () => {
		expect(gaps(product(), [variant('A')])).toEqual([]);
		expect(gaps(product({ hsnCode: UNRATED }), [variant('A'), variant('B')])).toEqual([
			{ field: `hsn_rate:${UNRATED}:(A, B)`, locale: null },
		]);
		expect(gaps(product(), [variant('A'), variant('B', own(UNRATED))])).toEqual([
			{ field: `hsn_rate_variant:${UNRATED}:(B)`, locale: null },
		]);
	});

	it('names the first three of many, then how many more', () => {
		const five = ['A', 'B', 'C', 'D', 'E'].map((sku) => variant(sku));
		expect(gaps(product({ hsnCode: UNRATED }), five)).toEqual([
			{ field: `hsn_rate:${UNRATED}:(A, B, C +2)`, locale: null },
		]);
		expect([namedSkus([]), namedSkus(['A', 'B', 'C'])]).toEqual(['', 'A, B, C']);
	});
});

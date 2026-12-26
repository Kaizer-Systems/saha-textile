import { describe, expect, it } from 'vitest';

import {
	BUNDLE_CATEGORY_MAX,
	BUNDLE_TAKE_MAX,
	ProductBundle,
	ProductBundleWrite,
	ProductOptionGroup,
	ProductOptionGroupSet,
	ProductRelation,
	ProductVariant,
	ProductVariantSet,
	SeoRedirect,
	AddonTemplateField,
	optionSelectionKey,
	variationAxisCodes,
} from '../src/index';

describe('ProductOptionGroup — semantic role decides behavior, display never does', () => {
	const designAxis = {
		attributeCode: 'salwaar_design',
		label: { en: 'Salwaar Designs' },
		semanticRole: 'variation_axis' as const,
		displayStyle: 'image_swatch' as const,
		requiredSelection: true,
		defaultTermCode: 'no-stitching',
		terms: [
			{ code: 'no-stitching', label: { en: 'No Stitching' }, isBase: true },
			{ code: 'design-1', label: { en: 'Design 1' }, priceDeltaINR: 900 },
		],
	};

	const blouseAddon = {
		attributeCode: 'blouse_design',
		label: { en: 'Blouse Design' },
		semanticRole: 'named_add_on' as const,
		displayStyle: 'image_tile' as const,
		defaultTermCode: 'no-design',
		terms: [
			{ code: 'no-design', label: { en: 'No Design' }, isBase: true },
			{ code: 'design-a', label: { en: 'Design A' }, priceDeltaINR: 600, requiresMeasurements: true },
		],
	};

	it('parses a variation axis with term defaults', () => {
		const parsed = ProductOptionGroup.parse(designAxis);
		expect(parsed.terms[1]?.isBase).toBe(false);
		expect(parsed.terms[1]?.addonTemplateIds).toEqual([]);
		expect(parsed.terms[0]?.sortOrder).toBe(0);
	});

	it('lets the same role take any display style — style is never behavior', () => {
		for (const displayStyle of ['rectangle', 'circle', 'dropdown', 'radio_bar'] as const) {
			expect(ProductOptionGroup.safeParse({ ...designAxis, displayStyle }).success).toBe(true);
		}
	});

	it('requires a named add-on to offer an opt-out default (the locked "No Design" behavior)', () => {
		expect(ProductOptionGroup.safeParse(blouseAddon).success).toBe(true);

		// no base term at all
		expect(
			ProductOptionGroup.safeParse({
				...blouseAddon,
				defaultTermCode: 'design-a',
				terms: [{ code: 'design-a', label: { en: 'Design A' } }],
			}).success,
		).toBe(false);

		// base term exists but the group defaults to a paid one
		expect(ProductOptionGroup.safeParse({ ...blouseAddon, defaultTermCode: 'design-a' }).success).toBe(false);

		// no default at all
		expect(ProductOptionGroup.safeParse({ ...blouseAddon, defaultTermCode: null }).success).toBe(false);
	});

	it('does not force a default on a filter-only group', () => {
		expect(
			ProductOptionGroup.safeParse({
				attributeCode: 'fabric',
				label: { en: 'Fabric' },
				semanticRole: 'filter_only',
				displayStyle: 'rectangle',
				terms: [{ code: 'silk', label: { en: 'Silk' } }],
			}).success,
		).toBe(true);
	});

	it('rejects duplicate terms, an unknown default, and two base terms', () => {
		const duplicate = designAxis.terms[0]!;
		expect(ProductOptionGroup.safeParse({ ...designAxis, terms: [duplicate, duplicate] }).success).toBe(false);
		expect(ProductOptionGroup.safeParse({ ...designAxis, defaultTermCode: 'nope' }).success).toBe(false);
		expect(
			ProductOptionGroup.safeParse({
				...designAxis,
				terms: [duplicate, { code: 'design-1', label: { en: 'Design 1' }, isBase: true }],
			}).success,
		).toBe(false);
	});

	it('rejects a product declaring the same attribute twice', () => {
		expect(ProductOptionGroupSet.safeParse([designAxis, blouseAddon]).success).toBe(true);
		expect(ProductOptionGroupSet.safeParse([designAxis, designAxis]).success).toBe(false);
	});

	it('derives the variant matrix axes from semantic role only', () => {
		const groups = ProductOptionGroupSet.parse([
			designAxis,
			blouseAddon,
			{
				attributeCode: 'color',
				label: { en: 'Color' },
				semanticRole: 'filter_only',
				displayStyle: 'color_swatch',
				terms: [{ code: 'black', label: { en: 'Black' }, hex: '#000000' }],
			},
		]);
		// Colour is descriptive here and the blouse add-on is customization: neither makes SKU rows.
		expect(variationAxisCodes(groups)).toEqual(['salwaar_design']);
	});
});

describe('ProductVariant', () => {
	const variant = (overrides: Record<string, unknown> = {}) => ({
		id: 'var_1',
		productId: 'prod_5557',
		sku: 'SKU75789-1-NS',
		optionSelections: [{ attributeCode: 'salwaar_design', termCode: 'no-stitching' }],
		optionSelectionHash: 'salwaar_design:no-stitching',
		isBaseVariant: true,
		priceINR: 1200,
		...overrides,
	});

	it('applies stock and pricing defaults', () => {
		const parsed = ProductVariant.parse(variant());
		expect(parsed.status).toBe('draft');
		expect(parsed.stock).toEqual({
			tracked: true,
			quantity: 0,
			held: 0,
			reserved: 0,
			lowStockThreshold: null,
			allowBackorder: false,
		});
		expect(parsed.salePriceINR).toBeNull();
		expect(parsed.compareAtPriceINR).toBeNull();
	});

	it('rejects two terms of the same axis on one row', () => {
		expect(
			ProductVariant.safeParse(
				variant({
					optionSelections: [
						{ attributeCode: 'salwaar_design', termCode: 'no-stitching' },
						{ attributeCode: 'salwaar_design', termCode: 'design-1' },
					],
				}),
			).success,
		).toBe(false);
	});

	it('rejects a sale price above the list price', () => {
		expect(ProductVariant.safeParse(variant({ salePriceINR: 1500 })).success).toBe(false);
		expect(ProductVariant.safeParse(variant({ salePriceINR: 900 })).success).toBe(true);
	});

	it('requires at least one axis selection and a SKU', () => {
		expect(ProductVariant.safeParse(variant({ optionSelections: [] })).success).toBe(false);
		expect(ProductVariant.safeParse(variant({ sku: '' })).success).toBe(false);
	});

	it('builds an order-independent option key', () => {
		const forward = optionSelectionKey([
			{ attributeCode: 'design', termCode: 'design-1' },
			{ attributeCode: 'color', termCode: 'black' },
		]);
		const reversed = optionSelectionKey([
			{ attributeCode: 'color', termCode: 'black' },
			{ attributeCode: 'design', termCode: 'design-1' },
		]);
		expect(forward).toBe(reversed);
		expect(forward).toBe('color:black|design:design-1');
	});
});

describe('ProductVariantSet', () => {
	const base = {
		productId: 'prod_5557',
		priceINR: 1200,
	};
	const rows = [
		{
			...base,
			id: 'var_1',
			sku: 'SKU-1',
			optionSelections: [{ attributeCode: 'design', termCode: 'no-stitching' }],
			optionSelectionHash: 'design:no-stitching',
			isBaseVariant: true,
		},
		{
			...base,
			id: 'var_2',
			sku: 'SKU-2',
			optionSelections: [{ attributeCode: 'design', termCode: 'design-1' }],
			optionSelectionHash: 'design:design-1',
		},
	];

	it('accepts a coherent matrix', () => {
		expect(ProductVariantSet.safeParse(rows).success).toBe(true);
	});

	it('rejects a duplicate combination, duplicate SKUs, and two base rows', () => {
		expect(
			ProductVariantSet.safeParse([rows[0], { ...rows[1], optionSelectionHash: 'design:no-stitching' }]).success,
		).toBe(false);
		expect(ProductVariantSet.safeParse([rows[0], { ...rows[1], sku: 'SKU-1' }]).success).toBe(false);
		expect(ProductVariantSet.safeParse([rows[0], { ...rows[1], isBaseVariant: true }]).success).toBe(false);
	});

	it('rejects rows that disagree about which axes exist', () => {
		expect(
			ProductVariantSet.safeParse([
				rows[0],
				{
					...rows[1],
					optionSelections: [
						{ attributeCode: 'design', termCode: 'design-1' },
						{ attributeCode: 'color', termCode: 'black' },
					],
				},
			]).success,
		).toBe(false);
	});

	it('rejects variants of different products in one set', () => {
		expect(ProductVariantSet.safeParse([rows[0], { ...rows[1], productId: 'prod_other' }]).success).toBe(false);
	});
});

describe('ProductBundle — DEC-BUNDLE-NESTING is locked', () => {
	const item = (productId: string, extra: Record<string, unknown> = {}) => ({ productId, quantity: 1, ...extra });
	const level = (code: string, take: number, items: unknown[]) => ({ code, label: { en: code }, take, items });
	const bundle = (overrides: Record<string, unknown> = {}) => ({
		id: 'bundle_1',
		productId: 'prod_bridal_set',
		levels: [level('saree', 1, [item('prod_saree_001')]), level('blouse', 1, [item('prod_blouse_002')])],
		pricing: { methodId: 'bpm_pieces_added_up' },
		...overrides,
	});

	it('exposes no nesting knob at all — the flag cannot be flipped back on', () => {
		const parsed = ProductBundle.parse(bundle());
		expect('allowNestedBundles' in parsed).toBe(false);
		expect('maxDepth' in parsed).toBe(false);
		expect(parsed.levels[0]).toMatchObject({ take: 1, source: { kind: 'items' }, priceMode: 'difference' });
		expect(parsed.pricing).toMatchObject({ params: {}, rules: [], combine: 'all', roundTo: 'one' });
	});

	it('rejects a bundle containing itself', () => {
		expect(ProductBundle.safeParse(bundle({ levels: [level('a', 1, [item('prod_bridal_set')])] })).success).toBe(
			false,
		);
	});

	it('keeps an extra out of the pieces, and level codes unique', () => {
		expect(ProductBundle.safeParse(bundle({ extras: [item('prod_saree_001')] })).success).toBe(false);
		expect(ProductBundle.safeParse(bundle({ extras: [item('prod_petticoat')] })).success).toBe(true);
		expect(
			ProductBundle.safeParse(bundle({ levels: [level('a', 1, [item('x')]), level('a', 1, [item('y')])] }))
				.success,
		).toBe(false);
	});

	it('validates how many a level takes and duplicate items', () => {
		expect(ProductBundle.safeParse(bundle({ levels: [level('a', 2, [item('x')])] })).success).toBe(false);
		expect(ProductBundle.safeParse(bundle({ levels: [level('a', 1, [item('x'), item('x')])] })).success).toBe(
			false,
		);
		// The same product twice with two pinned sizes is two items.
		expect(
			ProductBundle.safeParse(
				bundle({ levels: [level('a', 1, [item('x', { variantId: 's' }), item('x', { variantId: 'm' })])] }),
			).success,
		).toBe(true);
	});
});

describe('ProductBundleWrite — what a save of a set refuses, as a code the admin has words for', () => {
	const piece = { productId: 'prod_saree_001' };
	const level = (over: Record<string, unknown> = {}) => ({
		code: 'saree',
		label: { en: 'Saree' },
		items: [piece],
		...over,
	});
	const refused = (over: Record<string, unknown>) =>
		ProductBundleWrite.safeParse({
			levels: [level()],
			pricing: { methodId: 'bpm_pieces_added_up' },
			...over,
		}).error?.issues.map(({ path, message }) => [path.join('.'), message]) ?? [];
	const category = (over: Record<string, unknown>) =>
		refused({ levels: [level({ items: [], source: { kind: 'category', categoryId: 'cat_1', ...over } })] });

	it('takes a set that is whole, with its limits to the last number', () => {
		expect(refused({})).toEqual([]);
		expect(refused({ extras: [{ productId: 'prod_petticoat' }] })).toEqual([]);
		expect(category({ limit: BUNDLE_CATEGORY_MAX })).toEqual([]);
		expect(refused({ levels: [level({ items: [], take: BUNDLE_TAKE_MAX })] })).toEqual([]);
	});

	it('names a set with no price method, and an extra that is a piece already', () => {
		expect(refused({ pricing: { methodId: '' } })).toEqual([['pricing.methodId', 'bundle_method_needed']]);
		expect(refused({ extras: [piece] })).toEqual([['extras.0', 'bundle_extra_is_a_piece']]);
	});

	it.each([0, 2.5, BUNDLE_TAKE_MAX + 1, null])('names how many the shopper takes from a level (%s)', (take) => {
		expect(refused({ levels: [level({ take })] })).toContainEqual(['levels.0.take', 'bundle_take_range']);
	});

	it('names a level that takes more than it holds', () => {
		expect(refused({ levels: [level({ take: 2 })] })).toEqual([['levels.0.take', 'bundle_takes_too_many']]);
	});

	it('names a category that is not chosen, and how many products it may fill the level with', () => {
		expect(category({ categoryId: '' })).toEqual([['levels.0.source.categoryId', 'bundle_category_needed']]);
		for (const limit of [0, 1.5, BUNDLE_CATEGORY_MAX + 1, null])
			expect(category({ limit })).toEqual([['levels.0.source.limit', 'bundle_category_limit']]);
	});
});

describe('ProductRelation — curated versus analytics-backed (DEC-PRODUCT-RELATIONS)', () => {
	const relation = (overrides: Record<string, unknown> = {}) => ({
		id: 'rel_1',
		sourceProductId: 'prod_saree_001',
		relationType: 'related',
		targetId: 'prod_saree_002',
		surfaces: ['product_detail'],
		...overrides,
	});

	it('defaults to a manual, draft relation', () => {
		const parsed = ProductRelation.parse(relation());
		expect(parsed.source).toBe('manual');
		expect(parsed.status).toBe('draft');
		expect(parsed.targetType).toBe('product');
		expect(parsed.insightSetId).toBeNull();
	});

	it('forbids analytics from inventing related/upsell links', () => {
		for (const relationType of ['related', 'upsell']) {
			const result = ProductRelation.safeParse(
				relation({ relationType, source: 'insight_set', insightSetId: 'insight_2026_w31' }),
			);
			expect(result.success).toBe(false);
		}
	});

	it('allows cross-sell and bought-together from an insight set, and manually too', () => {
		for (const relationType of ['cross_sell', 'bought_together']) {
			expect(
				ProductRelation.safeParse(
					relation({ relationType, source: 'insight_set', insightSetId: 'insight_2026_w31' }),
				).success,
			).toBe(true);
			expect(ProductRelation.safeParse(relation({ relationType, source: 'manual' })).success).toBe(true);
		}
	});

	it('requires an insight-set relation to name its persisted set, and forbids it otherwise', () => {
		expect(ProductRelation.safeParse(relation({ relationType: 'cross_sell', source: 'insight_set' })).success).toBe(
			false,
		);
		expect(ProductRelation.safeParse(relation({ insightSetId: 'insight_2026_w31' })).success).toBe(false);
	});

	it('rejects a self-relation, an empty surface list, and an inverted window', () => {
		expect(ProductRelation.safeParse(relation({ targetId: 'prod_saree_001' })).success).toBe(false);
		expect(ProductRelation.safeParse(relation({ surfaces: [] })).success).toBe(false);
		expect(
			ProductRelation.safeParse(
				relation({ startsAt: '2026-09-01T00:00:00.000Z', endsAt: '2026-08-01T00:00:00.000Z' }),
			).success,
		).toBe(false);
	});
});

describe('catalog money and redirect rows', () => {
	const variant = {
		id: 'var_1',
		productId: 'prod_5557',
		sku: 'SKU75789-1-NS',
		optionSelections: [{ attributeCode: 'salwaar_design', termCode: 'no-stitching' }],
		optionSelectionHash: 'salwaar_design:no-stitching',
		isBaseVariant: true,
		priceINR: 1200,
	};

	it('refuses paise on a catalog price and a sale above the regular price', () => {
		expect(ProductVariant.safeParse({ ...variant, priceINR: 1200.5 }).success).toBe(false);
		expect(ProductVariant.safeParse({ ...variant, compareAtPriceINR: 1499.5 }).success).toBe(false);
		expect(ProductVariant.safeParse({ ...variant, salePriceINR: 999.5 }).success).toBe(false);
		expect(ProductVariant.safeParse({ ...variant, salePriceINR: 900, compareAtPriceINR: 1500 }).success).toBe(true);
		expect(ProductVariant.safeParse({ ...variant, salePriceINR: 1500 }).success).toBe(false);
	});

	it('requires a target on a 301 and forbids one on a 410', () => {
		expect(SeoRedirect.safeParse({ id: 'r1', sourcePath: '/old', statusCode: 301, reason: 'manual' }).success).toBe(
			false,
		);
		expect(
			SeoRedirect.safeParse({
				id: 'r1',
				sourcePath: '/old',
				statusCode: 410,
				targetPath: '/en/product/silk',
				reason: 'product_archived',
			}).success,
		).toBe(false);
		expect(
			SeoRedirect.safeParse({
				id: 'r1',
				sourcePath: '/old',
				statusCode: 301,
				targetPath: '/en/product/silk',
				reason: 'legacy_woo',
			}).success,
		).toBe(true);
	});

	it('accepts a measurement step in inches or centimetres', () => {
		expect(
			AddonTemplateField.parse({
				code: 'bust',
				label: { en: 'Bust' },
				unit: 'in',
				validation: { min: 30, max: 50, step: 0.5 },
			}).validation?.step,
		).toBe(0.5);
		expect(
			AddonTemplateField.safeParse({
				code: 'bust',
				label: { en: 'Bust' },
				unit: 'cm',
				validation: { step: 0.5 },
			}).success,
		).toBe(true);
	});
});

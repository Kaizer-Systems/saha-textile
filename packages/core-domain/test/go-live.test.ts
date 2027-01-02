import type { Product, ProductVariant } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { goLiveGaps, productGallery } from '../src/catalog/go-live';
import { selectionHash, variantMatrix } from '../src/catalog/variant-matrix';

const both = { en: 'Text', bn: 'Texte' };
const complete = (over: Record<string, unknown> = {}) =>
	({
		title: both,
		shortDescription: both,
		description: both,
		seo: { title: both, description: both },
		optionGroups: [
			{
				attributeCode: 'color',
				label: both,
				terms: [{ code: 'red', label: both }],
			},
		],
		categoryIds: ['c'],
		imageMode: 'simple',
		media: { gallery: ['a'], compound: [], altOverrides: {} },
		...over,
	}) as unknown as Product;

const run = (product: Product, priced = true, alt: Record<string, string> | null = both) =>
	goLiveGaps({
		product,
		variants: [{ priceINR: priced ? 100 : 0 } as ProductVariant],
		locales: ['en', 'bn'],
		assetAlt: () => alt,
	});

describe('goLiveGaps', () => {
	it('finds nothing on a finished product', () => {
		expect(run(complete())).toEqual([]);
	});

	it('checks the FAQ questions in every language only while the FAQ is on', () => {
		const faq = [
			{ question: both, answer: both },
			{ question: { en: 'Silk?' }, answer: { en: 'Yes', bn: ' ' } },
		];
		const gaps = (faqEnabled: boolean) =>
			goLiveGaps({
				product: complete({ faqEnabled }),
				variants: [{ priceINR: 100 } as ProductVariant],
				locales: ['en', 'bn'],
				assetAlt: () => both,
				faq,
			});
		expect(gaps(false)).toEqual([]);
		expect(gaps(true)).toEqual([
			{ field: 'faq_question:2', locale: 'bn' },
			{ field: 'faq_answer:2', locale: 'bn' },
		]);
	});

	it('wants a colour or an image on each swatch', () => {
		const groups = (displayStyle: string, term: Record<string, unknown>) => [
			{ attributeCode: 'c', label: both, displayStyle, terms: [{ code: 'x', label: both, ...term }] },
		];
		expect(run(complete({ optionGroups: groups('color_swatch', {}) }))).toEqual([
			{ field: 'swatch_colour:c:x', locale: null },
		]);
		expect(run(complete({ optionGroups: groups('color_swatch', { hex: '#112233' }) }))).toEqual([]);
		const several = { hex: '#112233', moreHex: ['#ffffff'] };
		expect(run(complete({ optionGroups: groups('color_swatch', several) }))).toEqual([]);
		expect(run(complete({ optionGroups: groups('image_swatch', {}) }))).toEqual([
			{ field: 'swatch_image:c:x', locale: null },
		]);
		expect(run(complete({ optionGroups: groups('image_swatch', { swatchAssetId: 'm' }) }))).toEqual([]);
		// The colour chip is a colour too; the picture chip a picture; the picture tiles keep their placeholder.
		expect(run(complete({ optionGroups: groups('colour_chip', {}) }))).toEqual([
			{ field: 'swatch_colour:c:x', locale: null },
		]);
		expect(run(complete({ optionGroups: groups('picture_chip', {}) }))).toEqual([
			{ field: 'swatch_image:c:x', locale: null },
		]);
		expect(run(complete({ optionGroups: groups('picture_row', {}) }))).toEqual([]);
		expect(run(complete({ optionGroups: groups('size_v2', {}) }))).toEqual([]);
	});

	it('wants a second line in every language once it is written in one', () => {
		const groups = (subLabel?: Record<string, string>) => [
			{
				attributeCode: 'size',
				label: both,
				displayStyle: 'size_v2',
				terms: [{ code: 'm', label: both, subLabel }],
			},
		];
		expect(run(complete({ optionGroups: groups() }))).toEqual([]);
		expect(run(complete({ optionGroups: groups({ en: ' ' }) }))).toEqual([]);
		expect(run(complete({ optionGroups: groups({ en: 'Medium' }) }))).toEqual([
			{ field: 'value_note:size:m', locale: 'bn' },
		]);
		expect(run(complete({ optionGroups: groups({ bn: 'মাঝারি' }) }))).toEqual([
			{ field: 'value_note:size:m', locale: 'en' },
		]);
		expect(run(complete({ optionGroups: groups({ en: 'Medium', bn: 'মাঝারি' }) }))).toEqual([]);
	});

	it('wants the primary image in every size a shop page needs', () => {
		const check = (primaryRoles: readonly string[] | null | undefined) =>
			goLiveGaps({
				product: complete(),
				variants: [{ priceINR: 100 } as ProductVariant],
				locales: ['en', 'bn'],
				assetAlt: () => both,
				primaryRoles,
			});
		expect(check(['thumb', 'card'])).toEqual([{ field: 'image_sizes', locale: null }]);
		expect(check(['thumb', 'card', 'gallery', 'zoom'])).toEqual([]);
		expect(check(null)).toEqual([]);
		expect(check(undefined)).toEqual([]);
	});

	it('wants a template when an option measures', () => {
		const measured = [
			{ attributeCode: 'c', label: both, terms: [{ code: 'x', label: both, requiresMeasurements: true }] },
		];
		expect(run(complete({ optionGroups: measured }))).toEqual([{ field: 'addon_template', locale: null }]);
		expect(run(complete({ optionGroups: measured, addonTemplateCode: 't' }))).toEqual([]);
	});

	it('wants lead-time text in every language once it is written', () => {
		expect(run(complete({ estimatedDeliveryText: null }))).toEqual([]);
		expect(run(complete({ estimatedDeliveryText: { en: ' ' } }))).toEqual([]);
		expect(run(complete({ estimatedDeliveryText: { en: 'Soon' } }))).toEqual([
			{ field: 'lead_time', locale: 'bn' },
		]);
	});

	it('names every language gap, and treats blanks as missing', () => {
		const gaps = run(
			complete({
				title: { en: 'x', bn: '  ' },
				shortDescription: { en: 'x' },
				description: undefined,
				seo: undefined,
				optionGroups: [
					{ attributeCode: 'color', label: { en: 'x' }, terms: [{ code: 'red', label: { en: 'x' } }] },
				],
			}),
		);
		expect(gaps).toEqual(
			expect.arrayContaining([
				{ field: 'title', locale: 'bn' },
				{ field: 'short_description', locale: 'bn' },
				{ field: 'description', locale: 'en' },
				{ field: 'meta_title', locale: 'bn' },
				{ field: 'meta_description', locale: 'en' },
				{ field: 'option:color', locale: 'bn' },
				{ field: 'value:color:red', locale: 'bn' },
			]),
		);
	});

	it('needs a category, a price and a primary image', () => {
		const gaps = run(complete({ categoryIds: [], media: { gallery: [], compound: [], altOverrides: {} } }), false);
		expect(gaps).toEqual([
			{ field: 'category', locale: null },
			{ field: 'price', locale: null },
			{ field: 'primary_image', locale: null },
		]);
	});

	it('needs a selling price on every variant that is sold, and names the ones without (IB-7)', () => {
		const priced = { sku: 'A-RED', status: 'live', priceINR: 500, salePriceINR: null };
		const gaps = (...rows: Record<string, unknown>[]) =>
			goLiveGaps({ product: complete(), variants: rows as never, locales: ['en', 'bn'], assetAlt: () => both });
		expect(gaps(priced, { ...priced, sku: 'A-BLUE', priceINR: 0 })).toEqual([
			{ field: 'price_variant:(A-BLUE)', locale: null },
		]);
		// A sale price of nothing on a priced variant sells it for nothing just the same.
		expect(gaps(priced, { ...priced, sku: 'A-BLUE', salePriceINR: 0 })).toEqual([
			{ field: 'price_variant:(A-BLUE)', locale: null },
		]);
		expect(gaps({ ...priced, salePriceINR: 0 })).toEqual([{ field: 'price', locale: null }]);
		// Switched off, it is not sold.
		expect(gaps(priced, { ...priced, sku: 'A-BLUE', priceINR: 0, status: 'disabled' })).toEqual([]);
	});

	it('reads alt text from the override, then the library', () => {
		expect(run(complete(), true, { en: 'x' })).toEqual([{ field: 'image_alt', locale: 'bn' }]);
		const overridden = complete({ media: { gallery: ['a'], compound: [], altOverrides: { a: { bn: 'y' } } } });
		expect(run(overridden, true, { en: 'x' })).toEqual([]);
		expect(run(complete(), true, null)).toHaveLength(2);
	});
});

describe('productGallery', () => {
	it('uses the gallery, or every combination once in compound mode', () => {
		const media = {
			gallery: ['a'],
			compound: [
				{ selectionHash: 'x', gallery: ['b', 'c'] },
				{ selectionHash: 'y', gallery: ['c', 'd'] },
			],
			altOverrides: {},
			versions: {},
		};
		expect(productGallery({ imageMode: 'simple', media })).toEqual(['a']);
		expect(productGallery({ imageMode: 'compound', media })).toEqual(['b', 'c', 'd']);
	});
});

describe('variantMatrix', () => {
	const group = (attributeCode: string, role: string, ...codes: string[]) =>
		({ attributeCode, semanticRole: role, terms: codes.map((code) => ({ code })) }) as never;

	it('crosses the axes only, with the first row as the base', () => {
		const rows = variantMatrix([
			group('color', 'variation_axis', 'red', 'blue'),
			group('size', 'variation_axis', 's', 'm'),
			group('blouse', 'named_add_on', 'none'),
		]);
		expect(rows).toHaveLength(4);
		expect(rows[0]).toMatchObject({ hash: 'color:red|size:s', isBase: true });
		expect(rows[3]?.isBase).toBe(false);
	});

	it('makes no rows without an axis, and hashes in any order', () => {
		expect(variantMatrix([group('fabric', 'filter_only', 'silk')])).toEqual([]);
		const a = { attributeCode: 'a', termCode: '1' };
		const b = { attributeCode: 'b', termCode: '2' };
		expect(selectionHash([b, a])).toBe(selectionHash([a, b]));
	});
});

describe('the HSN before Go Live (brief 26 B8)', () => {
	const gaps = (
		over: Record<string, unknown>,
		rows: { taxProfile?: { hsnCode: string } }[],
		categoryHsn?: string | null,
	) =>
		goLiveGaps({
			product: complete(over),
			variants: rows.map((row) => ({ priceINR: 100, ...row })) as never,
			locales: ['en', 'bn'],
			assetAlt: () => both,
			primaryRoles: null,
			categoryHsn,
		}).filter((gap) => gap.field === 'hsn');
	it('needs an HSN on every variant, the product or its main category, once the category is known', () => {
		expect(gaps({ hsnCode: null }, [{}], null)).toEqual([{ field: 'hsn', locale: null }]);
		expect(gaps({ hsnCode: null }, [{}], '5007')).toEqual([]);
		expect(gaps({ hsnCode: '5007' }, [{}], null)).toEqual([]);
		expect(gaps({ hsnCode: null }, [{ taxProfile: { hsnCode: '5007' } }], null)).toEqual([]);
		expect(gaps({ hsnCode: null, type: 'bundle' }, [{}], null)).toEqual([]);
		expect(gaps({ hsnCode: null }, [{}])).toEqual([]);
	});
});

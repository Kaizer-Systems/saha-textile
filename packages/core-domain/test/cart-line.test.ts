import { describe, expect, it } from 'vitest';

import type { CatalogProductPage } from '@saha-textile/contracts';

import { cartLineTotalINR, cartQuantityProblem, priceCartLine } from '../src/catalog/cart-line';

const term = (code: string, over: Record<string, unknown> = {}) => ({
	code,
	label: code.toUpperCase(),
	isBase: false,
	hex: null,
	image: null,
	priceDeltaINR: null,
	requiresMeasurements: false,
	...over,
});

const group = (code: string, role: string, terms: unknown[], over: Record<string, unknown> = {}) => ({
	code,
	label: code,
	role,
	displayStyle: 'rectangle',
	required: false,
	defaultTermCode: null,
	terms,
	...over,
});

const variant = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	sku: `SKU-${id}`,
	selections: { color: 'red', size: 'm' },
	sellingINR: 1000,
	mrpINR: 1500,
	quantity: 4,
	buyable: true,
	galleryIndex: 2,
	...over,
});

const page = (over: Record<string, unknown> = {}) =>
	({
		slug: 'silk',
		madeToOrder: false,
		selected: { sku: 'BASE', sellingINR: 800, mrpINR: null, quantity: 3, buyable: true },
		optionGroups: [],
		variants: [],
		measurements: null,
		bundle: null,
		...over,
	}) as unknown as CatalogProductPage;

const line = (result: ReturnType<typeof priceCartLine>) => {
	if (!result.ok) throw new Error(result.reason);
	return result.line;
};

describe('priceCartLine', () => {
	it('prices a plain product from its own row', () => {
		expect(line(priceCartLine(page(), { variationId: null, addons: [] }))).toMatchObject({
			sku: 'BASE',
			variationId: null,
			unitPriceINR: 800,
			available: 3,
			buyable: true,
		});
		const made = priceCartLine(page({ madeToOrder: true }), { variationId: null, addons: [] });
		expect(line(made).available).toBeNull();
	});

	it('keeps the running sale that set the row’s price beside it, add-ons or not, and names none for another row', () => {
		// A ₹2,000 saree at ₹1,600 in the Puja sale.
		const sale = { eventId: 'evt_puja', regularINR: 2000, saleINR: 1600 };
		const selected = { sku: 'BASE', sellingINR: 1600, sale, mrpINR: 2000, quantity: 3, buyable: true };
		expect(line(priceCartLine(page({ selected }), { variationId: null, addons: [] }))).toMatchObject({
			basePriceINR: 1600,
			sale,
		});
		const optionGroups = [group('stitching', 'named_add_on', [term('blouse', { priceDeltaINR: 450 })])];
		expect(line(priceCartLine(page({ selected, optionGroups }), { variationId: null, addons: [] }))).toMatchObject({
			basePriceINR: 1600,
			unitPriceINR: 2050,
			sale,
		});
		// Two colours, one of them in the sale.
		const variants = page({ variants: [variant('v_red', { sellingINR: 1600, sale }), variant('v_teal')] });
		expect(line(priceCartLine(variants, { variationId: 'v_red', addons: [] })).sale).toEqual(sale);
		expect(line(priceCartLine(variants, { variationId: 'v_teal', addons: [] }))).not.toHaveProperty('sale');
		expect(line(priceCartLine(page(), { variationId: null, addons: [] }))).not.toHaveProperty('sale');
	});

	it('refuses a product with nothing to sell', () => {
		expect(priceCartLine(page({ selected: null }), { variationId: null, addons: [] })).toEqual({
			ok: false,
			reason: 'unknown_variant',
		});
	});

	it('never prices a product or a variation left without a selling price, with or without paid add-ons', () => {
		const noPrice = { ok: false, reason: 'no_price' };
		// A plain product whose selling price is nothing.
		const plain = page({ selected: { sku: 'BASE', sellingINR: 0, mrpINR: null, quantity: 3, buyable: true } });
		expect(priceCartLine(plain, { variationId: null, addons: [] })).toEqual(noPrice);
		// One colour left at nothing beside a priced one: only the priced one can be bought.
		const variants = page({ variants: [variant('v_priced'), variant('v_free', { sellingINR: 0 })] });
		expect(priceCartLine(variants, { variationId: 'v_free', addons: [] })).toEqual(noPrice);
		expect(line(priceCartLine(variants, { variationId: 'v_priced', addons: [] })).unitPriceINR).toBe(1000);
		// A paid add-on never gives the line a price of its own: the piece itself has none.
		const stitched = page({
			selected: { sku: 'BASE', sellingINR: 0, mrpINR: null, quantity: 3, buyable: true },
			optionGroups: [group('stitching', 'named_add_on', [term('blouse', { priceDeltaINR: 450 })])],
		});
		expect(priceCartLine(stitched, { variationId: null, addons: [] })).toEqual(noPrice);
		// A free add-on on a priced piece is a part of the line, not the line: it is priced as before.
		const freeAddOn = page({
			optionGroups: [group('fall', 'named_add_on', [term('none', { priceDeltaINR: 0 })])],
		});
		expect(line(priceCartLine(freeAddOn, { variationId: null, addons: [] })).unitPriceINR).toBe(800);
	});

	it('reads one sold already whatever its price, and still only what the product has', () => {
		const none = { sku: 'BASE', sellingINR: 0, mrpINR: null, quantity: 0, buyable: false };
		expect(line(priceCartLine(page({ selected: none }), { variationId: null, addons: [] }, true))).toMatchObject({
			sku: 'BASE',
			unitPriceINR: 0,
			available: 0,
		});
		const variants = page({ variants: [variant('v_free', { sellingINR: 0 })] });
		expect(line(priceCartLine(variants, { variationId: 'v_free', addons: [] }, true)).variationId).toBe('v_free');
		expect(priceCartLine(variants, { variationId: 'v_gone', addons: [] }, true)).toEqual({
			ok: false,
			reason: 'unknown_variant',
		});
	});

	it('prices the chosen variant and names it in axis order', () => {
		const axes = [
			group('color', 'variation_axis', [term('red')]),
			group('size', 'variation_axis', [term('m')]),
			group('fabric', 'filter_only', [term('silk')]),
			group('gone', 'variation_axis', [term('x')]),
		];
		const product = page({ optionGroups: axes, variants: [variant('v1')] });
		expect(line(priceCartLine(product, { variationId: 'v1', addons: [] }))).toMatchObject({
			sku: 'SKU-v1',
			variationId: 'v1',
			variantLabel: 'RED / M',
			galleryIndex: 2,
			mrpINR: 1500,
			available: 4,
		});
		expect(priceCartLine(product, { variationId: 'nope', addons: [] })).toEqual({
			ok: false,
			reason: 'unknown_variant',
		});
		expect(priceCartLine(product, { variationId: null, addons: [] }).ok).toBe(false);
		const made = page({ optionGroups: axes, variants: [variant('v1')], madeToOrder: true });
		expect(line(priceCartLine(made, { variationId: 'v1', addons: [] })).available).toBeNull();
	});

	it('adds option prices, using the default, then the first choice', () => {
		const product = page({
			optionGroups: [
				group('blouse', 'named_add_on', [term('plain'), term('design', { priceDeltaINR: 250 })], {
					defaultTermCode: 'design',
				}),
				group('fall', 'named_add_on', [term('none'), term('yes', { priceDeltaINR: 90 })]),
			],
		});
		const fallback = line(priceCartLine(product, { variationId: null, addons: [] }));
		expect(fallback.unitPriceINR).toBe(1050);
		expect(fallback.basePriceINR).toBe(800);
		expect(fallback.options.map((option) => option.termCode)).toEqual(['design', 'none']);
		const chosen = priceCartLine(product, {
			variationId: null,
			addons: [
				{ code: 'blouse', value: 'plain' },
				{ code: 'fall', value: 'yes' },
			],
		});
		expect(line(chosen).unitPriceINR).toBe(890);
		expect(line(chosen).options[1]).toMatchObject({ group: 'fall', value: 'YES' });
	});

	it('refuses a choice the product does not offer', () => {
		const product = page({ optionGroups: [group('blouse', 'named_add_on', [term('plain')])] });
		const refused = { ok: false, reason: 'unknown_option' };
		expect(priceCartLine(product, { variationId: null, addons: [{ code: 'other', value: 'x' }] })).toEqual(refused);
		expect(priceCartLine(product, { variationId: null, addons: [{ code: 'blouse', value: 'x' }] })).toEqual(
			refused,
		);
		const bare = page({ optionGroups: [group('blouse', 'named_add_on', [])] });
		expect(priceCartLine(bare, { variationId: null, addons: [] })).toEqual(refused);
	});

	describe('measurements', () => {
		const field = (code: string, over: Record<string, unknown> = {}) => ({
			code,
			label: code,
			unit: 'in',
			min: 20,
			max: 50,
			step: 0.5,
			...over,
		});
		const product = page({
			optionGroups: [
				group('stitch', 'named_add_on', [
					term('none'),
					term('tailored', { priceDeltaINR: 500, requiresMeasurements: true }),
				]),
			],
			measurements: {
				templateCode: 't',
				priceINR: 0,
				fields: [field('bust'), field('waist', { min: null, max: null })],
			},
		});
		const stitched = (bust: unknown, waist: unknown = 30) => ({
			variationId: null,
			addons: [
				{ code: 'stitch', value: 'tailored' },
				...(bust === undefined ? [] : [{ code: 'bust', value: bust as number }]),
				{ code: 'waist', value: waist as number },
			],
		});

		it('are needed only for a choice that asks for them', () => {
			const plain = line(priceCartLine(product, { variationId: null, addons: [] }));
			expect(plain.measurements).toEqual([]);
			const fitted = line(priceCartLine(product, stitched(34)));
			expect(fitted.unitPriceINR).toBe(1300);
			expect(fitted.measurements).toEqual([
				{ code: 'bust', label: 'bust', value: 34, unit: 'in' },
				{ code: 'waist', label: 'waist', value: 30, unit: 'in' },
			]);
		});

		it('refuses missing or out of range values', () => {
			expect(priceCartLine(product, stitched(undefined))).toEqual({ ok: false, reason: 'measurements_required' });
			expect(priceCartLine(product, stitched('34'))).toEqual({ ok: false, reason: 'measurements_required' });
			const range = { ok: false, reason: 'measurement_out_of_range' };
			expect(priceCartLine(product, stitched(19))).toEqual(range);
			expect(priceCartLine(product, stitched(51))).toEqual(range);
		});
	});

	it('refuses a bundle until it can be priced', () => {
		expect(
			priceCartLine(page({ bundle: { priceINR: 700, groups: [] } }), { variationId: null, addons: [] }),
		).toEqual({
			ok: false,
			reason: 'bundle_not_on_sale',
		});
	});
});

describe('fabric by the metre on a cart line (M02–M04, M08)', () => {
	const fabric = (over: Record<string, unknown> = {}) =>
		page({
			soldBy: 'metre',
			metre: { shortestCutTenths: 10, stepTenths: 5, quickLengths: [], widthInches: 44 },
			selected: { sku: 'ST-FAB-0007', sellingINR: 180, mrpINR: null, quantity: 45, buyable: true },
			...over,
		});

	it('prices length × price per metre to the paisa, and add-ons once per line', () => {
		const plain = line(priceCartLine(fabric(), { variationId: null, addons: [] }));
		expect(plain).toMatchObject({ soldBy: 'metre', shortestCutTenths: 10, basePriceINR: 180, available: 45 });
		expect(cartLineTotalINR(plain, 25)).toBe(450);
		const odd = line(
			priceCartLine(
				fabric({ selected: { sku: 'X', sellingINR: 175.5, mrpINR: null, quantity: 45, buyable: true } }),
				{ variationId: null, addons: [] },
			),
		);
		expect(cartLineTotalINR(odd, 23)).toBe(403.65);
		const stitched = line(
			priceCartLine(
				fabric({ optionGroups: [group('stitch', 'named_add_on', [term('yes', { priceDeltaINR: 650 })])] }),
				{ variationId: null, addons: [{ code: 'stitch', value: 'yes' }] },
			),
		);
		expect(cartLineTotalINR(stitched, 25)).toBe(450 + 650);
	});

	it('keeps pieces as they were: unit price × pieces, at most 99', () => {
		const piece = line(priceCartLine(page(), { variationId: null, addons: [] }));
		expect(piece).toMatchObject({ soldBy: 'piece', shortestCutTenths: null });
		expect(cartLineTotalINR(piece, 3)).toBe(2400);
		expect(cartQuantityProblem(piece, 99)).toBeNull();
		expect(cartQuantityProblem(piece, 100)).toBe('too_many_pieces');
	});

	it('refuses a cut below the shortest, and takes any 0.1 m length at or above it', () => {
		const plain = line(priceCartLine(fabric(), { variationId: null, addons: [] }));
		expect(cartQuantityProblem(plain, 5)).toBe('below_shortest_cut');
		expect(cartQuantityProblem(plain, 10)).toBeNull();
		expect(cartQuantityProblem(plain, 9999)).toBeNull();
	});
});

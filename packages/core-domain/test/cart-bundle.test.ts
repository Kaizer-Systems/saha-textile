import type { CatalogPageBundle, CatalogPageBundleItem, CatalogPageFreeWith } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { freeItemsFor, priceBundleLine, productFreeChildren } from '../src/catalog/cart-bundle';
import { priceCartLine } from '../src/catalog/cart-line';

const item = (key: string, price: number, over: Partial<CatalogPageBundleItem> = {}): CatalogPageBundleItem => ({
	key,
	productId: key,
	slug: key,
	title: key,
	sku: key.toUpperCase(),
	image: null,
	mrpINR: null,
	sellingINR: price,
	saleINR: null,
	priceInSetINR: price,
	todayINR: price,
	quantity: 1,
	soldBy: 'piece',
	inStock: true,
	available: 3,
	variantId: null,
	variantLabel: null,
	variants: [],
	freeWith: null,
	...over,
});
const free = (over: Partial<CatalogPageFreeWith> = {}): CatalogPageFreeWith => ({
	take: 'all',
	count: null,
	from: null,
	required: true,
	given: true,
	min: 1,
	max: 1,
	noneOrExactly: false,
	items: [
		{
			productId: 'pc',
			title: 'Petticoat',
			image: null,
			mrpINR: 450,
			sellingINR: 450,
			quantity: 1,
			inStock: true,
			variantId: null,
			variantLabel: null,
			variants: [],
		},
	],
	...over,
});
const set = (over: Partial<CatalogPageBundle> = {}): CatalogPageBundle => ({
	heading: 'components',
	priceINR: 14850,
	separatelyINR: 19800,
	saveINR: 4950,
	fromPrice: false,
	lowINR: 14850,
	highINR: 14850,
	levels: [
		{
			code: 'saree',
			label: 'Saree',
			take: 1,
			choice: false,
			priceMode: 'difference',
			items: [item('saree', 16400)],
		},
		{
			code: 'blouse',
			label: 'Blouse',
			take: 1,
			choice: false,
			priceMode: 'difference',
			items: [item('blouse', 3400)],
		},
	],
	extras: [item('box', 300)],
	pricing: {
		base: { kind: 'pieces' },
		eventSale: [],
		inputs: [],
		methodRules: [
			{
				id: 'r',
				name: null,
				enabled: true,
				when: { match: 'all', conditions: [] },
				then: [{ kind: 'percentOff', amount: 25, level: null, items: [] }],
				otherwise: [],
			},
		],
		methodCombine: 'all',
		params: {},
		rules: [],
		combine: 'all',
		capAtSeparately: false,
		roundTo: 'one',
	},
	stock: { setsPossible: 3, state: 'in_stock', soldOutPieces: [], soldOutChoices: [] },
	buyable: true,
	saleWindow: null,
	...over,
});
/** A level of one piece that is always in the set. */
const one = { label: 'Piece', take: 1, choice: false, priceMode: 'difference' as const };
const choice = (over = {}) => ({ picks: {}, variants: {}, extras: [], free: {}, ...over });

describe('a set as a cart line', () => {
	it('splits the set price into piece shares (the B2.9 example) and adds extras at their price', () => {
		const line = priceBundleLine(set(), choice({ extras: ['box'] }));
		if (!line.ok) throw new Error(line.reason);
		expect(line.totalINR).toBe(14850 + 300);
		expect(line.children.map((c) => [c.role, c.key, c.priceINR])).toEqual([
			['piece', 'saree', 12300],
			['piece', 'blouse', 2550],
			['extra', 'box', 300],
		]);
	});

	it('says when a running sale event lowered the set, so coupons treat it as on sale (accounts brief F)', () => {
		const plain = priceBundleLine(set(), choice());
		if (!plain.ok) throw new Error(plain.reason);
		expect(plain.saleLowered).toBe(false);
		const base = set();
		const lowered = priceBundleLine(
			{
				...base,
				pricing: {
					...base.pricing,
					eventSale: [{ eventId: 'evt_puja', kind: 'percent', value: 10, skuPrices: {} }],
				},
			},
			choice(),
		);
		if (!lowered.ok) throw new Error(lowered.reason);
		expect(lowered.saleLowered).toBe(true);
		expect(lowered.totalINR).toBeLessThan(plain.totalINR);
	});

	it('names the sale on the set and on each piece whose money it lowered, in rupees for one set', () => {
		// A ₹2,000 saree and a ₹1,500 blouse, with a ₹100 box added.
		const pair = (setPrice: number, over: Partial<CatalogPageBundle['pricing']>, saree = {}) =>
			set({
				levels: [
					{ ...one, code: 'saree', items: [item('saree', 2000, saree)] },
					{ ...one, code: 'blouse', items: [item('blouse', 1500)] },
				],
				extras: [item('box', 100)],
				pricing: {
					...set().pricing,
					base: { kind: 'fixed', input: 'setPrice' },
					params: { setPrice },
					methodRules: [],
					capAtSeparately: true,
					...over,
				},
			});
		const sales = (bundle: CatalogPageBundle) => {
			const line = priceBundleLine(bundle, choice({ extras: ['box'] }));
			if (!line.ok) throw new Error(line.reason);
			return { set: line.sale, pieces: line.children.map((child) => [child.key, child.priceINR, child.sale]) };
		};
		const puja = { eventId: 'evt_puja', kind: 'percent' as const, value: 10, skuPrices: {} };
		const rath = { saleINR: 1600, todayINR: 1600, saleEventId: 'evt_rath' };

		// A ₹3,000 set, 10% off in the Puja sale: ₹2,700, and both pieces are the sale's. The box is not in it.
		expect(sales(pair(3000, { eventSale: [puja] }))).toEqual({
			set: { eventId: 'evt_puja', regularINR: 3100, saleINR: 2800 },
			pieces: [
				['saree', 1542.86, { eventId: 'evt_puja', regularINR: 1714.29, saleINR: 1542.86 }],
				['blouse', 1157.14, { eventId: 'evt_puja', regularINR: 1285.71, saleINR: 1157.14 }],
				['box', 100, undefined],
			],
		});
		// The saree alone is at ₹1,600 in the Rath sale, and a ₹3,000 set is still under the ₹3,100 they cost: no sale.
		expect(sales(pair(3000, {}, rath))).toEqual({
			set: undefined,
			pieces: [
				['saree', 1714.29, undefined],
				['blouse', 1285.71, undefined],
				['box', 100, undefined],
			],
		});
		// A ₹3,300 set is held to ₹3,100 by the saree's sale: the saree's money is that sale's, the blouse's is not.
		expect(sales(pair(3300, {}, rath))).toEqual({
			set: undefined,
			pieces: [
				['saree', 1771.43, { eventId: 'evt_rath', regularINR: 1885.71, saleINR: 1771.43 }],
				['blouse', 1328.57, undefined],
				['box', 100, undefined],
			],
		});
	});

	it('hands the set’s own sale on with the cart line, and none when no sale lowered it', () => {
		const lineOf = (bundle: CatalogPageBundle) => {
			const priced = priceCartLine({ slug: 'set', selected: null, bundle } as never, {
				variationId: null,
				addons: [],
				bundle: choice(),
			});
			if (!priced.ok) throw new Error(priced.reason);
			return priced.line;
		};
		const eventSale = [{ eventId: 'evt_puja', kind: 'percent' as const, value: 10, skuPrices: {} }];
		// ₹14,850 less 10% is ₹13,365.
		expect(lineOf(set({ pricing: { ...set().pricing, eventSale } }))).toMatchObject({
			basePriceINR: 13_365,
			setOnSale: true,
			sale: { eventId: 'evt_puja', regularINR: 14_850, saleINR: 13_365 },
		});
		expect(lineOf(set())).not.toHaveProperty('sale');
	});

	it('says which pieces are cloth, sold by the metre, a free one too', () => {
		const lining = item('lining', 200, { soldBy: 'metre', quantity: 20 });
		const cloth = free();
		cloth.items = cloth.items.map((row) => ({ ...row, quantity: 8, soldBy: 'metre' as const }));
		const line = priceBundleLine(
			set({
				levels: [{ ...one, code: 'lining', items: [{ ...lining, freeWith: cloth }] }],
				extras: [item('box', 300)],
			}),
			choice({ extras: ['box'] }),
		);
		if (!line.ok) throw new Error(line.reason);
		expect(line.children.map((child) => [child.productId, child.quantity, child.soldBy])).toEqual([
			['lining', 20, 'metre'],
			['pc', 8, 'metre'],
			['box', 1, undefined],
		]);
	});

	it('names no sale on a piece that costs nothing in the set', () => {
		const line = priceBundleLine(
			set({
				levels: [
					{ ...one, code: 'saree', items: [item('saree', 2000)] },
					{ ...one, code: 'bag', items: [item('bag', 300, { priceInSetINR: 0 })] },
				],
				extras: [],
				pricing: {
					...set().pricing,
					methodRules: [],
					eventSale: [{ eventId: 'evt_puja', kind: 'percent', value: 10, skuPrices: {} }],
				},
			}),
			choice(),
		);
		if (!line.ok) throw new Error(line.reason);
		expect(line.children.map((child) => [child.key, child.priceINR, child.sale?.eventId])).toEqual([
			['saree', 1800, 'evt_puja'],
			['bag', 0, undefined],
		]);
	});

	it('refuses a set that cannot be bought, a missing size and a missing free choice', () => {
		expect(priceBundleLine(set({ buyable: false }), choice())).toEqual({ ok: false, reason: 'bundle_not_on_sale' });
		const sized = set({
			levels: [
				{
					code: 'pc',
					label: 'PC',
					take: 1,
					choice: false,
					priceMode: 'difference',
					items: [item('pc', 450, { variants: [{ id: 'm', label: 'M', inStock: true }] })],
				},
			],
		});
		expect(priceBundleLine(sized, choice())).toEqual({ ok: false, reason: 'size_needed' });
		const ok = priceBundleLine(sized, choice({ variants: { pc: 'm' } }));
		expect(ok.ok && ok.children[0]?.variantLabel).toBe('M');
		const withChoice = set({
			levels: [
				{
					code: 's',
					label: 'S',
					take: 1,
					choice: false,
					priceMode: 'difference',
					items: [item('s', 9000, { freeWith: free({ given: false, take: 'exactly', count: 1 }) })],
				},
			],
		});
		expect(priceBundleLine(withChoice, choice())).toEqual({ ok: false, reason: 'free_choice_needed' });
		const picked = priceBundleLine(withChoice, choice({ free: { s: [{ productId: 'pc', variantId: null }] } }));
		expect(picked.ok && picked.children.map((c) => [c.role, c.parentKey, c.priceINR])).toEqual([
			['piece', null, 6750],
			['free', 's', 0],
		]);
	});

	it('gives a product its free items: given ones by themselves, a choice as asked', () => {
		expect(productFreeChildren(free(), [])).toMatchObject({
			ok: true,
			children: [{ role: 'free', productId: 'pc', priceINR: 0 }],
		});
		expect(productFreeChildren(free({ given: false, take: 'upto', count: 1, min: 0 }), [])).toEqual({
			ok: true,
			children: [],
		});
		expect(freeItemsFor(free({ given: false, take: 'exactly', count: 1, min: 1 }), [])).toBeNull();
		expect(productFreeChildren(null, [])).toEqual({ ok: true, children: [] });
	});
});

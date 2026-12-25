import { AdminCartLine, PriceZone, type CartViewLine, type ProductVariant, ZoneRule } from '@saha-textile/contracts';
import { zonePriceFor, type ZoneLineFacts } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AdminCartService } from '../src/admin-orders/admin-cart.service';
import { CartLinesService } from '../src/cart/cart-lines.service';
import { pricedRow, skuView } from '../src/catalog/catalog-read-model';
import { counterLines } from '../src/counter/counter-sales.service';
import { SalePriceBook } from '../src/events/sale-price-book';

/**
 * An order line names the sale event it was sold in (the commission rules and Insights read it there). The price and
 * its event come from one answer of the sale price book and travel together from there to the line: a saree of ₹2,000
 * at 20% off in the Puja sale is ₹1,600, regular ₹2,000, in that sale. A price the sale did not set names none.
 */
const PUJA = { eventId: 'evt_puja', regularINR: 2_000, saleINR: 1_600 };

const row = (over: Partial<ProductVariant> = {}): ProductVariant =>
	({
		id: 'v_1',
		productId: 'p_saree',
		sku: 'SAR-1',
		priceINR: 2_000,
		salePriceINR: null,
		compareAtPriceINR: null,
		status: 'live',
		stock: { tracked: true, quantity: 5, held: 0 },
		...over,
	}) as ProductVariant;

const HOUR = 3_600_000;
/** A book of one published sale that gives the saree 20% off (or another rule). */
async function bookOf(rule: { kind: 'percent' | 'fixed'; value: number }) {
	const now = Date.now();
	const book = new SalePriceBook(
		{
			listPublished: async () => [
				{
					id: 'evt_puja',
					type: 'sale',
					startsAt: new Date(now - HOUR).toISOString(),
					endsAt: new Date(now + HOUR).toISOString(),
					sale: {
						categories: [],
						tags: [],
						products: [{ productId: 'p_saree', rule: { ...rule, skuPrices: {} } }],
						includeSets: false,
					},
				},
			],
		} as never,
		{} as never,
		{ tree: async () => [] } as never,
	);
	await book.refresh();
	return book;
}

describe('the sale price book’s answer', () => {
	it('lays the sale and its event over the row together, against the product’s own price', async () => {
		const book = await bookOf({ kind: 'percent', value: 20 });
		expect(book.overlay(row())).toMatchObject({ salePriceINR: 1_600, sale: PUJA });
		// The shop's own lower price of ₹1,900 is what the sale is taken off.
		expect(book.overlay(row({ salePriceINR: 1_900 }))).toMatchObject({
			salePriceINR: 1_520,
			sale: { eventId: 'evt_puja', regularINR: 1_900, saleINR: 1_520 },
		});
	});

	it('names no event when the sale price is no lower than the product’s own', async () => {
		const book = await bookOf({ kind: 'fixed', value: 2_000 });
		expect(book.overlay(row())).not.toHaveProperty('sale');
		expect(book.overlay(row()).salePriceINR).toBeNull();
	});

	it('reaches the shop’s product rows, and a row no sale touches has none', async () => {
		const inSale = (await bookOf({ kind: 'percent', value: 20 })).overlay(row());
		expect(pricedRow(inSale, false)).toMatchObject({ sellingINR: 1_600, sale: PUJA });
		expect(skuView(inSale, false)).toMatchObject({ sellingINR: 1_600, sale: PUJA });
		expect(pricedRow(row(), false)).not.toHaveProperty('sale');
		expect(skuView(row(), false)).not.toHaveProperty('sale');
	});
});

/** The saree's page, in the sale or not. */
const page = (inSale: boolean) => ({
	bundle: null,
	variants: [],
	selected: {
		sku: 'SAR-1',
		sellingINR: inSale ? 1_600 : 2_000,
		...(inSale ? { sale: PUJA } : {}),
		mrpINR: null,
		quantity: 5,
		buyable: true,
	},
	optionGroups: [
		{
			code: 'stitching',
			role: 'named_add_on',
			label: 'Blouse',
			defaultTermCode: 'none',
			terms: [
				{ code: 'none', label: 'No stitching', priceDeltaINR: 0, requiresMeasurements: false },
				{ code: 'basic', label: 'Basic stitching', priceDeltaINR: 800, requiresMeasurements: false },
			],
		},
	],
	measurements: null,
	soldBy: 'piece',
	metre: null,
	madeToOrder: false,
	gallery: [],
});

describe('the shopper’s bag', () => {
	const bag = async (inSale: boolean): Promise<CartViewLine> => {
		const lines = new CartLinesService(
			{} as never,
			{} as never,
			{ cartRead: async () => ({ slug: 'saree', title: 'Saree', page: page(inSale) }) } as never,
			{} as never,
			{} as never,
		);
		const view = lines as unknown as { lineView(line: object, reach: string): Promise<CartViewLine> };
		return view.lineView({ id: 'l1', productId: 'p_saree', variationId: null, quantity: 1, addons: [] }, 'website');
	};

	it('carries the sale that set the line’s price', async () => {
		expect(await bag(true)).toMatchObject({ basePriceINR: 1_600, sale: PUJA });
		expect(await bag(false)).not.toHaveProperty('sale');
	});
});

describe('the staff and counter cart', () => {
	const zone = PriceZone.parse({
		id: 'zone_w',
		code: 'WHOLESALE',
		name: 'Wholesale',
		status: 'live',
		rules: [
			ZoneRule.parse({
				id: 'all',
				scope: { tier: 'allProducts' },
				price: { kind: 'percentOffBase', base: 'currentSaleOrRegular', percent: 10 },
			}),
		],
	});
	/** `factsInSale`: what the second reading, made for zone rules, says of the sale. */
	const cart = (inSale: boolean, factsInSale = inSale) =>
		new AdminCartService(
			{ cartRead: async () => ({ slug: 'saree', title: 'Saree', page: page(inSale) }) } as never,
			{
				factsFor: async () => [
					{
						facts: {
							productId: 'p_saree',
							sku: 'SAR-1',
							categoryPaths: [],
							regularSellingINR: 2_000,
							currentSaleINR: factsInSale ? 1_600 : null,
							mrpINR: null,
							purchaseCostINR: null,
							quantity: 1,
							metres: null,
							orderGoodsINR: 2_000,
						} satisfies ZoneLineFacts,
						...(factsInSale ? { sale: PUJA } : {}),
					},
				],
				price: zonePriceFor,
			} as never,
			{ convert: async () => ({ currency: 'INR', rateFromINR: 1, markupPercent: 0, amount: 0 }) } as never,
			{
				findById: async (id: string) => ({
					id,
					roles: { customer: { zoneId: id === 'biz_w' ? 'zone_w' : 'zone_later' } },
				}),
			} as never,
			{ findById: async (id: string) => (id === 'zone_w' ? zone : { ...zone, status: 'draft' }) } as never,
			{} as never,
		);
	const price = async (service: AdminCartService, buyer: object | null, stitching = false) => {
		const view = await service.price({
			buyer,
			currency: 'INR',
			lines: [
				{
					productId: 'p_saree',
					variationId: null,
					quantity: 1,
					addons: stitching ? [{ code: 'stitching', value: 'basic' }] : [],
				},
			],
		} as never);
		return view.lines[0] as AdminCartLine;
	};

	it('carries the sale that set the price, stitching or not', async () => {
		expect(await price(cart(true), null)).toMatchObject({ unitPriceINR: 1_600, sale: PUJA });
		expect(await price(cart(true), null, true)).toMatchObject({ unitPriceINR: 2_400, sale: PUJA });
		expect(await price(cart(false), null)).not.toHaveProperty('sale');
	});

	it('names none where a business’s zone rule priced the line, and the sale for a business that pays the shop price', async () => {
		// 10% off the sale price: ₹1,440, the zone's price, not the sale's.
		const zoned = await price(cart(true), { kind: 'business', businessId: 'biz_w' });
		expect(zoned).toMatchObject({ unitPriceINR: 1_440 });
		expect(zoned).not.toHaveProperty('sale');
		// Its zone is not live yet, so it pays ₹1,600 as the shop does; the reading that priced it names the sale.
		const retail = { kind: 'business', businessId: 'biz_later' };
		expect(await price(cart(true), retail)).toMatchObject({ unitPriceINR: 1_600, sale: PUJA });
		// The sale ended between the two readings: ₹2,000 is charged, so no sale is named, whatever the page said.
		const ended = await price(cart(true, false), retail);
		expect(ended).toMatchObject({ unitPriceINR: 2_000 });
		expect(ended).not.toHaveProperty('sale');
	});
});

describe('a set’s pieces in the bag and in the staff and counter cart', () => {
	const piece = (key: string, sellingINR: number, over: object = {}) => ({
		key,
		productId: key,
		slug: key,
		title: key,
		sku: key,
		image: null,
		mrpINR: null,
		sellingINR,
		saleINR: null,
		priceInSetINR: sellingINR,
		todayINR: sellingINR,
		quantity: 1,
		soldBy: 'piece',
		inStock: true,
		available: 5,
		variantId: null,
		variantLabel: null,
		variants: [],
		freeWith: null,
		...over,
	});
	// ₹3,300, and never more than the pieces bought separately: ₹3,100 while the saree is at ₹1,600.
	const set = {
		...page(false),
		selected: null,
		bundle: {
			heading: 'components',
			levels: [
				piece('p_saree', 2_000, { saleINR: 1_600, todayINR: 1_600, saleEventId: 'evt_puja' }),
				piece('p_shawl', 1_500),
			].map((item) => ({
				code: item.key,
				label: '',
				take: 1,
				choice: false,
				priceMode: 'included',
				items: [item],
			})),
			extras: [piece('p_lining', 200, { soldBy: 'metre', quantity: 20, mrpINR: 240 })],
			pricing: {
				base: { kind: 'fixed', input: 'setPrice' },
				eventSale: [],
				inputs: [],
				methodRules: [],
				methodCombine: 'all',
				params: { setPrice: 3_300 },
				rules: [],
				combine: 'all',
				capAtSeparately: true,
				roundTo: 'one',
			},
			stock: { setsPossible: 5, state: 'in_stock', soldOutPieces: [], soldOutChoices: [] },
			buyable: true,
			saleWindow: null,
		},
	};
	const catalog = { cartRead: async () => ({ slug: 'set', title: 'Set', page: set }) } as never;
	const none = {} as never;
	const named = [
		[1_771.43, { eventId: 'evt_puja', regularINR: 1_885.71, saleINR: 1_771.43 }],
		[1_328.57, undefined],
	];

	/** The set's children as the bag shows them, then as the staff and counter cart does. */
	const childrenOf = async (extras: string[] = []) => {
		const line = {
			productId: 'p_set',
			quantity: 1,
			addons: [],
			bundle: { picks: {}, variants: {}, extras, free: {} },
		};
		const bag = new CartLinesService(none, none, catalog, none, none) as unknown as {
			lineView(line: object, reach: string): Promise<CartViewLine>;
		};
		const shown = await bag.lineView({ id: 'l1', ...line }, 'website');
		const staff = await new AdminCartService(
			catalog,
			none,
			{ convert: async () => ({ currency: 'INR', rateFromINR: 1, markupPercent: 0, amount: 0 }) } as never,
			none,
			none,
			none,
		).price({
			buyer: null,
			currency: 'INR',
			lines: [{ ...line, variationId: null }],
		} as never);
		return [shown.children, staff.lines[0]?.children ?? []];
	};

	it('carry the sale that lowered them, and a piece in no sale none', async () => {
		for (const children of await childrenOf())
			expect(children.map((child) => [child.priceINR, child.sale])).toEqual(named);
	});

	it('say which are cloth, sold by the metre', async () => {
		for (const children of await childrenOf(['p_lining']))
			expect(children.map((child) => [child.productId, child.quantity, child.soldBy])).toEqual([
				['p_saree', 1, undefined],
				['p_shawl', 1, undefined],
				['p_lining', 20, 'metre'],
			]);
	});
});

describe('a counter bill’s order line', () => {
	const sold = (over: Record<string, unknown> = {}) =>
		counterLines(
			[
				AdminCartLine.parse({
					lineId: 'l1',
					productId: 'p_saree',
					variationId: null,
					title: 'Saree',
					sku: 'SAR-1',
					quantity: 1,
					imageUrl: null,
					unitPriceINR: 1_600,
					unitPrice: 1_600,
					lineTotal: 1_600,
					lineTotalINR: 1_600,
					zonePrice: null,
					problem: null,
					...over,
				}),
			],
			'2026-12-26T06:30:00.000Z',
			null,
		)[0];

	it('keeps the regular price, the sale price and the sale event together', () => {
		expect(sold({ sale: PUJA })?.pricing).toMatchObject({
			regularUnitINR: 2_000,
			saleUnitINR: 1_600,
			saleEventId: 'evt_puja',
		});
		// Stitching for ₹800 is no part of the sale: the regular and the sale price are the saree's own.
		expect(sold({ sale: PUJA, unitPriceINR: 2_400 })?.pricing).toMatchObject({
			regularUnitINR: 2_000,
			saleUnitINR: 1_600,
		});
		expect(sold()?.pricing).toMatchObject({ regularUnitINR: 1_600, saleUnitINR: null, saleEventId: null });
	});
});

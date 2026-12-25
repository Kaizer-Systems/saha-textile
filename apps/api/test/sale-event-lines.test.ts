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

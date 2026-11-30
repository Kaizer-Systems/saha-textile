import type { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { buildSalesRows, INSIGHT_PRICE_BAND_LIMITS, type InsightRowContext } from '../src';

/** Business Insights brief, "How the numbers are made": one summary row per sold line. */

const line = (over: Record<string, unknown> = {}) => ({
	lineId: 'l1',
	productId: 'p1',
	variationId: 'v1',
	title: { en: 'Red Katan Banarasi' },
	sku: 'BAN-1',
	quantity: 2,
	unitPriceINR: 5000,
	unitPricePaid: 5000,
	lineTotalINR: 10000,
	lineTotalPaid: 10000,
	couponINR: 500,
	categoryIds: ['katan'],
	mainCategoryId: 'katan',
	role: 'product',
	...over,
});

const order = (over: Record<string, unknown> = {}) =>
	({
		id: 'o1',
		orderNumber: 'ST-1',
		userId: null,
		currency: 'INR',
		lines: [line()],
		coupons: [{ code: 'PUJA10' }],
		channel: 'shop',
		gateway: 'ccavenue',
		buyer: { kind: 'person', customerId: 'c1', businessId: null },
		addresses: {
			delivery: {
				city: 'Kolkata',
				state: 'West Bengal',
				subdivisionCode: 'IN-WB',
				postalCode: '700001',
				countryCode: 'in',
			},
		},
		shipping: { chargeINR: 100 },
		...over,
	}) as unknown as Order;

const ctx = (over: Partial<InsightRowContext> = {}): InsightRowContext => ({
	placedAt: new Date('2026-11-28T15:00:00Z'), // 20:30 on Saturday 28 Nov in India
	firstOrder: true,
	categoryPath: (id) => (id === 'katan' ? ['sarees', 'banarasi', 'katan'] : [id]),
	kindLevel: 2,
	product: () => ({ soldBy: 'piece', categoryIds: ['katan'], terms: { fabric: 'silk', colour: 'gold' } }),
	variantTerms: () => ({ colour: 'red' }),
	attributeRoles: { fabric: 'fabric', colour: 'colour', occasion: 'occasion' },
	supplierOf: () => 'sup1',
	averageCost: () => 2600,
	payment: { method: 'gateway', feesINR: 200 },
	defaultGstPercent: 5,
	...over,
});

describe('price bands', () => {
	// The API's insights-sales test holds these equal to the contracts' list (core takes only types from there).
	it('rise, and the last one has no upper limit', () => {
		const limits = INSIGHT_PRICE_BAND_LIMITS.map((band) => band.below);
		expect(limits.slice(0, -1)).toEqual([1500, 3000, 5000, 8000]);
		expect(limits.at(-1)).toBeNull();
	});
});

describe('buildSalesRows', () => {
	it('carries the day, every grouping and the summed parts of a line', () => {
		const [row] = buildSalesRows(order(), ctx());
		expect(row).toMatchObject({
			key: 'o1:l1',
			date: '2026-11-28',
			dims: {
				orderId: 'o1',
				customerId: 'c1',
				customerType: 'new',
				productId: 'p1',
				variantId: 'v1',
				categoryId: 'katan',
				categoryPath: ['sarees', 'banarasi', 'katan'],
				kindId: 'banarasi',
				fabric: 'silk',
				colour: 'red',
				occasion: null,
				state: 'WB',
				stateName: 'West Bengal',
				city: 'Kolkata',
				postalCode: '700001',
				country: 'IN',
				market: 'india',
				channel: 'shop',
				payment: 'gateway',
				gateway: 'ccavenue',
				currency: 'INR',
				priceBand: '3000_5000',
				saleEventId: null,
				coupons: ['PUJA10'],
				supplierId: 'sup1',
				hour: 20,
				weekday: 5,
				week: '2026-11-23',
				month: '2026-11',
				quarter: '2026-Q3',
				fy: 2026,
			},
		});
		expect(row?.metrics).toEqual({
			sales: 9500,
			taxable: 9500 - (9500 * 5) / 105,
			gst: (9500 * 5) / 105,
			coupon: 500,
			saleDiscount: 0,
			pieces: 2,
			quantity: 2,
			cost: 5200,
			costKnown: 0,
			shipping: 100,
			fees: 200,
			markup: 0,
		});
	});

	it('takes tax, cost and sale prices from the line when it has them', () => {
		const [row] = buildSalesRows(
			order({
				lines: [
					line({
						tax: { taxINR: 300, ratePercent: 5 },
						unitCostINR: 2000,
						pricing: { regularUnitINR: 6000, saleEventId: 'ev1' },
					}),
				],
			}),
			ctx({ firstOrder: false }),
		);
		expect(row?.metrics).toMatchObject({ gst: 300, cost: 4000, costKnown: 1, saleDiscount: 2000 });
		expect(row?.dims).toMatchObject({ customerType: 'returning', saleEventId: 'ev1' });
	});

	it('uses the line rate, then the default, when there is no tax amount', () => {
		const [row] = buildSalesRows(order({ lines: [line({ tax: { taxINR: null, ratePercent: 12 } })] }), ctx());
		expect(row?.metrics.gst).toBeCloseTo((9500 * 12) / 112);
	});

	it('leaves out a set line, splits shipping by value and counts a metre line as one piece', () => {
		const rows = buildSalesRows(
			order({
				lines: [
					line({ lineId: 'set', role: 'bundle', lineTotalINR: 0, couponINR: 0 }),
					line({ lineId: 'a', lineTotalINR: 3000, couponINR: 0 }),
					line({ lineId: 'b', lineTotalINR: 1000, couponINR: 0 }),
				],
			}),
			ctx({ product: () => ({ soldBy: 'metre', categoryIds: [], terms: {} }) }),
		);
		expect(rows.map((row) => row.dims.lineId)).toEqual(['a', 'b']);
		expect(rows.map((row) => row.metrics.shipping)).toEqual([75, 25]);
		expect(rows[0]?.metrics.pieces).toBe(1);
		expect(rows[0]?.dims.priceBand).toBe('3000_5000');
	});

	it('shares costs evenly when every line is free, and reads a missing line id by position', () => {
		const rows = buildSalesRows(
			order({
				lines: [
					line({ lineId: undefined, lineTotalINR: 0, couponINR: 0, role: 'free' }),
					line({ lineId: undefined, lineTotalINR: 0, couponINR: 0 }),
				],
			}),
			ctx(),
		);
		expect(rows.map((row) => row.dims.lineId)).toEqual(['0', '1']);
		expect(rows.map((row) => row.metrics.fees)).toEqual([100, 100]);
		expect(rows[0]?.dims.priceBand).toBe('under_1500');
	});

	it('falls back through the category sources and copes with a shallow tree', () => {
		const viaLine = buildSalesRows(
			order({ lines: [line({ mainCategoryId: null, categoryIds: ['tant'] })] }),
			ctx({ kindLevel: 4 }),
		);
		expect(viaLine[0]?.dims).toMatchObject({ categoryId: 'tant', kindId: 'tant' });
		const viaProduct = buildSalesRows(
			order({ lines: [line({ mainCategoryId: undefined, categoryIds: [] })] }),
			ctx(),
		);
		expect(viaProduct[0]?.dims.categoryId).toBe('katan');
		const none = buildSalesRows(
			order({ lines: [line({ mainCategoryId: null, categoryIds: [], variationId: null })] }),
			ctx({ product: () => null }),
		);
		expect(none[0]?.dims).toMatchObject({
			categoryId: null,
			categoryPath: [],
			kindId: null,
			variantId: null,
			supplierId: null,
			fabric: null,
			colour: null,
		});
		expect(none[0]?.metrics).toMatchObject({ pieces: 2, cost: 0, costKnown: 0 });
	});

	it('reads a missing role, an unknown average cost and no product terms as empty', () => {
		const [row] = buildSalesRows(
			order(),
			ctx({
				averageCost: () => null,
				variantTerms: () => ({}),
				product: () => ({ soldBy: 'piece', categoryIds: [], terms: {} }),
				attributeRoles: { fabric: null, colour: 'colour', occasion: null },
			}),
		);
		expect(row?.metrics.cost).toBe(0);
		expect(row?.dims).toMatchObject({ fabric: null, colour: null });
	});

	it('names the customer from the user or the business, or no one', () => {
		const viaUser = buildSalesRows(order({ buyer: { kind: 'person', customerId: null }, userId: 'u9' }), ctx());
		expect(viaUser[0]?.dims.customerId).toBe('u9');
		const viaBusiness = buildSalesRows(
			order({ buyer: { kind: 'business', customerId: null, businessId: 'b2' } }),
			ctx(),
		);
		expect(viaBusiness[0]?.dims.customerId).toBe('business:b2');
		const noOne = buildSalesRows(order({ buyer: undefined }), ctx());
		expect(noOne[0]?.dims.customerId).toBeNull();
	});

	it('reads the delivery place from the address, the shipping country or India', () => {
		const abroad = buildSalesRows(
			order({
				currency: 'USD',
				currencyRecord: { markupPercent: 6 },
				gateway: undefined,
				addresses: { delivery: { state: 'California', countryCode: 'us' } },
				shipping: undefined,
			}),
			ctx(),
		);
		expect(abroad[0]?.dims).toMatchObject({
			country: 'US',
			market: 'abroad',
			state: 'CALIFORNIA',
			city: null,
			postalCode: null,
			gateway: null,
		});
		expect(abroad[0]?.metrics).toMatchObject({ markup: 570, shipping: 0 });
		const noRecord = buildSalesRows(
			order({ currency: 'GBP', addresses: undefined, shipping: { deliveryCountry: 'gb' } }),
			ctx(),
		);
		expect(noRecord[0]?.dims).toMatchObject({ country: 'GB', state: null, stateName: null });
		expect(noRecord[0]?.metrics.markup).toBe(0);
		const bare = buildSalesRows(order({ addresses: { delivery: {} }, shipping: {} }), ctx());
		expect(bare[0]?.dims.country).toBe('IN');
	});

	it('puts expensive pieces in the top band', () => {
		const [row] = buildSalesRows(
			order({ lines: [line({ quantity: 1, lineTotalINR: 12000, couponINR: 0 })] }),
			ctx(),
		);
		expect(row?.dims.priceBand).toBe('over_8000');
	});
});

import type { AbroadOrderPolicy, GstLut, Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { HSN_RATES, buildSalesRows, INSIGHT_PRICE_BAND_LIMITS, type InsightRowContext } from '../src';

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
	// A silk saree (HSN chapter 50: 5% in RS-HSN-RATES).
	product: () => ({
		soldBy: 'piece',
		categoryIds: ['katan'],
		terms: { fabric: 'silk', colour: 'gold' },
	}),
	variantTerms: () => ({ colour: 'red' }),
	attributeRoles: { fabric: 'fabric', colour: 'colour', occasion: 'occasion' },
	supplierOf: () => 'sup1',
	averageCost: () => 2600,
	payment: { method: 'gateway', feesINR: 200 },
	invoiced: () => null,
	taxSetup: { registrationAt: () => null, shipping: null },
	hsnOf: () => '5007',
	gstRates: HSN_RATES.entries,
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
	it('counts an order keyed later on its own day and in no hour, for nobody knows its time', () => {
		const [row] = buildSalesRows(
			order({ orderedOn: '2026-11-28' }),
			ctx({ placedAt: new Date('2026-11-27T18:30:00Z') }), // the first moment of 28 November in India
		);
		expect(row?.date).toBe('2026-11-28');
		expect(row?.dims).toMatchObject({ hour: null, weekday: 5, month: '2026-11' });
	});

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
			measured: 2,
			cost: 5200,
			costKnown: 0,
			shipping: 100,
			// ₹100 of delivery, taxed at the saree's 5%.
			shippingGst: expect.closeTo((100 * 5) / 105),
			fees: 200,
			markup: 0,
		});
	});

	it('sells only the pieces that go: one of three left out, and a line left out whole', () => {
		const rows = buildSalesRows(
			order({
				lines: [
					// Three at ₹1,000 less a ₹100 coupon, ₹1,200 before the sale; one was not in stock.
					line({
						quantity: 3,
						unitPriceINR: 1000,
						lineTotalINR: 3000,
						couponINR: 100,
						pricing: { regularUnitINR: 1200 },
						unitCostINR: 400,
						leftOut: [{ quantity: 1 }],
					}),
					line({ lineId: 'l2', quantity: 1, lineTotalINR: 5000, couponINR: 0, leftOut: [{ quantity: 1 }] }),
				],
			}),
			ctx(),
		);
		expect(rows).toHaveLength(1);
		// ₹2,900 for three: ₹966.67 goes back for the one, and the whole delivery charge stays with the two.
		expect(rows[0]?.metrics).toMatchObject({
			sales: 1933.33,
			pieces: 2,
			quantity: 2,
			measured: 2,
			saleDiscount: 400,
			cost: 800,
			shipping: 100,
		});
		expect(rows[0]?.metrics.coupon).toBeCloseTo(66.67, 2);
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

	it('counts what the sale took off, whatever was added to the line', () => {
		// A ₹2,000 saree at ₹1,600 in the sale, with ₹800 of stitching: ₹400 off, not the nothing that ₹2,400 reads as.
		const discountOf = (pricing: object, unitPriceINR: number) =>
			buildSalesRows(
				order({ lines: [line({ quantity: 1, unitPriceINR, lineTotalINR: unitPriceINR, pricing })] }),
				ctx(),
			)[0]?.metrics.saleDiscount;
		expect(discountOf({ regularUnitINR: 2000, saleUnitINR: 1600, saleEventId: 'ev1' }, 2400)).toBe(400);
		// A business's own price, below the shop's, is counted against the price charged as before.
		expect(discountOf({ regularUnitINR: 2000, saleUnitINR: null, saleEventId: null }, 1800)).toBe(200);
	});

	it('uses the line rate, then the dated rate list, when there is no tax amount', () => {
		const [row] = buildSalesRows(order({ lines: [line({ tax: { taxINR: null, ratePercent: 12 } })] }), ctx());
		expect(row?.metrics.gst).toBeCloseTo((9500 * 12) / 112);
	});

	it('takes a line with no stored rate at the rate in force on the order’s day for its HSN and price (owner lock)', () => {
		const garment = (placedAt: string, hsn: string | null, soldBy: 'piece' | 'metre' = 'piece') =>
			buildSalesRows(
				order({ lines: [line({ tax: { hsn, taxINR: null, ratePercent: null } })] }),
				ctx({
					placedAt: new Date(placedAt),
					product: () => ({ soldBy, categoryIds: ['katan'], terms: {} }),
					hsnOf: () => null,
				}),
			)[0]?.metrics.gst;
		// A ₹9,500 kurta (chapter 62): 12% above ₹1,000 up to 21 Sep 2025, 18% above ₹2,500 from 22 Sep 2025.
		expect(garment('2025-09-21T06:00:00Z', '6204')).toBeCloseTo((9500 * 12) / 112);
		expect(garment('2025-09-22T06:00:00Z', '6204')).toBeCloseTo((9500 * 18) / 118);
		// Fabric is priced by the metre; chapter 50 is 5% at any price.
		expect(garment('2025-09-22T06:00:00Z', '5007', 'metre')).toBeCloseTo((9500 * 5) / 105);
		// No HSN anywhere, or none the list covers: no GST taken out.
		expect(garment('2025-09-22T06:00:00Z', null)).toBe(0);
		const unknownProduct = buildSalesRows(
			order({ lines: [line({ tax: { hsn: null, taxINR: null, ratePercent: null } })] }),
			ctx({ product: () => null, hsnOf: () => null }),
		);
		expect(unknownProduct[0]?.metrics.gst).toBe(0);
	});

	it('reads the tax its issued invoice charges, whatever the rate list says', () => {
		// The invoice bills both pieces at ₹9,500 with no tax: an export under a letter of undertaking.
		const zero = buildSalesRows(order(), ctx({ invoiced: () => ({ taxINR: 0, totalINR: 9500 }) }));
		expect(zero[0]?.metrics).toMatchObject({ sales: 9500, gst: 0, taxable: 9500 });
		// The invoice billed three at ₹14,250 with ₹678.57 of tax; one was cancelled since: two thirds of it.
		const part = buildSalesRows(order(), ctx({ invoiced: () => ({ taxINR: 678.57, totalINR: 14250 }) }));
		expect(part[0]?.metrics.gst).toBeCloseTo(452.38);
		const free = buildSalesRows(order(), ctx({ invoiced: () => ({ taxINR: 0, totalINR: 0 }) }));
		expect(free[0]?.metrics.gst).toBe(0);
	});

	it('takes no GST out of an export before its invoice only when the invoice will charge none', () => {
		const abroad = (policy: AbroadOrderPolicy, lut: GstLut | null) =>
			buildSalesRows(
				order({ addresses: { delivery: { city: 'New York', country: 'United States', countryCode: 'US' } } }),
				ctx({
					taxSetup: {
						registrationAt: () => ({ terms: [], lut }),
						shipping: { abroadPolicy: policy, homeCountry: 'IN' },
					},
				}),
			)[0]?.metrics.gst;
		const inForce = { arn: 'AD190326000001X', validTill: '2027-03-31' };
		expect(abroad('standardExport', inForce)).toBe(0);
		// With no letter in force it leaves on payment of IGST; with export off it is an Indian invoice like any other.
		expect(abroad('standardExport', null)).toBeCloseTo((9500 * 5) / 105);
		expect(abroad('standardExport', { ...inForce, validTill: '2026-11-27' })).toBeCloseTo((9500 * 5) / 105);
		expect(abroad('exportOffIndianInvoice', inForce)).toBeCloseTo((9500 * 5) / 105);
	});

	it('takes the GST out of the delivery charged at the highest rate among the goods it carries', () => {
		// ₹118 of delivery on a saree at 5% (₹3,150) and a kurta at 18% (₹1,180): the whole of it is taxed at 18%.
		const rows = buildSalesRows(
			order({
				shipping: { chargeINR: 118, deliveryCountry: 'IN' },
				lines: [
					line({ lineId: 'a', lineTotalINR: 3150, couponINR: 0, tax: { taxINR: null, ratePercent: 5 } }),
					line({ lineId: 'b', lineTotalINR: 1180, couponINR: 0, tax: { taxINR: null, ratePercent: 18 } }),
				],
			}),
			ctx(),
		);
		const total = (field: 'shipping' | 'shippingGst') => rows.reduce((sum, row) => sum + row.metrics[field], 0);
		expect(total('shipping')).toBeCloseTo(118);
		expect(total('shippingGst')).toBeCloseTo(18);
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
	});

	it('works a cut of fabric out per metre: 5.5 m at ₹400, its regular price ₹500 (R4-08)', () => {
		// 5.5 m is 55 tenths. 5.5 × ₹400 = ₹2,200; the sale took 5.5 × ₹100 = ₹550 off; it cost 55 × ₹30 = ₹1,650.
		const [row] = buildSalesRows(
			order({
				lines: [
					line({
						quantity: 55,
						unitPriceINR: 400,
						lineTotalINR: 2200,
						couponINR: 0,
						unitCostINR: 30,
						pricing: { regularUnitINR: 500 },
					}),
				],
			}),
			ctx({ product: () => ({ soldBy: 'metre', categoryIds: ['katan'], terms: {} }) }),
		);
		expect(row?.metrics).toMatchObject({
			sales: 2200,
			saleDiscount: 550,
			pieces: 1,
			quantity: 55,
			measured: 5.5,
			cost: 1650,
		});
		// The band is of the price per metre, ₹400, as stock and purchases read it; never ₹2,200 for the cut.
		expect(row?.dims.priceBand).toBe('under_1500');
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

	it('gives a State named only in words the code its PIN shows, so one State is one row (ins-d30)', () => {
		const words = order({
			addresses: {
				delivery: { city: 'Kolkata', state: 'West Bengal', postalCode: '700001', countryCode: 'in' },
			},
		});
		const pinKnown = ctx({
			place: () => ({ state: 'IN-WB', city: 'Kolkata', at: [88.36, 22.57], cityAt: [88.36, 22.57] }),
		});
		expect(buildSalesRows(words, pinKnown)[0]?.dims).toMatchObject({ state: 'WB', stateName: 'West Bengal' });
		// The code typed on the address wins over the reference.
		expect(buildSalesRows(order(), pinKnown)[0]?.dims.state).toBe('WB');
		// Nothing known about the PIN: the words, as before.
		expect(buildSalesRows(words, ctx({ place: () => null }))[0]?.dims.state).toBe('WEST BENGAL');
	});

	it('puts expensive pieces in the top band', () => {
		const [row] = buildSalesRows(
			order({ lines: [line({ quantity: 1, lineTotalINR: 12000, couponINR: 0 })] }),
			ctx(),
		);
		expect(row?.dims.priceBand).toBe('over_8000');
	});
});

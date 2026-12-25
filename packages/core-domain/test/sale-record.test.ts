import { describe, expect, it } from 'vitest';

import { saleRecordOf } from '../src/events/sale-record';
import type { PaidSaleLine } from '../src/ports/order.repository';

/** A saree of ₹2,000 at ₹1,600 in the sale, one sold. */
const line = (over: Partial<PaidSaleLine> = {}): PaidSaleLine => ({
	orderId: 'o1',
	lineId: 'l1',
	productId: 'p_saree',
	title: 'Tant saree',
	sku: 'SAR',
	soldBy: 'piece',
	quantity: 1,
	lineTotalINR: 1_600,
	regularUnitINR: 2_000,
	saleUnitINR: 1_600,
	set: null,
	...over,
});
const price = (productId: string, sku: string, normalINR: number, saleINR: number) => ({
	productId,
	productTitle: productId,
	sku,
	normalINR,
	saleINR,
});

describe('what a sale sold', () => {
	it('gives every SKU of the sale its row, sold or not, and counts each order once', () => {
		const record = saleRecordOf(
			[price('p_saree', 'SAR', 2_000, 1_600), price('p_shawl', 'SHL', 1_500, 1_200)],
			// Three sarees in two orders, one with ₹800 of stitching: the money is all of it, the discount the sale's.
			[line({ quantity: 2, lineTotalINR: 3_200 }), line({ orderId: 'o2', lineTotalINR: 2_400 })],
		);
		expect(record).toEqual({
			rows: [
				{ ...price('p_saree', 'SAR', 2_000, 1_600), unitsSold: 3, revenueINR: 5_600, discountINR: 1_200 },
				{ ...price('p_shawl', 'SHL', 1_500, 1_200), unitsSold: 0, revenueINR: 0, discountINR: 0 },
			],
			orders: 2,
			unitsSold: 3,
			revenueINR: 5_600,
			discountINR: 1_200,
		});
	});

	it('counts a cut of cloth as one, and its discount by the metre', () => {
		const cloth = {
			productId: 'p_silk',
			sku: 'SLK',
			soldBy: 'metre' as const,
			regularUnitINR: 200,
			saleUnitINR: 160,
		};
		const record = saleRecordOf(
			[price('p_silk', 'SLK', 200, 160)],
			[
				line({ ...cloth, quantity: 23, lineTotalINR: 368 }),
				line({ ...cloth, lineId: 'l2', quantity: 15, lineTotalINR: 240 }),
			],
		);
		// 2.3 m and 1.5 m: ₹608 of the ₹760 they are worth.
		expect(record).toMatchObject({ orders: 1, unitsSold: 2, revenueINR: 608, discountINR: 152 });
	});

	it('counts a set once with its pieces’ money, and a piece whose own sale lowered another set in the piece’s row', () => {
		const set = { lineId: 's1', productId: 'p_set', title: 'Puja set', sku: 'SET', quantity: 2 };
		const record = saleRecordOf(
			[price('p_saree', 'SAR', 2_000, 1_600), price('p_set', 'SET', 3_000, 2_700)],
			[
				// Two sets of ₹3,000 at ₹2,700, the saree's share and the shawl's.
				line({ set, quantity: 2, lineTotalINR: 3_085.72, regularUnitINR: 1_714.29, saleUnitINR: 1_542.86 }),
				line({
					set,
					lineId: 'l2',
					productId: 'p_shawl',
					sku: 'SHL',
					quantity: 2,
					lineTotalINR: 2_314.28,
					regularUnitINR: 1_285.71,
					saleUnitINR: 1_157.14,
				}),
				line({ lineId: 'l3', lineTotalINR: 1_771.43, regularUnitINR: 1_885.71, saleUnitINR: 1_771.43 }),
			],
		);
		expect(record.rows).toMatchObject([
			{ sku: 'SAR', unitsSold: 1, revenueINR: 1_771, discountINR: 114 },
			{ sku: 'SET', unitsSold: 2, revenueINR: 5_400, discountINR: 600 },
		]);
		expect(record.unitsSold).toBe(3);
	});

	it('lists what was sold in the sale and taken out of it since, at the prices it was sold at', () => {
		const set = { lineId: 's1', productId: 'p_set', title: 'Puja set', sku: 'SET', quantity: 1 };
		const record = saleRecordOf(
			[],
			[
				line({ quantity: 2, lineTotalINR: 3_200 }),
				line({
					lineId: 'l2',
					productId: 'p_silk',
					title: 'Silk',
					sku: 'SLK',
					soldBy: 'metre',
					quantity: 25,
					lineTotalINR: 400,
					regularUnitINR: 200,
					saleUnitINR: 160,
				}),
				line({ lineId: 'l3', set, lineTotalINR: 1_542.86, regularUnitINR: 1_714.29, saleUnitINR: 1_542.86 }),
				line({ lineId: 'l4', set, lineTotalINR: 1_157.14, regularUnitINR: 1_285.71, saleUnitINR: 1_157.14 }),
			],
		);
		expect(record.rows).toEqual([
			{
				productId: 'p_saree',
				productTitle: 'Tant saree',
				sku: 'SAR',
				normalINR: 2_000,
				saleINR: 1_600,
				unitsSold: 2,
				revenueINR: 3_200,
				discountINR: 800,
			},
			{
				productId: 'p_silk',
				productTitle: 'Silk',
				sku: 'SLK',
				normalINR: 200,
				saleINR: 160,
				unitsSold: 1,
				revenueINR: 400,
				discountINR: 100,
			},
			{
				productId: 'p_set',
				productTitle: 'Puja set',
				sku: 'SET',
				normalINR: 3_000,
				saleINR: 2_700,
				unitsSold: 1,
				revenueINR: 2_700,
				discountINR: 300,
			},
		]);
	});

	it('is empty for a sale that reached nothing', () => {
		expect(saleRecordOf([], [])).toEqual({ rows: [], orders: 0, unitsSold: 0, revenueINR: 0, discountINR: 0 });
	});
});

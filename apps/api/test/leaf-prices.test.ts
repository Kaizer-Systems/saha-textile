import type { AdminCartLine, OrderLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { counterLines } from '../src/counter/counter-sales.service';
import { atLeafPrices } from '../src/counter/leaf-prices';

/** A sale from a paper leaf is priced as the leaf was written, whatever the items cost today (picture 3, note 5). */

const line = (over: Partial<AdminCartLine> & { lineId: string }): AdminCartLine =>
	({
		productId: `p_${over.lineId}`,
		variationId: null,
		title: 'Tant saree',
		sku: `SKU-${over.lineId}`,
		quantity: 1,
		soldBy: 'piece',
		imageUrl: null,
		unitPriceINR: 1_890,
		lineTotalINR: 1_890,
		mrpINR: 2_100,
		sale: null,
		setHeading: null,
		children: [],
		addOnsZonePriced: false,
		options: [],
		measurements: [],
		...over,
	}) as unknown as AdminCartLine;
const child = (key: string, role: 'piece' | 'free' | 'extra', priceINR: number, over = {}) => ({
	key,
	role,
	productId: `p_${key}`,
	variantId: null,
	variantLabel: '',
	title: key,
	sku: `SKU-${key}`,
	quantity: 1,
	priceINR,
	mrpINR: null,
	sale: null,
	image: null,
	parentKey: null,
	...over,
});
const priced = (lines: AdminCartLine[], amounts: number[]): OrderLine[] =>
	atLeafPrices(counterLines(lines, '2026-12-14T06:00:00.000Z', null), lines, amounts);
const money = (rows: OrderLine[]) => rows.map((row) => [row.lineId, row.unitPriceINR, row.lineTotalINR]);

describe('the lines of a sale from a paper leaf', () => {
	it('take the amount on the leaf, and carry no sale and no MRP of today', () => {
		const [row] = priced([line({ lineId: 'a', quantity: 2, lineTotalINR: 3_780 })], [5_250]);
		expect(row).toMatchObject({
			unitPriceINR: 2_625,
			unitPricePaid: 2_625,
			lineTotalINR: 5_250,
			lineTotalPaid: 5_250,
			pricing: { regularUnitINR: 2_625, saleUnitINR: null, saleEventId: null, mrpUnitINR: null },
		});
	});

	it('price cloth by the metre: 2.5 metres for ₹1,000 is ₹400 a metre', () => {
		expect(money(priced([line({ lineId: 'c', quantity: 25, soldBy: 'metre' })], [1_000]))).toEqual([
			['c', 400, 1_000],
		]);
	});

	it('leave a product’s own free items at ₹0', () => {
		const rows = priced([line({ lineId: 'a', children: [child('fall', 'free', 0)] as never })], [5_250]);
		expect(money(rows)).toEqual([
			['a', 5_250, 5_250],
			['a~fall', 0, 0],
		]);
	});

	/*
	 * Two sets at ₹6,000 on the leaf. Today one set is a saree at ₹2,000, 1.5 metres of blouse cloth at ₹1,000 and a
	 * petticoat as an extra at ₹1,000, with a free pin: 2 : 1 : 1 of ₹6,000 is 3,000, 1,500 and 1,500. Two sarees are
	 * ₹1,500 each, three metres of cloth ₹500 a metre, two petticoats ₹750 each.
	 */
	it('share a set’s amount among what it is billed as, in proportion to today’s prices', () => {
		const set = line({
			lineId: 's',
			quantity: 2,
			setHeading: 'components',
			children: [
				child('saree', 'piece', 2_000),
				child('blouse', 'piece', 1_000, { soldBy: 'metre', quantity: 15 }),
				child('petticoat', 'extra', 1_000),
				child('pin', 'free', 0),
			] as never,
		});
		const rows = priced([set], [6_000]);
		expect(money(rows)).toEqual([
			['s', 0, 0],
			['s~saree', 1_500, 3_000],
			['s~blouse', 500, 1_500],
			['s~petticoat', 750, 1_500],
			['s~pin', 0, 0],
		]);
		expect(rows[0]?.set).toEqual({ heading: 'components', priceINR: 3_000, separatelyINR: null });
	});
});

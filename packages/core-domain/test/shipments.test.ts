import type { OrderLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	itemsIn,
	parcelCanMove,
	parcelLines,
	parcelPieces,
	parcelProblem,
	parcelStateOf,
	piecesOf,
	shipmentProgress,
	shipmentStatusOf,
	shrinkLine,
} from '../src/orders/shipments';

const lines = [
	{ lineId: 'set', quantity: 1, role: 'bundle' },
	{ lineId: 'a', quantity: 2 },
	{ lineId: 'b', quantity: 1, role: 'piece' },
	{ lineId: 'c', quantity: 2 },
	{ quantity: 1 },
];

describe('split shipments (OD11)', () => {
	it('reads an old parcel from its delivery day, a new one from its status', () => {
		expect(shipmentStatusOf({ status: null, deliveredOn: null })).toBe('shipped');
		expect(shipmentStatusOf({ status: null, deliveredOn: '2026-11-20' })).toBe('delivered');
		expect(shipmentStatusOf({ status: 'out_for_delivery', deliveredOn: null })).toBe('out_for_delivery');
	});

	it('counts pieces, never a set’s own line or a line without an id', () => {
		expect(parcelLines(lines).map((line) => line.lineId)).toEqual(['a', 'b', 'c']);
		expect(itemsIn(lines, { lineIds: ['a', 'set', 'zz'] })).toBe(2);
		expect(
			itemsIn(lines, {
				lineIds: ['a', 'c'],
				pieces: [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				],
			}),
		).toBe(3);
	});

	it('says how far the parcels have gone: "2 of 5 items shipped"', () => {
		expect(shipmentProgress(lines, [])).toEqual({
			orderItems: 5,
			shippedItems: 0,
			deliveredItems: 0,
			unshippedLineIds: ['a', 'b', 'c'],
			leftByLine: { a: 2, b: 1, c: 2 },
			undeliveredShipments: 0,
			endedShipments: 0,
			allShipped: false,
			allDelivered: false,
			noneDelivered: false,
		});
		const split = [
			{ lineIds: ['a'], status: 'delivered' as const, deliveredOn: '2026-11-25' },
			{ lineIds: ['b'], status: null, deliveredOn: null },
		];
		expect(shipmentProgress(lines, split)).toMatchObject({
			shippedItems: 3,
			deliveredItems: 2,
			unshippedLineIds: ['c'],
			undeliveredShipments: 1,
			allShipped: false,
			allDelivered: false,
		});
		const done = [...split.slice(0, 1), { lineIds: ['b', 'c'], status: 'delivered' as const, deliveredOn: null }];
		expect(shipmentProgress(lines, done)).toMatchObject({ shippedItems: 5, allShipped: true, allDelivered: true });
	});

	it('refuses a parcel with no pieces, an unknown piece or more than is left', () => {
		const sent = [{ lineIds: ['a'], pieces: [{ lineId: 'a', quantity: 1 }], status: null, deliveredOn: null }];
		const take = (lineId: string, quantity = 1) => ({ lineId, quantity });
		expect(parcelProblem(lines, sent, [])).toBe('noLines');
		expect(parcelProblem(lines, sent, [take('set')])).toBe('lineUnknown');
		expect(parcelProblem(lines, sent, [take('a', 2)])).toBe('lineAlreadyShipped');
		expect(parcelProblem(lines, sent, [take('a'), take('a')])).toBe('lineAlreadyShipped');
		expect(parcelProblem(lines, sent, [take('a'), take('b'), take('c', 2)])).toBeNull();
	});

	it('counts parcels by quantity: 1 of the 2 sarees now, the other later', () => {
		const first = {
			lineIds: ['a', 'b'],
			pieces: [
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'b', quantity: 1 },
			],
			status: 'delivered' as const,
			deliveredOn: '2026-11-22',
		};
		expect(shipmentProgress(lines, [first])).toMatchObject({
			shippedItems: 2,
			deliveredItems: 2,
			unshippedLineIds: ['a', 'c'],
			leftByLine: { a: 1, b: 0, c: 2 },
		});
		const second = {
			lineIds: ['a', 'c'],
			pieces: [
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'c', quantity: 2 },
			],
			status: null,
			deliveredOn: null,
		};
		expect(shipmentProgress(lines, [first, second])).toMatchObject({
			shippedItems: 5,
			deliveredItems: 2,
			allShipped: true,
		});
	});

	it('reads an old parcel as its lines whole, and drops lines the order no longer has', () => {
		expect(piecesOf(lines, { lineIds: ['a', 'zz'] })).toEqual([{ lineId: 'a', quantity: 2 }]);
		expect(
			piecesOf(lines, {
				lineIds: ['a'],
				pieces: [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'zz', quantity: 1 },
				],
			}),
		).toEqual([{ lineId: 'a', quantity: 1 }]);
	});

	it('works out a new parcel: the counts given, the lines named, or everything still waiting', () => {
		const sent = [{ lineIds: ['a'], pieces: [{ lineId: 'a', quantity: 1 }], status: null, deliveredOn: null }];
		expect(
			parcelPieces(lines, sent, {
				pieces: [
					{ lineId: 'c', quantity: 1 },
					{ lineId: 'b', quantity: 0 },
				],
			}),
		).toEqual([{ lineId: 'c', quantity: 1 }]);
		expect(parcelPieces(lines, sent, { lineIds: ['a', 'zz'] })).toEqual([
			{ lineId: 'a', quantity: 1 },
			{ lineId: 'zz', quantity: 0 },
		]);
		const allOfA = [{ lineIds: ['a'], status: null, deliveredOn: null }];
		expect(parcelProblem(lines, allOfA, parcelPieces(lines, allOfA, { lineIds: ['a'] }))).toBe(
			'lineAlreadyShipped',
		);
		expect(parcelPieces(lines, allOfA, {})).toEqual([
			{ lineId: 'b', quantity: 1 },
			{ lineId: 'c', quantity: 2 },
		]);
		expect(parcelPieces(lines, sent, {})).toEqual([
			{ lineId: 'a', quantity: 1 },
			{ lineId: 'b', quantity: 1 },
			{ lineId: 'c', quantity: 2 },
		]);
	});

	it('moves a parcel only forward', () => {
		expect(parcelCanMove('shipped', 'out_for_delivery')).toBe(true);
		expect(parcelCanMove('shipped', 'delivered')).toBe(true);
		expect(parcelCanMove('delivered', 'out_for_delivery')).toBe(false);
		expect(parcelCanMove('out_for_delivery', 'out_for_delivery')).toBe(false);
	});
});

describe('what the orders list filters by (OD11 version 5)', () => {
	it('keeps pieces waiting and pieces delivered on the order, nothing before the first parcel', () => {
		expect(parcelStateOf(lines, [])).toBeNull();
		expect(
			parcelStateOf(lines, [
				{ lineIds: ['a'], status: 'delivered', deliveredOn: '2026-11-25' },
				{ lineIds: ['b'], status: null, deliveredOn: null },
			]),
		).toEqual({ waiting: 2, delivered: 2 });
		expect(parcelStateOf(lines, [{ lineIds: ['a', 'b', 'c'], status: 'shipped', deliveredOn: null }])).toEqual({
			waiting: 0,
			delivered: 0,
		});
	});
});

describe('cancelling pieces still waiting (OD11 Q2)', () => {
	const line: OrderLine = {
		lineId: 'a',
		productId: 'p_a',
		title: { en: 'Banarasi' },
		sku: 'BAN-1',
		variationId: null,
		attributes: {},
		addons: [],
		categoryIds: [],
		held: false,
		role: 'product',
		parentLineId: null,
		set: null,
		quantity: 3,
		unitPriceINR: 1_000,
		unitPricePaid: 12.1,
		lineTotalINR: 3_000,
		lineTotalPaid: 36.3,
		couponINR: 300,
		tax: { hsn: '5007', ratePercent: 5, taxableINR: 2_571.43, taxINR: 128.57 },
	};

	it('shrinks the money, coupon and tax by the same share, keeping unit prices', () => {
		expect(shrinkLine(line, 1)).toMatchObject({
			quantity: 1,
			unitPriceINR: 1_000,
			lineTotalINR: 1_000,
			lineTotalPaid: 12.1,
			couponINR: 100,
			tax: { taxableINR: 857.14, taxINR: 42.86 },
		});
	});

	it('shrinks what promotional gift card money paid of the line with it, and adds no such figure to a line without', () => {
		expect(shrinkLine({ ...line, promoINR: 200 }, 1)).toMatchObject({ couponINR: 100, promoINR: 66.67 });
		expect(shrinkLine({ ...line, promoINR: 0 }, 2)).toMatchObject({ couponINR: 200, promoINR: 0 });
		expect(shrinkLine(line, 1)).not.toHaveProperty('promoINR');
	});

	it('rounds a shrunk share that lands on half a paisa up (owner money rule, 19 Dec 2026)', () => {
		// One of two pieces of ₹20,000.01 taxable is ₹10,000.005: ₹10,000.01 (the old rounding gave ₹10,000.00).
		const two = {
			...line,
			quantity: 2,
			tax: { hsn: '5007', ratePercent: 5, taxableINR: 20_000.01, taxINR: 1_000.01 },
		};
		expect(shrinkLine(two, 1)?.tax).toMatchObject({ taxableINR: 10_000.01, taxINR: 500.01 });
	});

	it('drops a line with nothing left, and leaves tax unknown when it was', () => {
		expect(shrinkLine(line, 0)).toBeNull();
		const unknown = shrinkLine(
			{ ...line, tax: { hsn: null, ratePercent: null, taxableINR: null, taxINR: null } },
			2,
		);
		expect(unknown?.tax).toEqual({ hsn: null, ratePercent: null, taxableINR: null, taxINR: null });
		const { tax: _tax, ...untaxed } = line;
		expect(shrinkLine(untaxed, 2)).not.toHaveProperty('tax');
	});
});

describe('parcels and pieces left out on a stock-out note (Order to Invoice brief)', () => {
	it('never expects a left-out piece in a parcel, and drops a line left out whole', () => {
		const lines = [
			{ lineId: 'a', quantity: 3, leftOut: [{ quantity: 1 }] },
			{ lineId: 'b', quantity: 1, leftOut: [{ quantity: 1 }] },
			{ lineId: 'c', quantity: 1, leftOut: [] },
		];
		expect(parcelLines(lines).map((l) => [l.lineId, l.quantity])).toEqual([
			['a', 2],
			['c', 1],
		]);
		expect(shipmentProgress(lines, [])).toMatchObject({ orderItems: 3, leftByLine: { a: 2, c: 1 } });
	});
});

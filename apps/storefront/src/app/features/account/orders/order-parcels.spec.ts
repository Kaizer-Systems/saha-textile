import { describe, expect, it } from 'vitest';

import { isSplit, parcelBlocks, splitFact, waitingItems, wherePieces } from './order-parcels';

import type { ShopOrderView } from '@saha-textile/contracts';

/** Split shipments on the shopper's order page (OD11 S1–S2, brief approved 28 Nov). */

const line = (lineId: string, quantity: number, role = 'product') => ({ lineId, quantity, role });
const parcel = (n: number, status: string, pieces: { lineId: string; quantity: number }[], extra = {}) => ({
	number: `ST-1/P${n}`,
	status,
	courierName: 'DTDC',
	trackingNumber: `D${n}`,
	trackingUrl: null,
	shippedOn: '2026-11-20',
	deliveredOn: null,
	items: pieces.reduce((sum, piece) => sum + piece.quantity, 0),
	pieces,
	...extra,
});
const view = (parcels: unknown[], shippedItems: number, deliveredItems = 0) =>
	({
		lines: [line('set', 1, 'bundle'), line('a', 2), line('b', 1), line('c', 2)],
		parcels,
		orderItems: 5,
		shippedItems,
		deliveredItems,
	}) as unknown as ShopOrderView;

describe('the shopper’s parcels (OD11)', () => {
	it('shows one block for an order in one parcel, and nothing before it ships', () => {
		const whole = view(
			[
				parcel(1, 'shipped', [
					{ lineId: 'a', quantity: 2 },
					{ lineId: 'b', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				]),
			],
			5,
		);
		expect([isSplit(whole), waitingItems(whole), wherePieces(whole), splitFact(whole)]).toEqual([
			false,
			0,
			{},
			null,
		]);
		expect(parcelBlocks(whole)).toEqual([
			expect.objectContaining({
				n: 1,
				of: 1,
				items: 5,
				at: 0,
				status: 'shipped',
				day: { key: 'my_order_parcel_shipped_on', date: '2026-11-20' },
			}),
		]);
		const none = view([], 0);
		expect([parcelBlocks(none), waitingItems(none), isSplit(none)]).toEqual([[], 0, false]);
	});

	it('S1: part shipped — parcel 1 sent, the rest being packed, and where each piece is', () => {
		const order = view(
			[
				parcel(1, 'shipped', [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'b', quantity: 1 },
				]),
			],
			2,
		);
		expect(parcelBlocks(order).map((b) => [b.n, b.of, b.items, b.at, b.day])).toEqual([
			[1, 2, 2, 0, { key: 'my_order_parcel_shipped_on', date: '2026-11-20' }],
			[2, 2, 3, -1, null],
		]);
		expect(wherePieces(order)).toEqual({
			a: [
				{ key: 'my_order_where_in_count', params: { count: 1, n: 1 } },
				{ key: 'my_order_where_waiting_count', params: { count: 1 } },
			],
			b: [{ key: 'my_order_where_in', params: { n: 1 } }],
			c: [{ key: 'my_order_where_waiting', params: {} }],
		});
		expect(splitFact(order)).toEqual({ key: 'my_order_split_shipped', params: { done: 2, total: 5, parcels: 2 } });
	});

	it('never says a piece that couldn’t be sent is waiting to ship: one of two, and a whole line', () => {
		const order = view([parcel(1, 'shipped', [{ lineId: 'a', quantity: 1 }])], 1);
		const row = (part: string, quantity: number, ofOrdered: number | null) => ({
			part,
			quantity,
			ofOrdered,
			total: 0,
			reasons: [],
		});
		const [, a, b] = order.lines;
		Object.assign(a as object, { trail: [row('going', 1, 2), row('left_out', 1, 2)] });
		Object.assign(b as object, { trail: [row('left_out', 1, null)] });
		order.orderItems = 3;
		expect(wherePieces(order)).toEqual({
			a: [{ key: 'my_order_where_in', params: { n: 1 } }],
			c: [{ key: 'my_order_where_waiting', params: {} }],
		});
	});

	it('S2: part delivered — parcel 1 delivered, parcel 2 on its way', () => {
		const order = view(
			[
				parcel(
					1,
					'delivered',
					[
						{ lineId: 'a', quantity: 1 },
						{ lineId: 'b', quantity: 1 },
					],
					{ deliveredOn: '2026-11-22' },
				),
				parcel(2, 'out_for_delivery', [
					{ lineId: 'a', quantity: 1 },
					{ lineId: 'c', quantity: 2 },
				]),
			],
			5,
			2,
		);
		expect(parcelBlocks(order).map((b) => [b.n, b.of, b.at, b.day?.key])).toEqual([
			[1, 2, 2, 'my_order_parcel_delivered_on'],
			[2, 2, 1, 'my_order_parcel_shipped_on'],
		]);
		expect(wherePieces(order)['a']).toEqual([
			{ key: 'my_order_where_in_count', params: { count: 1, n: 1 } },
			{ key: 'my_order_where_in_count', params: { count: 1, n: 2 } },
		]);
		expect(splitFact(order)).toEqual({
			key: 'my_order_split_delivered',
			params: { done: 2, total: 5, parcels: 2 },
		});
	});
});

import type { StockOutRow } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { piecesByVariant, soldToShip, type InvoicedAwaitingDispatch } from '../src/orders/sold-to-ship';

/** "Sold, to ship": pieces on a tax invoice that no parcel has taken yet, per variant and place. */

const row = (lineId: string, quantity: number, over: Partial<StockOutRow> = {}) =>
	({
		rowId: `${lineId}:${quantity}`,
		lineId,
		variantId: `var_${lineId}`,
		quantity,
		check: 'good',
		reason: null,
		comment: '',
		outcome: null,
		...over,
	}) as StockOutRow;
const damaged = { check: 'cant_go', reason: 'damaged' } as Partial<StockOutRow>;
const order = (over: Partial<InvoicedAwaitingDispatch> = {}) =>
	({
		orderId: 'ord_1',
		lines: [
			{ lineId: 'a', quantity: 3 },
			{ lineId: 'b', quantity: 2 },
		],
		shipments: [],
		notes: [{ locationId: 'loc_1', rows: [row('a', 3), row('b', 2)] }],
		...over,
	}) as unknown as InvoicedAwaitingDispatch;
const parcel = (pieces: { lineId: string; quantity: number }[]) => ({ pieces, status: 'shipped' }) as never;

describe('pieces sold and still to ship', () => {
	it('is every invoiced piece while no parcel has left, added up over orders', () => {
		expect(soldToShip([order(), order({ orderId: 'ord_2' })])).toEqual([
			{ variantId: 'var_a', locationId: 'loc_1', quantity: 6 },
			{ variantId: 'var_b', locationId: 'loc_1', quantity: 4 },
		]);
		expect(soldToShip([])).toEqual([]);
	});

	it('leaves out what is in a parcel', () => {
		expect(
			soldToShip([
				order({
					shipments: [
						parcel([
							{ lineId: 'a', quantity: 1 },
							{ lineId: 'b', quantity: 2 },
						]),
					],
				}),
			]),
		).toEqual([{ variantId: 'var_a', locationId: 'loc_1', quantity: 2 }]);
	});

	it('takes a line’s parcel pieces off its oldest note first', () => {
		expect(
			soldToShip([
				order({
					lines: [{ lineId: 'a', quantity: 3 }] as never,
					shipments: [parcel([{ lineId: 'a', quantity: 2 }])],
					notes: [
						{ locationId: 'loc_1', rows: [row('a', 1)] },
						{ locationId: 'loc_2', rows: [row('a', 2)] },
					],
				}),
			]),
		).toEqual([{ variantId: 'var_a', locationId: 'loc_2', quantity: 1 }]);
	});

	it('counts a swapped piece as sold, and never one left out', () => {
		expect(
			soldToShip([
				order({
					lines: [{ lineId: 'a', quantity: 3, leftOut: [{ quantity: 1 }] }] as never,
					notes: [
						{
							locationId: 'loc_1',
							rows: [row('a', 1), row('a', 1, { ...damaged, outcome: 'swap' }), row('a', 1, damaged)],
						},
					],
				}),
			]),
		).toEqual([{ variantId: 'var_a', locationId: 'loc_1', quantity: 2 }]);
	});

	it('reads a line kept before lines had ids as not in any parcel', () => {
		expect(
			soldToShip([
				order({ lines: [{ quantity: 1 }] as never, notes: [{ locationId: 'loc_1', rows: [row('a', 1)] }] }),
			]),
		).toEqual([{ variantId: 'var_a', locationId: 'loc_1', quantity: 1 }]);
	});

	it('adds a variant’s pieces over its places', () => {
		expect([
			...piecesByVariant([
				{ variantId: 'v1', quantity: 2 },
				{ variantId: 'v2', quantity: 1 },
				{ variantId: 'v1', quantity: 3 },
			]),
		]).toEqual([
			['v1', 5],
			['v2', 1],
		]);
	});
});

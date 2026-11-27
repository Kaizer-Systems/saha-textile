import { describe, expect, it } from 'vitest';

import {
	itemsIn,
	parcelCanMove,
	parcelLines,
	parcelProblem,
	shipmentProgress,
	shipmentStatusOf,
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
		expect(itemsIn(lines, ['a', 'set', 'zz'])).toBe(2);
	});

	it('says how far the parcels have gone: "2 of 5 items shipped"', () => {
		expect(shipmentProgress(lines, [])).toEqual({
			orderItems: 5,
			shippedItems: 0,
			deliveredItems: 0,
			unshippedLineIds: ['a', 'b', 'c'],
			undeliveredShipments: 0,
			allShipped: false,
			allDelivered: false,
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

	it('refuses a parcel with no pieces, an unknown piece or one already sent', () => {
		const sent = [{ lineIds: ['a'], status: null, deliveredOn: null }];
		expect(parcelProblem(lines, sent, [])).toBe('noLines');
		expect(parcelProblem(lines, sent, ['set'])).toBe('lineUnknown');
		expect(parcelProblem(lines, sent, ['a', 'b'])).toBe('lineAlreadyShipped');
		expect(parcelProblem(lines, sent, ['b', 'c'])).toBeNull();
	});

	it('moves a parcel only forward', () => {
		expect(parcelCanMove('shipped', 'out_for_delivery')).toBe(true);
		expect(parcelCanMove('shipped', 'delivered')).toBe(true);
		expect(parcelCanMove('delivered', 'out_for_delivery')).toBe(false);
		expect(parcelCanMove('out_for_delivery', 'out_for_delivery')).toBe(false);
	});
});

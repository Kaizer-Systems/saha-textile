import type { OrderStatus, Shipment, ShipmentStatus } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	orderMovedByParcels,
	orderStatusFromParcels,
	parcelBackOnWay,
	parcelBackOnWayProblem,
	parcelCanMove,
	parcelEnded,
	parcelEndedAs,
	parcelOnTheWay,
	parcelStateOf,
	shipmentProgress,
} from '../src/orders/shipments';
import { canMoveTo } from '../src/orders/status-machine';

/**
 * A parcel's end and the order's status worked out from its parcels (audit A-37, C4-3.12): the truth table. An order of
 * two lines, a (2 pieces) and b (1 piece); a parcel is written as the lines it holds and its status.
 */
const lines = [
	{ lineId: 'a', quantity: 2 },
	{ lineId: 'b', quantity: 1 },
];
const parcel = (lineIds: string[], status: ShipmentStatus | null, deliveredOn: string | null = null) => ({
	lineIds,
	status,
	deliveredOn: status === 'delivered' ? (deliveredOn ?? '2026-12-20') : deliveredOn,
});
const whole = (status: ShipmentStatus | null, deliveredOn: string | null = null) =>
	parcel(['a', 'b'], status, deliveredOn);

describe('the order’s status, from its parcels', () => {
	const table: [string, OrderStatus, ReturnType<typeof parcel>[], OrderStatus][] = [
		['no parcel yet: a shipped order of older days stays', 'shipped', [], 'shipped'],
		['one parcel on its way', 'shipped', [whole('shipped')], 'shipped'],
		[
			'one parcel out for delivery, the order said so too',
			'out_for_delivery',
			[whole('out_for_delivery')],
			'out_for_delivery',
		],
		['one parcel, delivered', 'shipped', [whole('delivered')], 'delivered'],
		['one parcel, came back', 'shipped', [whole('returned')], 'not_delivered'],
		['one parcel, lost', 'out_for_delivery', [whole('lost')], 'not_delivered'],
		[
			'two parcels: one delivered, one on its way',
			'shipped',
			[parcel(['a'], 'delivered'), parcel(['b'], 'shipped')],
			'shipped',
		],
		[
			'two parcels: one delivered, one lost',
			'shipped',
			[parcel(['a'], 'delivered'), parcel(['b'], 'lost')],
			'delivered',
		],
		[
			'two parcels: one came back, one delivered',
			'shipped',
			[parcel(['a'], 'returned'), parcel(['b'], 'delivered')],
			'delivered',
		],
		[
			'two parcels: one came back, one lost',
			'shipped',
			[parcel(['a'], 'returned'), parcel(['b'], 'lost')],
			'not_delivered',
		],
		[
			'two parcels: one came back, one on its way',
			'shipped',
			[parcel(['a'], 'returned'), parcel(['b'], 'shipped')],
			'shipped',
		],
		['one parcel came back, a line still at the shop', 'shipped', [parcel(['a'], 'returned')], 'shipped'],
		['one parcel delivered, a line still at the shop', 'shipped', [parcel(['a'], 'delivered')], 'shipped'],
		['an old parcel with a delivery day and no status', 'shipped', [whole(null, '2026-11-20')], 'delivered'],
		['an old parcel with neither', 'shipped', [whole(null)], 'shipped'],
		// A parcel set back to "on the way" opens the order again.
		['delivered order, its parcel back on its way', 'delivered', [whole('shipped')], 'shipped'],
		['not delivered order, its parcel back on its way', 'not_delivered', [whole('shipped')], 'shipped'],
		[
			'delivered order, the lost parcel beside it back on its way',
			'delivered',
			[parcel(['a'], 'delivered'), parcel(['b'], 'shipped')],
			'shipped',
		],
		[
			'not delivered order, a parcel now delivered',
			'not_delivered',
			[parcel(['a'], 'delivered'), parcel(['b'], 'lost')],
			'delivered',
		],
		[
			'delivered order, its only delivered parcel found lost',
			'delivered',
			[parcel(['a'], 'lost'), parcel(['b'], 'returned')],
			'not_delivered',
		],
		// Orders that have not shipped, or are cancelled, are never touched by their parcels.
		['a packed order', 'packed', [whole('delivered')], 'packed'],
		['a cancelled order', 'cancelled', [whole('returned')], 'cancelled'],
		['a placed order', 'placed', [whole('lost')], 'placed'],
	];
	it.each(table)('%s', (_name, status, parcels, expected) => {
		expect(orderStatusFromParcels(status, lines, parcels)).toBe(expected);
	});

	it('closes the order the day its parcels end it, opens it again when one is back on its way, and else says nothing', () => {
		const at = '2026-12-24T06:00:00.000Z';
		const order = (status: OrderStatus): Parameters<typeof orderMovedByParcels>[0] => ({
			status,
			lines,
			statusTimeline: [{ status: 'shipped', at: '2026-12-18T06:00:00.000Z' }],
		});
		expect(orderMovedByParcels(order('shipped'), [whole('shipped')], at)).toBeNull();
		expect(orderMovedByParcels(order('not_delivered'), [whole('lost')], at)).toBeNull();
		for (const [end, status] of [
			['delivered', 'delivered'],
			['returned', 'not_delivered'],
			['lost', 'not_delivered'],
		] as const)
			expect(orderMovedByParcels(order('shipped'), [whole(end)], at)).toEqual({
				status,
				closedAt: at,
				statusTimeline: [
					{ status: 'shipped', at: '2026-12-18T06:00:00.000Z' },
					{ status, at },
				],
			});
		expect(orderMovedByParcels(order('not_delivered'), [whole('shipped')], at)).toMatchObject({
			status: 'shipped',
			closedAt: null,
		});
	});

	it('counts a parcel that came back or was lost as closed, never as delivered', () => {
		const progress = shipmentProgress(lines, [parcel(['a'], 'delivered'), parcel(['b'], 'lost')]);
		expect(progress).toMatchObject({
			orderItems: 3,
			shippedItems: 3,
			deliveredItems: 2,
			undeliveredShipments: 0,
			endedShipments: 1,
			allShipped: true,
			allDelivered: true,
			noneDelivered: false,
		});
		const none = shipmentProgress(lines, [parcel(['a'], 'returned'), parcel(['b'], 'lost')]);
		expect(none).toMatchObject({ deliveredItems: 0, endedShipments: 2, allDelivered: false, noneDelivered: true });
		// The list's Part delivered filter reads only pieces that reached the buyer.
		expect(parcelStateOf(lines, [parcel(['a'], 'returned'), parcel(['b'], 'lost')])).toEqual({
			waiting: 0,
			delivered: 0,
		});
	});

	it('lets Delivered as a whole through with one parcel on its way, whatever came back or was lost beside it', () => {
		const settings = {
			outForDeliveryOnlyFromCourier: true,
			eInvoiceRequired: false,
			eWayBillThresholdINR: null,
			courierConnected: false,
		};
		const order = (status: OrderStatus, undeliveredParcels: number) => ({
			status,
			buyerKind: 'person' as const,
			invoiceAddressNeeded: false,
			lines: [{ madeToOrder: false }],
			placeable: true,
			hasEInvoice: false,
			hasEWayBill: false,
			goodsINR: 1000,
			unshippedItems: 0,
			undeliveredParcels,
		});
		const onWay = (parcels: ReturnType<typeof parcel>[]) => shipmentProgress(lines, parcels).undeliveredShipments;
		expect(
			canMoveTo(
				order('shipped', onWay([parcel(['a'], 'returned'), parcel(['b'], 'shipped')])),
				'delivered',
				settings,
			),
		).toEqual({ allowed: true });
		expect(
			canMoveTo(
				order('shipped', onWay([parcel(['a'], 'shipped'), parcel(['b'], 'out_for_delivery')])),
				'delivered',
				settings,
			),
		).toEqual({ allowed: false, reason: 'parcelsNotDelivered' });
		// Not delivered is never chosen from the menu, and nothing follows it.
		expect(canMoveTo(order('shipped', 0), 'not_delivered', settings).allowed).toBe(false);
		for (const to of ['delivered', 'shipped', 'cancelled'] as const)
			expect(canMoveTo(order('not_delivered', 0), to, settings).allowed).toBe(false);
	});
});

describe('a parcel’s own steps', () => {
	const all: ShipmentStatus[] = ['shipped', 'out_for_delivery', 'delivered', 'returned', 'lost'];
	it('moves forward, or ends, only from on the way', () => {
		const allowed = all.flatMap((from) => all.filter((to) => parcelCanMove(from, to)).map((to) => `${from}>${to}`));
		expect(allowed).toEqual([
			'shipped>out_for_delivery',
			'shipped>delivered',
			'shipped>returned',
			'shipped>lost',
			'out_for_delivery>delivered',
			'out_for_delivery>returned',
			'out_for_delivery>lost',
		]);
		expect(all.filter(parcelOnTheWay)).toEqual(['shipped', 'out_for_delivery']);
		expect(all.filter(parcelEnded)).toEqual(['returned', 'lost']);
	});

	const shipment: Shipment = {
		id: 'shp_1',
		orderId: 'ord_1',
		number: 'ST-1/P1',
		lineIds: ['a'],
		pieces: [{ lineId: 'a', quantity: 2 }],
		mode: 'manual',
		provider: null,
		courierName: 'Delhivery',
		trackingNumber: 'DL1',
		trackingUrl: null,
		shippedOn: '2026-12-18',
		deliveredOn: null,
		pod: null,
		events: [{ at: '2026-12-18T06:00:00.000Z', status: 'shipped', note: null }],
		status: 'shipped',
		endedOn: null,
		corrections: [],
		extraDeliveryINR: 0,
		extraBilledBy: null,
		challans: [],
		createdBy: null,
		createdAt: '2026-12-18T06:00:00.000Z',
	};

	it('marks a parcel come back with its day and a line in its history', () => {
		const ended = parcelEndedAs(shipment, 'returned', {
			day: '2026-12-24',
			at: '2026-12-24T05:00:00.000Z',
			note: 'Parcel came back undelivered',
		});
		expect([ended.status, ended.endedOn, ended.deliveredOn]).toEqual(['returned', '2026-12-24', null]);
		expect(ended.events.at(-1)).toEqual({
			at: '2026-12-24T05:00:00.000Z',
			status: 'returned',
			note: 'Parcel came back undelivered',
		});
	});

	it('sets a wrongly marked parcel back to Shipped and keeps what it was marked as', () => {
		const delivered: Shipment = {
			...shipment,
			status: 'delivered',
			deliveredOn: '2026-12-22',
			pod: { source: 'courier', reference: 'POD-9', receivedBy: null, url: null, note: null },
		};
		const why = { at: '2026-12-24T07:00:00.000Z', by: 'adm_1', reason: 'Courier scanned the wrong parcel' };
		const back = parcelBackOnWay(delivered, why) as Shipment;
		expect([back.status, back.deliveredOn, back.endedOn, back.pod]).toEqual(['shipped', null, null, null]);
		expect(back.corrections).toEqual([
			{
				at: why.at,
				by: 'adm_1',
				from: 'delivered',
				reason: why.reason,
				deliveredOn: '2026-12-22',
				endedOn: null,
				pod: delivered.pod,
			},
		]);
		expect(back.events.at(-1)).toEqual({ at: why.at, status: 'shipped', note: why.reason });
		// A second mistake put right keeps the first.
		const lost = parcelEndedAs(back, 'lost', { day: '2026-12-25', at: '2026-12-25T05:00:00.000Z', note: null });
		const again = parcelBackOnWay(lost, { ...why, at: '2026-12-26T05:00:00.000Z' }) as Shipment;
		expect(again.corrections.map((row) => [row.from, row.endedOn])).toEqual([
			['delivered', null],
			['lost', '2026-12-25'],
		]);
		// Nothing to put right on a parcel that is on its way, old rows included.
		expect(parcelBackOnWay(shipment, why)).toBeNull();
		expect(parcelBackOnWay({ ...shipment, status: null }, why)).toBeNull();
		expect(
			parcelBackOnWay({ ...shipment, status: null, deliveredOn: '2026-11-20' }, why)?.corrections[0]?.from,
		).toBe('delivered');
	});

	it('refuses to set a parcel back while a credit note or a return still stands on it', () => {
		const none = { notes: [], returns: [] };
		expect(parcelBackOnWayProblem(shipment, none)).toBeNull();
		expect(
			parcelBackOnWayProblem(shipment, { ...none, notes: [{ shipmentId: 'shp_2' }, { shipmentId: null }] }),
		).toBeNull();
		expect(parcelBackOnWayProblem(shipment, { ...none, notes: [{ shipmentId: 'shp_1' }] })).toBe(
			'parcel_has_credit_note',
		);
		expect(
			parcelBackOnWayProblem(shipment, { ...none, returns: [{ shipmentId: 'shp_1', lines: [{ lineId: 'b' }] }] }),
		).toBe('parcel_has_return');
		// A return that names another parcel is not this parcel's, even for the same line.
		expect(
			parcelBackOnWayProblem(shipment, { ...none, returns: [{ shipmentId: 'shp_2', lines: [{ lineId: 'a' }] }] }),
		).toBeNull();
		// A return made before returns named their parcel counts by its lines.
		expect(
			parcelBackOnWayProblem(shipment, { ...none, returns: [{ shipmentId: null, lines: [{ lineId: 'a' }] }] }),
		).toBe('parcel_has_return');
		expect(
			parcelBackOnWayProblem(shipment, { ...none, returns: [{ shipmentId: null, lines: [{ lineId: 'b' }] }] }),
		).toBeNull();
		expect(
			parcelBackOnWayProblem(
				{ id: 'shp_1', lineIds: ['b'] },
				{ ...none, returns: [{ shipmentId: null, lines: [{ lineId: 'b' }] }] },
			),
		).toBe('parcel_has_return');
	});
});

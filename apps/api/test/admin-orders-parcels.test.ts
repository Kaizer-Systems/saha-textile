import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { Order, OrderSettings, type Shipment } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService, machineOrder, parcelProgressOf } from '../src/admin-orders/admin-orders.service';
import { parcelVariables } from '../src/admin-orders/order-notices.service';

/** Split shipments (owner OD11, 27 Nov): one parcel by default; staff may split, each parcel with its own status. */

const NOW = new Date('2026-11-28T06:00:00.000Z');
const refusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });
const STAFF = { id: 'adm_1', name: 'Staff' };
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const piece = (lineId: string, quantity: number) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: `Saree ${lineId}` },
	sku: `SAR-${lineId}`,
	quantity,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000 * quantity,
	lineTotalPaid: 1_000 * quantity,
	held: true,
});
const order = (status = 'packed') =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		currency: 'INR',
		lines: [piece('a', 2), piece('b', 1), piece('c', 2)],
		subtotalINR: 5_000,
		subtotalPaid: 5_000,
		totalINR: 5_000,
		totalPaid: 5_000,
		status,
		paymentStatus: 'paid',
		channel: 'admin',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
		addresses: { billing: address, delivery: address },
		balance: {
			goodsINR: 5_000,
			couponINR: 0,
			shippingINR: 0,
			totalINR: 5_000,
			paidINR: 5_000,
			dueINR: 0,
			paidAheadINR: 0,
		},
		createdAt: '2026-11-20T05:00:00.000Z',
	});

function build(options: { status?: string; settings?: object; noBalance?: boolean; noNotices?: boolean } = {}) {
	let stored = order(options.status);
	if (options.noBalance) stored = { ...stored, balance: undefined };
	const shipments: Shipment[] = [];
	const sold: string[][] = [];
	const notices = {
		plan: vi.fn(() => []),
		send: vi.fn(async () => undefined),
	};
	const service = new AdminOrdersService(
		{
			findById: async () => stored,
			update: async (next: Order) => (stored = { ...next, revision: next.revision + 1 }),
		} as never,
		{
			listByOrder: async () => [{ amountINR: 5_000, state: 'received', method: 'upi', recordedBy: null }],
		} as never,
		{ listByOrder: async () => [] } as never,
		{
			listByOrder: async () => [...shipments],
			courierNames: async () => [],
			save: async (row: Shipment) => {
				const i = shipments.findIndex((s) => s.id === row.id);
				if (i >= 0) shipments[i] = row;
				else shipments.push(row);
				return row;
			},
		} as never,
		{ get: async () => OrderSettings.parse(options.settings ?? {}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async (_kind: string, number: string, n: number) => `${number}/P${n}` } as never,
		{ check: async (input: object) => input } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) } as never,
		{
			release: async () => undefined,
			sell: async (_order: Order, lines: Order['lines']) => (
				sold.push(lines.map((line) => line.lineId ?? '')),
				new Map([['a', 700]])
			),
		} as never,
		null,
		(options.noNotices ? null : notices) as never,
		null,
		null,
		null,
	);
	return { service, shipments, sold, notices, stored: () => stored };
}

const shipped = (extra: object = {}) => ({
	mode: 'manual' as const,
	courierName: 'DTDC',
	trackingNumber: 'D1',
	trackingUrl: null,
	shippedOn: '2026-11-28',
	extraDeliveryINR: 0,
	...extra,
});
const toShipped = (service: AdminOrdersService, extra: object = {}) =>
	service.changeStatus(
		'ord_1',
		{
			to: 'shipped',
			comment: null,
			shipped: shipped(extra),
			delivered: null,
			cancel: null,
			lineIds: [],
			revision: 0,
		},
		STAFF,
		NOW,
	);
const move = (
	service: AdminOrdersService,
	shipmentId: string,
	to: 'out_for_delivery' | 'delivered',
	revision: number,
) =>
	service.moveParcel(
		'ord_1',
		shipmentId,
		{
			to,
			deliveredOn: to === 'delivered' ? '2026-11-30' : null,
			receivedBy: 'Ananya',
			podReference: null,
			comment: null,
			revision,
		},
		STAFF,
		NOW,
	);

describe('the first parcel', () => {
	it('takes every piece when none are picked, as one parcel always did', async () => {
		const made = build();
		const detail = await toShipped(made.service);
		expect(made.sold).toEqual([['a', 'b', 'c']]);
		expect(made.shipments[0]).toMatchObject({
			number: 'ST-2611-482190/P1',
			lineIds: ['a', 'b', 'c'],
			status: 'shipped',
			extraDeliveryINR: 0,
		});
		expect(detail.parcels).toMatchObject({ orderItems: 5, shippedItems: 5, canAddParcel: false });
		expect(made.stored().lines.every((line) => line.held === false)).toBe(true);
		expect(made.notices.send).toHaveBeenCalledWith(
			expect.anything(),
			['order_shipped'],
			expect.objectContaining({ parcel: expect.objectContaining({ items: 5, orderItems: 5 }) }),
		);
	});

	it('sells only the pieces picked, and adds the split’s extra delivery charge to the balance', async () => {
		const made = build();
		const detail = await toShipped(made.service, { lineIds: ['a'], extraDeliveryINR: 150 });
		expect(made.sold).toEqual([['a']]);
		const lines = made.stored().lines;
		expect(lines.find((line) => line.lineId === 'a')).toMatchObject({ held: false, unitCostINR: 700 });
		expect(lines.find((line) => line.lineId === 'b')).toMatchObject({ held: true });
		expect(made.stored().balance).toMatchObject({ shippingINR: 150, totalINR: 5_150, dueINR: 150 });
		expect(made.stored().history.at(-1)).toMatchObject({
			kind: 'shipment',
			detail: { parcel: 'ST-2611-482190/P1', extraDeliveryINR: 150 },
		});
		expect(detail.parcels).toMatchObject({
			orderItems: 5,
			shippedItems: 2,
			unshippedLineIds: ['b', 'c'],
			canAddParcel: true,
		});
	});

	it('starts a balance for an older order that had none', async () => {
		const made = build({ noBalance: true });
		await toShipped(made.service, { lineIds: ['a'], extraDeliveryINR: 90 });
		expect(made.stored().balance?.shippingINR).toBe(90);
	});

	it('drops pieces the order no longer has, and refuses a parcel left with none', async () => {
		await expect(toShipped(build().service, { lineIds: ['zz'] })).rejects.toMatchObject(refusal('parcel_noLines'));
	});
});

describe('more parcels and each parcel’s status', () => {
	it('sends the rest in another parcel, only once the order has shipped', async () => {
		const made = build();
		const write = { shipped: { ...shipped(), lineIds: ['b'] }, comment: 'second box', revision: 0 };
		await expect(made.service.addParcel('ord_1', write, STAFF, NOW)).rejects.toMatchObject(
			refusal('parcel_not_now'),
		);
		await toShipped(made.service, { lineIds: ['a'] });
		await expect(
			made.service.addParcel('ord_1', { ...write, shipped: { ...write.shipped, lineIds: ['a'] } }, STAFF, NOW),
		).rejects.toMatchObject(refusal('parcel_lineAlreadyShipped'));
		await expect(
			made.service.addParcel('ord_1', { ...write, shipped: { ...write.shipped, lineIds: ['zz'] } }, STAFF, NOW),
		).rejects.toMatchObject(refusal('parcel_lineUnknown'));
		const revision = made.stored().revision;
		const detail = await made.service.addParcel('ord_1', { ...write, revision }, STAFF, NOW);
		expect(made.shipments.map((s) => s.number)).toEqual(['ST-2611-482190/P1', 'ST-2611-482190/P2']);
		expect(made.sold.at(-1)).toEqual(['b']);
		expect(made.stored().history.at(-1)).toMatchObject({
			kind: 'shipment',
			detail: { parcel: 'ST-2611-482190/P2', items: 1 },
		});
		expect(made.notices.send).toHaveBeenLastCalledWith(
			expect.anything(),
			['order_shipped'],
			expect.objectContaining({ parcel: expect.objectContaining({ items: 1, shippedItems: 3 }) }),
			'parcel:2',
		);
		expect(detail.parcels?.unshippedLineIds).toEqual(['c']);
		// An extra charge on a later parcel goes on the balance too.
		await made.service.addParcel(
			'ord_1',
			{
				shipped: { ...shipped({ extraDeliveryINR: 60 }), lineIds: ['c'] },
				comment: null,
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(made.stored().balance?.shippingINR).toBe(60);
	});

	it('keeps Delivered for the whole order off while pieces wait or several parcels are out', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		const menu = (await made.service.detail('ord_1', NOW)).allowedNext.find((next) => next.to === 'delivered');
		expect(menu).toMatchObject({ allowed: false, reason: 'piecesNotShipped' });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		const later = (await made.service.detail('ord_1', NOW)).allowedNext.find((next) => next.to === 'delivered');
		expect(later).toMatchObject({ allowed: false, reason: 'parcelsNotDelivered' });
	});

	it('delivers parcel by parcel; the order is Delivered with the last one', async () => {
		const made = build();
		await toShipped(made.service, { lineIds: ['a'] });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		const [first, second] = made.shipments as [Shipment, Shipment];
		await move(made.service, first.id, 'delivered', made.stored().revision);
		expect(made.stored().status).toBe('shipped');
		expect(made.shipments[0]).toMatchObject({
			status: 'delivered',
			deliveredOn: '2026-11-30',
			pod: { source: 'staff', receivedBy: 'Ananya' },
		});
		expect(made.notices.send).toHaveBeenLastCalledWith(
			expect.anything(),
			['order_delivered'],
			expect.objectContaining({ parcel: expect.objectContaining({ items: 2, deliveredItems: 2 }) }),
			`parcel:${first.id}:delivered`,
		);
		await expect(move(made.service, first.id, 'delivered', made.stored().revision)).rejects.toMatchObject(
			refusal('parcel_cannot_move'),
		);
		const done = await move(made.service, second.id, 'delivered', made.stored().revision);
		expect(done.order).toMatchObject({ status: 'delivered', closedAt: NOW.toISOString() });
		expect(made.stored().history.at(-1)).toMatchObject({ kind: 'status', from: 'shipped', to: 'delivered' });
	});

	it('marks the last parcel delivered when the whole order is', async () => {
		const made = build();
		await toShipped(made.service);
		const detail = await made.service.changeStatus(
			'ord_1',
			{
				to: 'delivered',
				comment: null,
				shipped: null,
				delivered: { deliveredOn: '2026-11-30', receivedBy: null, podReference: 'POD-9' },
				cancel: null,
				lineIds: [],
				revision: made.stored().revision,
			},
			STAFF,
			NOW,
		);
		expect(detail.order.status).toBe('delivered');
		expect(made.shipments[0]).toMatchObject({ status: 'delivered', pod: { reference: 'POD-9' } });
	});

	it('takes Out for delivery from the courier, never from staff while only the courier may say it', async () => {
		const made = build();
		await toShipped(made.service);
		const id = (made.shipments[0] as Shipment).id;
		await expect(move(made.service, id, 'out_for_delivery', made.stored().revision)).rejects.toMatchObject(
			refusal('status_blocked'),
		);
		await made.service.courierParcelEvent(
			'ord_1',
			id,
			{ to: 'out_for_delivery', deliveredOn: null, reference: null },
			NOW,
		);
		expect(made.shipments[0]).toMatchObject({ status: 'out_for_delivery' });
		expect(made.stored().history.at(-1)).toMatchObject({ detail: { source: 'courier', to: 'out_for_delivery' } });
		await made.service.courierParcelEvent(
			'ord_1',
			id,
			{ to: 'delivered', deliveredOn: '2026-11-30', reference: 'AWB-POD' },
			NOW,
		);
		expect(made.shipments[0]).toMatchObject({
			status: 'delivered',
			pod: { source: 'courier', reference: 'AWB-POD' },
		});
		expect(made.stored().status).toBe('delivered');
	});

	it('lets staff mark Out for delivery when the setting allows it', async () => {
		const made = build({ settings: { outForDeliveryOnlyFromCourier: false } });
		await toShipped(made.service);
		await move(made.service, (made.shipments[0] as Shipment).id, 'out_for_delivery', made.stored().revision);
		expect(made.shipments[0]?.status).toBe('out_for_delivery');
		expect(made.notices.send).toHaveBeenCalledTimes(1);
	});

	it('refuses an unknown parcel and a delivery with no day', async () => {
		const made = build();
		await toShipped(made.service);
		await expect(move(made.service, 'shp_none', 'delivered', 0)).rejects.toMatchObject(refusal('parcel_missing'));
		await expect(
			made.service.moveParcel(
				'ord_1',
				(made.shipments[0] as Shipment).id,
				{
					to: 'delivered',
					deliveredOn: null,
					receivedBy: null,
					podReference: null,
					comment: null,
					revision: 0,
				},
				STAFF,
				NOW,
			),
		).rejects.toMatchObject(refusal('delivered_on_needed'));
	});
});

describe('parcel facts for the status machine and the messages', () => {
	it('counts an order with no parcels yet', () => {
		// An order shipped before parcels were recorded is never held back.
		expect(machineOrder(order())).toMatchObject({ unshippedItems: 0, undeliveredParcels: 0 });
		const one = { lineIds: ['a'], status: null, deliveredOn: null } as unknown as Shipment;
		expect(machineOrder(order(), [one])).toMatchObject({ unshippedItems: 3, undeliveredParcels: 1 });
		expect(parcelProgressOf(order('shipped'), [])).toMatchObject({ canAddParcel: true, itemsByShipment: {} });
	});

	it('says "2 of 5 items" only for a split, and nothing without a parcel', () => {
		const parcel = { number: 'P1', items: 2, orderItems: 5, shippedItems: 2, deliveredItems: 0 };
		expect(parcelVariables(parcel, 'shipped')).toEqual({
			parcel_number: 'P1',
			parcel_items: '2',
			order_items: '5',
			done_items: '2',
			is_split: true,
		});
		expect(parcelVariables({ ...parcel, items: 5 }, 'delivered')).toMatchObject({
			done_items: '0',
			is_split: false,
		});
		expect(parcelVariables(undefined, 'shipped')).toMatchObject({ is_split: false, parcel_items: '' });
	});

	it('works the same with messages switched off', async () => {
		const made = build({ noNotices: true });
		await toShipped(made.service, { lineIds: ['a'] });
		await made.service.addParcel(
			'ord_1',
			{ shipped: { ...shipped(), lineIds: ['b', 'c'] }, comment: null, revision: made.stored().revision },
			STAFF,
			NOW,
		);
		for (const parcel of [...made.shipments])
			await move(made.service, parcel.id, 'delivered', made.stored().revision);
		expect(made.stored().status).toBe('delivered');
		expect(made.notices.send).not.toHaveBeenCalled();
	});
});

import { Order, type Shipment } from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { ParcelEndStatesController } from '../src/admin-orders/parcel-end-states.controller';
import { ParcelEndStatesService } from '../src/admin-orders/parcel-end-states.service';

/**
 * A parcel that comes back or is lost, and one set back to "on the way": what the order becomes, and every reason the
 * step is refused. Two copies at the same moment: `parcel-end-replica-set.test.ts`.
 */
const NOW = new Date('2026-12-22T06:00:00.000Z');
const STAFF = { id: 'adm_1', name: null };

const orderOf = (over: Record<string, unknown> = {}): Order =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-482190',
		currency: 'INR',
		lines: ['l1', 'l2'].map((lineId) => ({
			lineId,
			productId: 'p1',
			title: { en: 'Kanjivaram saree' },
			sku: 'SAR-1',
			quantity: 1,
			unitPriceINR: 1_000,
			unitPricePaid: 1_000,
			lineTotalINR: 1_000,
			lineTotalPaid: 1_000,
		})),
		subtotalINR: 2_000,
		subtotalPaid: 2_000,
		totalINR: 2_000,
		totalPaid: 2_000,
		status: 'shipped',
		revision: 4,
		...over,
	});
const parcel = (n: number, status: Shipment['status'], over: Partial<Shipment> = {}): Shipment =>
	({
		id: `shp_${n}`,
		orderId: 'ord_1',
		number: `ST-2612-482190/P${n}`,
		lineIds: [`l${n}`],
		pieces: [{ lineId: `l${n}`, quantity: 1 }],
		status,
		deliveredOn: status === 'delivered' ? '2026-12-20' : null,
		endedOn: null,
		pod: null,
		events: [],
		corrections: [],
		...over,
	}) as unknown as Shipment;

interface Given {
	order?: Order | null;
	parcels?: Shipment[];
	notes?: unknown[];
	returns?: unknown[];
	/** The parcel moved between its read and its save (another copy, the courier). */
	parcelMoves?: boolean;
	orderMoves?: boolean;
}

function setup(given: Given = {}) {
	const parcels = given.parcels ?? [parcel(1, 'shipped'), parcel(2, 'shipped')];
	const saved: { parcels: Shipment[]; orders: Order[] } = { parcels: [], orders: [] };
	const service = new ParcelEndStatesService(
		{
			findById: async () => (given.order === undefined ? orderOf() : given.order),
			update: async (order: Order) => {
				if (given.orderMoves) throw new StaleRevisionError('order', order.id);
				saved.orders.push(order);
				return order;
			},
		} as never,
		{
			listByOrder: async () => parcels,
			saveIfStatus: async (shipment: Shipment) => {
				if (given.parcelMoves) return false;
				saved.parcels.push(shipment);
				return true;
			},
		} as never,
		{ listForOrder: async () => given.notes ?? [] } as never,
		{ listForOrder: async () => given.returns ?? [] } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
		{ detail: async (id: string) => ({ order: { id } }) } as never,
	);
	return { service, saved };
}
const refused = (code: string, params?: Record<string, unknown>) => ({
	response: { issues: [{ code, ...(params ? { params } : {}) }] },
});

describe('a parcel that came back or was lost', () => {
	const end = (given: Given, to: 'returned' | 'lost' = 'returned', shipmentId = 'shp_1') => {
		const made = setup(given);
		return {
			...made,
			answer: made.service.end('ord_1', shipmentId, to, { note: 'No one at home' }, STAFF, NOW, {} as never),
		};
	};

	it('keeps the order on its way while another parcel is, with the parcel’s line in its history', async () => {
		const { answer, saved } = end({});
		await expect(answer).resolves.toBe(true);
		expect(saved.parcels).toMatchObject([{ id: 'shp_1', status: 'returned' }]);
		expect(saved.orders).toHaveLength(1);
		expect(saved.orders[0]).toMatchObject({ status: 'shipped', parcelState: { waiting: 0, delivered: 0 } });
		expect(saved.orders[0]?.history).toMatchObject([
			{
				kind: 'shipment',
				comment: 'No one at home',
				detail: { parcel: 'ST-2612-482190/P1', to: 'returned', source: 'staff' },
			},
		]);
	});

	it('closes the order with its last parcel: Not delivered, or Delivered when the other one arrived', async () => {
		const none = end({ parcels: [parcel(1, 'out_for_delivery'), parcel(2, 'lost')] });
		await none.answer;
		expect(none.saved.orders[0]).toMatchObject({ status: 'not_delivered', closedAt: NOW.toISOString() });
		expect(none.saved.orders[0]?.history).toMatchObject([
			{ kind: 'shipment' },
			{ kind: 'status', from: 'shipped', to: 'not_delivered' },
		]);
		const one = end({ parcels: [parcel(1, 'shipped'), parcel(2, 'delivered')] }, 'lost');
		await one.answer;
		expect(one.saved.orders[0]).toMatchObject({ status: 'delivered' });
	});

	it('writes nothing when it had ended that way already', async () => {
		const { answer, saved } = end({ parcels: [parcel(1, 'returned')] });
		await expect(answer).resolves.toBe(false);
		expect(saved).toEqual({ parcels: [], orders: [] });
	});

	it('is refused for a parcel that ended another way, moved at this moment, or is not on the order', async () => {
		await expect(end({ parcels: [parcel(1, 'delivered')] }).answer).rejects.toMatchObject(
			refused('parcel_status_changed', { status: 'delivered' }),
		);
		await expect(end({ parcels: [parcel(1, 'lost')] }).answer).rejects.toMatchObject(
			refused('parcel_status_changed', { status: 'lost' }),
		);
		const moved = end({ parcelMoves: true });
		await expect(moved.answer).rejects.toMatchObject(refused('parcel_status_changed'));
		expect(moved.saved.orders).toEqual([]);
		await expect(end({}, 'returned', 'shp_9').answer).rejects.toMatchObject({
			status: 404,
			...refused('parcel_missing'),
		});
		await expect(end({ order: null }).answer).rejects.toMatchObject({ status: 404, ...refused('order_missing') });
		await expect(end({ orderMoves: true }).answer).rejects.toMatchObject(refused('stale_revision'));
	});
});

describe('a parcel set back to "on the way"', () => {
	const write = { from: 'returned' as const, reason: 'Wrong parcel marked', revision: 4 };
	const back = (given: Given, over: Record<string, unknown> = {}) => {
		const made = setup({
			order: orderOf({ status: 'not_delivered', closedAt: '2026-12-21T06:00:00.000Z' }),
			parcels: [parcel(1, 'returned'), parcel(2, 'lost')],
			...given,
		});
		const answer = made.service.backOnWay('ord_1', 'shp_1', { ...write, ...over } as never, STAFF, NOW);
		return { ...made, answer };
	};

	it('opens the order again and keeps what the parcel was marked as', async () => {
		const { answer, saved } = back({ returns: [{ status: 'cancelled', shipmentId: 'shp_1', lines: [] }] });
		await expect(answer).resolves.toEqual({ order: { id: 'ord_1' } });
		expect(saved.parcels).toMatchObject([{ id: 'shp_1', status: 'shipped' }]);
		expect(saved.orders[0]).toMatchObject({ status: 'shipped', closedAt: null });
		expect(saved.orders[0]?.history).toMatchObject([
			{
				kind: 'shipment',
				comment: 'Wrong parcel marked',
				detail: { parcel: 'ST-2612-482190/P1', to: 'shipped', backOnWay: true, was: 'returned' },
			},
			{ kind: 'status', from: 'not_delivered', to: 'shipped' },
		]);
	});

	it('is refused for a parcel on its way already, an order changed since, and a parcel that moves meanwhile', async () => {
		const onWay = back({ parcels: [parcel(1, 'shipped')] }, { from: 'shipped' });
		await expect(onWay.answer).rejects.toMatchObject(refused('parcel_on_its_way'));
		await expect(back({}, { from: 'delivered' }).answer).rejects.toMatchObject(
			refused('parcel_status_changed', { status: 'returned' }),
		);
		await expect(back({}, { revision: 3 }).answer).rejects.toMatchObject(refused('stale_revision'));
		const moved = back({ parcelMoves: true });
		await expect(moved.answer).rejects.toMatchObject(refused('parcel_status_changed', { status: 'returned' }));
		expect(moved.saved.orders).toEqual([]);
	});

	it('is called by its route for whoever is signed in', async () => {
		const calls: unknown[][] = [];
		const routes = new ParcelEndStatesController({
			backOnWay: async (...args: unknown[]) => void calls.push(args),
		} as never);
		await routes.backOnWay('ord_1', 'shp_1', write as never, { userId: 'adm_1' } as never);
		await routes.backOnWay('ord_1', 'shp_1', write as never);
		expect(calls).toEqual([
			['ord_1', 'shp_1', write, { id: 'adm_1', name: null }],
			['ord_1', 'shp_1', write, { id: null, name: null }],
		]);
	});
});

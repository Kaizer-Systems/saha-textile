import { Order, type RoutingPlan } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { OrderStock } from '../src/admin-orders/order-stock';

/** A shop order whose hold had ended keeps its pieces again, and where a cart would go from if it were ordered now. */

const context = { session: 'tx' } as never;
const AT = '2026-12-22T06:00:00.000Z';
const line = (lineId: string, over: Record<string, unknown> = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	variationId: `v_${lineId}`,
	title: { en: lineId },
	sku: `SKU-${lineId}`,
	quantity: 1,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000,
	lineTotalPaid: 1_000,
	...over,
});
const order = (lines: unknown[], over: Record<string, unknown> = {}): Order =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-189027',
		currency: 'INR',
		status: 'awaiting_payment',
		lines,
		subtotalINR: 1_000,
		subtotalPaid: 1_000,
		totalINR: 1_000,
		totalPaid: 1_000,
		...over,
	});
const place = (id: string, name: string) => ({
	id,
	name,
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt: '2026-11-01T00:00:00.000Z',
	city: '',
	pin: '',
	stateCode: '19',
	gstRegistrationId: null,
});
const row = (variantId: string, locationId: string, onHand: number, reserved = 0) => ({
	variantId,
	productId: 'p',
	locationId,
	onHand,
	held: 0,
	reserved,
	updatedAt: null,
});

function setup(options: { rows?: unknown[]; tracked?: Record<string, boolean>; routing?: boolean } = {}) {
	const moves: Record<string, unknown>[] = [];
	const asked: string[][] = [];
	const service = new OrderStock(
		{
			move: async (input: Record<string, unknown>) => void moves.push(input),
			locationStock: async (ids: string[]) => (asked.push(ids), options.rows ?? []),
		} as never,
		{
			findById: async (id: string) =>
				id in (options.tracked ?? {}) ? { stock: { tracked: options.tracked?.[id] } } : null,
		} as never,
		{} as never,
		options.routing === false ? null : ({ get: async () => ({ mode: 'auto' }) } as never),
		options.routing === false
			? null
			: ({ list: async () => [place('loc_mad', 'Madhyamgram'), place('loc_bar', 'Barrackpore')] } as never),
	);
	const kept = () => moves.map((m) => [m['variantId'], m['locationId'], m['reservedDelta']]);
	return { service, moves, asked, kept };
}

describe('a shop order that keeps its pieces again', () => {
	it('stays where it was routed while that place still has them, guarded there and on the website', async () => {
		const { service, moves, kept, asked } = setup({ rows: [row('v_a', 'loc_mad', 3, 1)] });
		const two = order([line('a'), line('a2', { variationId: 'v_a' })], { shipsFromLocationId: 'loc_mad' });
		expect((await service.keepAgain(two, null, context, AT)).shipsFromLocationId).toBe('loc_mad');
		// Two lines of one variant are asked for together.
		expect(asked).toEqual([['v_a']]);
		expect(kept()).toEqual([
			['v_a', 'loc_mad', 1],
			['v_a', 'loc_mad', 1],
		]);
		expect(moves[0]).toMatchObject({ guardLocation: true, guardWebsite: true, source: 'reservation' });
	});

	it('is routed again, as a new order is, when its place has run out', async () => {
		const { service, kept } = setup({
			rows: [row('v_a', 'loc_mad', 1, 1), row('v_a', 'loc_bar', 2)],
			tracked: { v_a: true },
		});
		const placed = await service.keepAgain(
			order([line('a')], { shipsFromLocationId: 'loc_mad' }),
			null,
			context,
			AT,
		);
		expect(placed.shipsFromLocationId).toBe('loc_bar');
		expect(kept()).toEqual([['v_a', 'loc_bar', 1]]);
	});

	it('is routed again when its place has no record of the piece, but stays put for stock nobody counts', async () => {
		const from = { shipsFromLocationId: 'loc_mad' };
		const counted = setup({ rows: [row('v_a', 'loc_bar', 2)], tracked: { v_a: true } });
		expect((await counted.service.keepAgain(order([line('a')], from), null, context, AT)).shipsFromLocationId).toBe(
			'loc_bar',
		);
		const uncounted = setup({ rows: [row('v_a', 'loc_bar', 2)], tracked: { v_a: false } });
		expect(
			(await uncounted.service.keepAgain(order([line('a')], from), null, context, AT)).shipsFromLocationId,
		).toBe('loc_mad');
	});

	it('asks nothing of a place for a set’s own line, work made to order, or pieces with no place yet', async () => {
		const { service, asked, kept } = setup();
		const lines = [
			line('set', { role: 'bundle' }),
			line('stitch', { madeToOrder: true }),
			line('open', { fromLocationId: null }),
		];
		const again = await service.keepAgain(order(lines), null, context, AT);
		expect(again.shipsFromLocationId ?? null).toBeNull();
		expect(asked).toEqual([]);
		expect(kept()).toEqual([['v_open', null, 1]]);
	});
});

describe('where an order would go from if it were made now', () => {
	it('names the plan’s places without keeping anything', async () => {
		const { service, moves } = setup({ rows: [row('v_a', 'loc_bar', 2)] });
		const { plan, names } = await service.planNow({ lines: order([line('a')]).lines });
		expect((plan as RoutingPlan).places).toEqual(['loc_bar']);
		expect([...names]).toEqual([
			['loc_mad', 'Madhyamgram'],
			['loc_bar', 'Barrackpore'],
		]);
		expect(moves).toEqual([]);
	});

	it('has no plan where there is no routing', async () => {
		const { service } = setup({ routing: false });
		expect(await service.planNow({ lines: order([line('a')]).lines })).toEqual({ plan: null, names: new Map() });
	});
});

import { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { OrderStock } from '../src/admin-orders/order-stock';

/** Order to Invoice brief (approved 22 Dec 2026): an order goes from one place, or two by itself, each line kept there. */

const line = (lineId: string, variationId: string, over: Record<string, unknown> = {}) => ({
	lineId,
	productId: `p_${lineId}`,
	variationId,
	title: { en: lineId },
	sku: `SKU-${lineId}`,
	quantity: 1,
	unitPriceINR: 1,
	unitPricePaid: 1,
	lineTotalINR: 1,
	lineTotalPaid: 1,
	held: true,
	...over,
});
const order = (lines: unknown[], delivery: Record<string, unknown> | null = null): Order => {
	const parsed = Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-189027',
		currency: 'INR',
		status: 'placed',
		lines,
		subtotalINR: 1,
		subtotalPaid: 1,
		totalINR: 1,
		totalPaid: 1,
	});
	// Only the delivery address matters here; the rest of an order's addresses are left out.
	return delivery
		? ({
				...parsed,
				addresses: { delivery: { fullName: 'Ritu Agarwal', line1: '5 Alipore Road', ...delivery } },
			} as Order)
		: parsed;
};
const place = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	active: true,
	warehouse: true,
	shipsOnline: true,
	createdAt: '2026-11-01T00:00:00.000Z',
	city: '',
	pin: '',
	stateCode: '19',
	gstRegistrationId: null,
	...over,
});
const row = (variantId: string, locationId: string, onHand: number) => ({
	variantId,
	productId: 'p',
	locationId,
	onHand,
	held: 0,
	reserved: 0,
	updatedAt: null,
});

function stock(places: unknown[], rows: unknown[], geo: Record<string, string> | null = null) {
	const moves: Array<Record<string, unknown>> = [];
	const service = new OrderStock(
		{
			move: async (input: Record<string, unknown>) => (
				moves.push(input),
				{ ledgerId: 'x', onHandAfter: 0, heldAfter: 0 }
			),
			locationStock: async () => rows,
		} as never,
		{} as never,
		{} as never,
		null,
		{ get: async () => ({ mode: 'auto' }) } as never,
		{ list: async () => places } as never,
		null,
		geo ? ({ pin: async (pin: string) => (pin in geo ? { district: geo[pin] } : null) } as never) : null,
	);
	return { service, moves };
}

describe('an order sent from more than one place', () => {
	it('splits into two parcels by itself and keeps each line at its own place', async () => {
		const two = order([line('a', 'v1'), line('b', 'v2')]);
		const { service, moves } = stock(
			[place('loc_bar', { createdAt: '2026-10-01T00:00:00.000Z' }), place('loc_mad')],
			[row('v1', 'loc_bar', 2), row('v2', 'loc_mad', 1)],
		);
		const routed = await service.route(two);
		expect(routed.shipsFromLocationId).toBe('loc_bar');
		expect(routed.lines.map((l) => l.fromLocationId)).toEqual(['loc_bar', 'loc_mad']);
		await service.reserve(routed, routed.lines, 'adm', {} as never, 'now');
		expect(moves.map((m) => m.locationId)).toEqual(['loc_bar', 'loc_mad']);
	});

	it('keeps a set’s pieces together under their set line', async () => {
		const set = order([
			line('set', 'v0', { role: 'bundle' }),
			line('p1', 'v1', { parentLineId: 'set' }),
			line('p2', 'v2', { parentLineId: 'set' }),
		]);
		const { service } = stock([place('loc_bar')], []);
		expect(await service.routingLines(set)).toEqual([
			{ key: 'p1', variantId: 'v1', quantity: 1, group: 'set' },
			{ key: 'p2', variantId: 'v2', quantity: 1, group: 'set' },
		]);
	});

	it('ranks places near the buyer: the same city, then district by PIN, then State', async () => {
		const places = [
			place('loc_state', { stateCode: '19' }),
			place('loc_far', { stateCode: '27' }),
			place('loc_district', { pin: '700124', stateCode: '27' }),
			place('loc_city', { city: ' Kolkata ', stateCode: '27' }),
		];
		const geo = { '700027': 'Kolkata', '700124': 'Kolkata' };
		const buyer = order([line('a', 'v1')], { city: 'kolkata', postalCode: '700027', gstStateCode: '19' });
		expect(await stock(places, [], geo).service.nearOf(buyer, places as never)).toEqual([
			'loc_city',
			'loc_district',
			'loc_state',
		]);
		// Without the PIN directory, or a buyer PIN it doesn't know, the district is skipped.
		expect(await stock(places, []).service.nearOf(buyer, places as never)).toEqual(['loc_city', 'loc_state']);
		const unknown = order([line('a', 'v1')], { city: 'Howrah', postalCode: '711101' });
		expect(await stock(places, [], geo).service.nearOf(unknown, places as never)).toEqual([]);
		expect(await stock(places, [], geo).service.nearOf(order([line('a', 'v1')]), places as never)).toEqual([]);
	});
});

import { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { OrderStock, takeKept } from '../src/admin-orders/order-stock';
import { BackInStockMovement } from '../src/infra/back-in-stock-movement';
import { LocationStockMovement } from '../src/infra/location-stock-movement';

/**
 * Relayed by the droplet scaling chat (19 Dec 2026): a cancelled order's pieces were let go of at whichever location was
 * the default at that moment. They are now released, and sold, where the order's own ledger rows kept them.
 */
const line = (over: Record<string, unknown>) => ({
	productId: 'p1',
	variationId: 'v1',
	title: { en: 'Saree' },
	sku: 'SAR-1',
	quantity: 2,
	unitPriceINR: 1,
	unitPricePaid: 1,
	lineTotalINR: 2,
	lineTotalPaid: 2,
	held: true,
	...over,
});
const order = (over: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_k',
		orderNumber: 'ST-2612-000077',
		currency: 'INR',
		lines: [line({ lineId: 'a' })],
		subtotalINR: 2,
		subtotalPaid: 2,
		totalINR: 2,
		totalPaid: 2,
		...over,
	});

function stock(kept: Array<{ variantId: string; locationId: string | null; reserved: number }>) {
	const moves: Array<Record<string, unknown>> = [];
	const asked: unknown[][] = [];
	const helper = new OrderStock(
		{
			move: async (input: Record<string, unknown>) => (
				moves.push(input),
				{ ledgerId: 'x', onHandAfter: 0, heldAfter: 0 }
			),
			reservedFor: async (...args: unknown[]) => (asked.push(args), kept),
		} as never,
		{ listForProduct: async () => [] } as never,
		{ consumeFifo: async () => [{ layerId: 'l', quantity: 2, unitCostINR: 500 }] } as never,
	);
	return { helper, moves, asked };
}

describe('where an order’s pieces are let go of or sold', () => {
	it('releases at the location that kept them after the default moved, asking only this order’s rows', async () => {
		const { helper, moves, asked } = stock([{ variantId: 'v1', locationId: 'loc_old', reserved: 2 }]);
		const context = { id: 'tx' } as never;
		await helper.release(order(), order().lines, 'adm', context, 'now');
		expect(asked).toEqual([['order', 'ord_k', context]]);
		expect(moves.map((m) => [m.locationId, m.reservedDelta, m.quantityDelta])).toEqual([['loc_old', -2, 0]]);
	});

	it('sells where they were kept, split across two places, the ships-from location first', async () => {
		const { helper, moves } = stock([
			{ variantId: 'v1', locationId: 'loc_b', reserved: 1 },
			{ variantId: 'v1', locationId: 'loc_mad', reserved: 1 },
		]);
		await helper.sell(order({ shipsFromLocationId: 'loc_mad' }), order().lines, 'adm', {} as never, 'now');
		expect(moves.map((m) => [m.locationId, m.reservedDelta, m.quantityDelta])).toEqual([
			['loc_mad', -1, -1],
			['loc_b', -1, -1],
		]);
	});

	it('never counts the same kept pieces for two lines of one variant, and ignores rows netting below one', async () => {
		const { helper, moves } = stock([
			{ variantId: 'v1', locationId: 'loc_old', reserved: 3 },
			{ variantId: 'v1', locationId: 'loc_gone', reserved: 0 },
		]);
		const two = order({ lines: [line({ lineId: 'a' }), line({ lineId: 'b' })] });
		await helper.release(two, two.lines, 'adm', {} as never, 'now');
		// 3 kept at the old place cover the first line and one piece of the second; the last piece goes as before.
		expect(moves.map((m) => [m.locationId, m.reservedDelta])).toEqual([
			['loc_old', -2],
			['loc_old', -1],
			[null, -1],
		]);
	});

	it('reserves at the ships-from location without reading the ledger', async () => {
		const { helper, moves, asked } = stock([]);
		await helper.reserve(order({ shipsFromLocationId: 'loc_mad' }), order().lines, 'adm', {} as never, 'now');
		expect(asked).toEqual([]);
		expect(moves.map((m) => [m.locationId, m.reservedDelta])).toEqual([['loc_mad', 2]]);
	});
});

describe('takeKept', () => {
	it('takes the ships-from place first, then the others in a fixed order, the rest where it always went', () => {
		const kept = new Map([
			[
				'v1',
				new Map<string | null, number>([
					['loc_z', 1],
					[null, 1],
					['loc_a', 1],
				]),
			],
		]);
		expect(takeKept(kept, 'v1', 5, 'loc_a')).toEqual([
			{ locationId: 'loc_a', quantity: 1 },
			{ locationId: null, quantity: 1 },
			{ locationId: 'loc_z', quantity: 1 },
			{ locationId: 'loc_a', quantity: 2 },
		]);
		// Taken off as it goes: nothing is left kept for a second call.
		expect(takeKept(kept, 'v1', 1, null)).toEqual([{ locationId: null, quantity: 1 }]);
		expect(takeKept(new Map(), 'v9', 2, null)).toEqual([{ locationId: null, quantity: 2 }]);
	});
});

describe('the stock wrappers pass the lookup through', () => {
	it('asks the stock underneath, with the caller’s transaction', async () => {
		const rows = [{ variantId: 'v1', locationId: 'loc_a', reserved: 1 }];
		const calls: unknown[][] = [];
		const inner = { reservedFor: async (...args: unknown[]) => (calls.push(args), rows) } as never;
		const context = { id: 'tx' } as never;
		expect(
			await new LocationStockMovement(inner, { list: async () => [] }).reservedFor('order', 'o1', context),
		).toBe(rows);
		expect(await new BackInStockMovement(inner, {} as never, {} as never).reservedFor('order', 'o2')).toBe(rows);
		expect(calls).toEqual([
			['order', 'o1', context],
			['order', 'o2', undefined],
		]);
	});
});

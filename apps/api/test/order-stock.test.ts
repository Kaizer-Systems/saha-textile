import { Order } from '@saha-textile/contracts';
import { StockMovementRefusedError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { OrderStock } from '../src/admin-orders/order-stock';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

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
	...over,
});
const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	lines: [
		line({ lineId: 'a', held: true }),
		line({ lineId: 'b', madeToOrder: true, held: false }),
		line({ lineId: 'c', variationId: null, held: false }),
	],
	subtotalINR: 6,
	subtotalPaid: 6,
	totalINR: 6,
	totalPaid: 6,
});

function stock(
	refuse = false,
	drawn = [
		{ layerId: 'l', quantity: 1, unitCostINR: 400 },
		{ layerId: 'm', quantity: 1, unitCostINR: 600 },
	],
) {
	const moves: Array<Record<string, unknown>> = [];
	const draws: Array<Record<string, unknown>> = [];
	const helper = new OrderStock(
		{
			move: async (input: Record<string, unknown>) => {
				if (refuse) throw new StockMovementRefusedError(String(input.variantId));
				moves.push(input);
				return { ledgerId: 'x', onHandAfter: 0, heldAfter: 0 };
			},
			reservedFor: async () => [],
		} as never,
		{ listForProduct: async () => [{ id: 'v_base', isBaseVariant: true }] } as never,
		{
			consumeFifo: async (input: Record<string, unknown>) => {
				draws.push(input);
				return drawn;
			},
		} as never,
	);
	return { helper, moves, draws };
}

describe('an order’s pieces in stock (DEC-STOCK-RESERVE, K7)', () => {
	it('keeps every stocked line from save, skipping made-to-order, with the order number on the ledger', async () => {
		const { helper, moves } = stock();
		await helper.reserve(order, order.lines, 'adm', {} as never, '2026-11-20T06:00:00.000Z');
		expect(moves.map((row) => [row.variantId, row.reservedDelta, row.quantityDelta, row.source])).toEqual([
			['v1', 2, 0, 'reservation'],
			['v_base', 2, 0, 'reservation'],
		]);
		expect(moves[0]).toMatchObject({ referenceType: 'order', referenceNumber: 'ST-2611-482190' });
	});

	it('guards a counter sale’s or a routed order’s pieces at its own location only (part 7, §8)', async () => {
		const { helper, moves } = stock();
		await helper.reserve({ ...order, shipsFromLocationId: 'loc_mad' }, order.lines, 'adm', {} as never, 'now', {
			guardLocation: true,
		});
		expect(moves.map((row) => [row.locationId, row.guardLocation])).toEqual([
			['loc_mad', true],
			['loc_mad', true],
		]);
		moves.length = 0;
		// No ships-from location yet: the default stock location keeps them, unguarded, as before.
		await helper.reserve({ ...order, shipsFromLocationId: null }, order.lines, 'adm', {} as never, 'now', {
			guardLocation: true,
		});
		expect(moves.map((row) => [row.locationId, 'guardLocation' in row])).toEqual([
			[null, false],
			[null, false],
		]);
	});

	it('releases and sells only the pieces the order keeps, costing them from the oldest layers', async () => {
		const { helper, moves } = stock();
		await helper.release(order, order.lines, 'adm', {} as never, 'now');
		expect(moves.map((row) => [row.variantId, row.reservedDelta, row.source])).toEqual([
			['v1', -2, 'reservation_released'],
		]);
		moves.length = 0;
		const costs = await helper.sell(order, order.lines, 'adm', {} as never, 'now');
		expect(moves.map((row) => [row.quantityDelta, row.reservedDelta, row.source])).toEqual([
			[-2, -2, 'order_placed'],
		]);
		expect(costs.get('a')).toBe(500);
	});

	it('rounds a cost per piece that lands on half a paisa up (owner money rule, 19 Dec 2026)', async () => {
		// Pieces at ₹10,000 and ₹10,000.01 cost ₹10,000.005 each: ₹10,000.01 (the old rounding gave ₹10,000.00).
		const { helper } = stock(false, [
			{ layerId: 'l', quantity: 1, unitCostINR: 10_000 },
			{ layerId: 'm', quantity: 1, unitCostINR: 10_000.01 },
		]);
		const costs = await helper.sell(order, order.lines, 'adm', {} as never, 'now');
		expect(costs.get('a')).toBe(10_000.01);
	});

	it('dates a sale’s stock move and its layer draws by the invoice’s day when one is given (audit V-11)', async () => {
		const { helper, moves, draws } = stock();
		await helper.sell(order, order.lines, 'adm', {} as never, '2026-04-02T06:30:00.000Z', '2026-03-31');
		expect(moves.map((row) => [row.source, row.at, row.on])).toEqual([
			['order_placed', '2026-04-02T06:30:00.000Z', '2026-03-31'],
		]);
		expect(draws).toEqual([{ variantId: 'v1', quantity: 2, on: '2026-03-31' }]);
		// A counter sale gives none: the store reads the India day of the moment.
		const counter = stock();
		await counter.helper.sell(order, order.lines, 'adm', {} as never, '2026-04-02T06:30:00.000Z');
		expect([counter.moves[0]?.on, counter.draws[0]?.on]).toEqual([undefined, undefined]);
	});

	it('marks only a shop checkout’s unpaid hold ending, so it never starts Back in stock (owner, 2026-12-05)', async () => {
		const { helper, moves } = stock();
		const waiting = { ...order, status: 'awaiting_payment' as const, holdUntil: '2026-12-05T10:15:00.000Z' };
		await helper.release(waiting, order.lines, null, {} as never, 'now');
		// The same release without a hold time (an admin order waiting for payment) or once paid is a real return.
		await helper.release({ ...waiting, holdUntil: null }, order.lines, 'adm', {} as never, 'now');
		await helper.release({ ...waiting, status: 'processing' as const }, order.lines, 'adm', {} as never, 'now');
		await helper.reserve(waiting, order.lines.slice(0, 1), null, {} as never, 'now');
		expect(moves.map((row) => [row.source, row.checkoutHoldEnded])).toEqual([
			['reservation_released', true],
			['reservation_released', false],
			['reservation_released', false],
			['reservation', false],
		]);
	});

	it('holds a set piece by piece, never the set’s own line (bundle builder brief E08)', async () => {
		const { helper, moves } = stock();
		const set = Order.parse({
			...order,
			lines: [
				line({
					lineId: 's',
					productId: 'set1',
					variationId: null,
					role: 'bundle',
					lineTotalINR: 0,
					held: true,
				}),
				line({ lineId: 's~a', variationId: 'va', role: 'piece', parentLineId: 's', held: true }),
				line({
					lineId: 's~f',
					variationId: 'vf',
					role: 'free',
					parentLineId: 's~a',
					lineTotalINR: 0,
					held: true,
				}),
			],
		});
		await helper.reserve(set, set.lines, 'adm', {} as never, 'now');
		expect(moves.map((row) => row.variantId)).toEqual(['va', 'vf']);
		moves.length = 0;
		await helper.sell(set, set.lines, 'adm', {} as never, 'now');
		expect(moves.map((row) => row.variantId)).toEqual(['va', 'vf']);
	});

	it('refuses with the SKU when there is not enough free stock', async () => {
		await expect(stock(true).helper.reserve(order, order.lines, 'adm', {} as never, 'now')).rejects.toMatchObject({
			response: { issues: [{ code: 'out_of_stock', params: { sku: 'SAR-1' } }] },
		});
	});

	it('routes a new order to the one shipping location with every free piece, and keeps them there (M2)', async () => {
		const moves: Array<Record<string, unknown>> = [];
		const make = (mode: 'auto' | 'manual') =>
			new OrderStock(
				{
					move: async (input: Record<string, unknown>) => (
						moves.push(input),
						{ ledgerId: 'x', onHandAfter: 0, heldAfter: 0 }
					),
					locationStock: async () => [
						{
							variantId: 'v1',
							productId: 'p1',
							locationId: 'loc_bar',
							onHand: 5,
							held: 0,
							reserved: 0,
							updatedAt: null,
						},
						{
							variantId: 'v_base',
							productId: 'p1',
							locationId: 'loc_bar',
							onHand: 2,
							held: 0,
							reserved: 0,
							updatedAt: null,
						},
						{
							variantId: 'v1',
							productId: 'p1',
							locationId: 'loc_aga',
							onHand: 9,
							held: 0,
							reserved: 0,
							updatedAt: null,
						},
					],
				} as never,
				{ listForProduct: async () => [{ id: 'v_base', isBaseVariant: true }] } as never,
				{} as never,
				{ get: async () => ({ mode }) } as never,
				{
					list: async () => [
						{
							id: 'loc_bar',
							active: true,
							warehouse: true,
							shipsOnline: true,
							createdAt: '2026-11-01T00:00:00.000Z',
						},
						{
							id: 'loc_aga',
							active: true,
							warehouse: true,
							shipsOnline: true,
							createdAt: '2026-11-02T00:00:00.000Z',
						},
					],
				} as never,
			);
		const routed = await make('auto').route(order);
		expect(routed.shipsFromLocationId).toBe('loc_bar');
		expect((await make('manual').route(order)).shipsFromLocationId).toBeNull();
		await make('auto').reserve(routed, order.lines, 'adm', {} as never, 'now');
		expect(moves.every((row) => row.locationId === 'loc_bar')).toBe(true);
	});
});

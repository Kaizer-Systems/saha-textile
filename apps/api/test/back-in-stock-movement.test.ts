import { describe, expect, it } from 'vitest';

import { BackInStockMovement } from '../src/infra/back-in-stock-movement';
import { changeThrough } from './change-through';

/**
 * Back in stock on every stock move (owner, 2026-12-05): any move that makes a sold-out product buyable again starts
 * the badge, except opening stock and an unpaid checkout's hold ending; never a product's first stock, never a
 * made-to-order product. The stores are in memory; `purchasing-flow.test.ts` runs it on a real database.
 */

type Row = Record<string, unknown>;

const AT = '2026-12-05T09:00:00.000Z';

const variant = (id: string, quantity: number, o: Row = {}): Row => ({
	id,
	status: 'live',
	stock: { quantity, held: 0, reserved: 0 },
	...o,
});

const moveOf = (o: Row = {}) =>
	({
		variantId: 'v1',
		productId: 'p1',
		quantityDelta: 2,
		heldDelta: 0,
		source: 'stock_count',
		reasonCode: null,
		note: null,
		referenceType: null,
		referenceId: null,
		referenceNumber: null,
		actorUserId: null,
		approverUserId: null,
		at: AT,
		...o,
	}) as never;

function setup(o: { product?: Row | null; rows?: Row[]; moveFails?: Error } = {}) {
	const calls: string[] = [];
	const saved: Row[] = [];
	const product = o.product === undefined ? { id: 'p1', madeToOrder: false, lifetimeUnitsReceived: 4 } : o.product;
	const movement = new BackInStockMovement(
		{
			move: async () => {
				calls.push('move');
				if (o.moveFails) throw o.moveFails;
				return { ledgerId: 'led_1', onHandAfter: 2, heldAfter: 0 };
			},
			consumeLayer: async (...args: unknown[]) => void calls.push(`consume:${args.join(',')}`),
			locationStock: async () => [{ variantId: 'v1' }],
			placeUnlocatedStock: async () => ({ variants: 1, ledgerRows: 2, layers: 3 }),
		} as never,
		{
			findById: async () => {
				calls.push('product');
				return product;
			},
			change: changeThrough((next: Row) => saved.push(next)),
		} as never,
		{
			listForProduct: async () => {
				calls.push('variants');
				return o.rows ?? [variant('v1', 0), variant('v2', 0)];
			},
		} as never,
	);
	return { movement, calls, saved };
}

describe('Back in stock on every stock move (owner, 2026-12-05)', () => {
	it('starts the badge when a move makes a sold-out product buyable again, reading it before the move', async () => {
		const { movement, calls, saved } = setup();
		expect(await movement.move(moveOf())).toEqual({ ledgerId: 'led_1', onHandAfter: 2, heldAfter: 0 });
		expect(calls).toEqual(['product', 'variants', 'move']);
		expect(saved).toEqual([{ id: 'p1', madeToOrder: false, lifetimeUnitsReceived: 4, backInStockAt: AT }]);
	});

	it('counts kept pieces let go and held pieces released, and ignores disabled variants and stock owed', async () => {
		// Pieces kept for an order going free (a cancelled order or a transfer let go).
		const kept = setup({ rows: [variant('v1', 3, { stock: { quantity: 3, held: 0, reserved: 3 } })] });
		await kept.movement.move(moveOf({ quantityDelta: 0, reservedDelta: -1, source: 'reservation_released' }));
		expect(kept.saved).toHaveLength(1);
		// Held pieces released after a quality check.
		const held = setup({ rows: [variant('v1', 2, { stock: { quantity: 2, held: 2 } })] });
		await held.movement.move(moveOf({ quantityDelta: 0, heldDelta: -2, source: 'release' }));
		expect(held.saved).toHaveLength(1);
		// A disabled variant's free pieces never made the product buyable; a variant below zero counts as none.
		const shop = setup({
			rows: [variant('v1', 0), variant('v2', 5, { status: 'disabled' }), variant('v3', -1)],
		});
		await shop.movement.move(moveOf());
		expect(shop.saved).toHaveLength(1);
	});

	it('leaves the badge alone when the product was not sold out, or the move leaves it unbuyable', async () => {
		const selling = setup({ rows: [variant('v1', 0), variant('v2', 1)] });
		await selling.movement.move(moveOf());
		expect(selling.calls).toEqual(['product', 'variants', 'move']);
		expect(selling.saved).toEqual([]);
		// Pieces added to a disabled variant: the shop still has nothing to sell.
		const disabled = setup({ rows: [variant('v1', 0, { status: 'disabled' })] });
		await disabled.movement.move(moveOf());
		expect(disabled.saved).toEqual([]);
	});

	it('never starts it for moves that free nothing, opening stock, or an unpaid checkout hold ending', async () => {
		for (const input of [
			moveOf({ quantityDelta: -1 }),
			moveOf({ quantityDelta: 2, heldDelta: 2 }),
			moveOf({ quantityDelta: -2, reservedDelta: -2, source: 'order_placed' }),
			moveOf({ source: 'opening_stock' }),
			moveOf({ quantityDelta: 0, reservedDelta: -1, checkoutHoldEnded: true }),
		]) {
			const { movement, calls, saved } = setup();
			await movement.move(input);
			expect(calls).toEqual(['move']);
			expect(saved).toEqual([]);
		}
	});

	it('never starts it for a missing product, a made-to-order one, or one that has received nothing before', async () => {
		for (const product of [
			null,
			{ id: 'p1', madeToOrder: true, lifetimeUnitsReceived: 4 },
			{ id: 'p1', madeToOrder: false, lifetimeUnitsReceived: 0 },
		]) {
			const { movement, calls, saved } = setup({ product });
			await movement.move(moveOf());
			expect(calls).toEqual(['product', 'move']);
			expect(saved).toEqual([]);
		}
	});

	it('writes nothing when the move itself is refused', async () => {
		const { movement, saved } = setup({ moveFails: new Error('stock moved') });
		await expect(movement.move(moveOf())).rejects.toThrow('stock moved');
		expect(saved).toEqual([]);
	});

	it('passes layers, location stock and placing straight through', async () => {
		const { movement, calls } = setup();
		// Audit V-11: the books' day of the draw passes through too.
		await movement.consumeLayer('lay_1', 2, {} as never, '2026-03-31');
		expect(calls).toEqual(['consume:lay_1,2,[object Object],2026-03-31']);
		expect(await movement.locationStock(['v1'])).toEqual([{ variantId: 'v1' }]);
		expect(await movement.placeUnlocatedStock('loc_1')).toEqual({ variants: 1, ledgerRows: 2, layers: 3 });
	});
});

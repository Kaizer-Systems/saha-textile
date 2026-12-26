import type { Order, StockOutNote } from '@saha-textile/contracts';
import { type StockMovementPort, StockMovementRefusedError } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { PieceHolds } from '../src/admin-orders/piece-holds';
import { BusinessReceiptUndoController, OrderPaymentUndoController } from '../src/admin-orders/receipt-undo.controller';
import { OrdersService } from '../src/orders/orders.service';

type StockMove = Parameters<StockMovementPort['move']>[0];

const AT = '2026-12-22T06:00:00.000Z';
const context = {} as never;

describe('pieces a stock-out note marked "Can\'t go"', () => {
	const order = {
		id: 'ord_1',
		lines: [
			{ lineId: 'l1', productId: 'p1', sku: 'SAR-1', quantity: 2 },
			{ lineId: 'l2', productId: 'p2', sku: 'BLO-1', quantity: 1, madeToOrder: true },
		],
	} as unknown as Order;
	const row = (lineId: string, over: Record<string, unknown> = {}) => ({
		rowId: `${lineId}_r`,
		lineId,
		variantId: `v_${lineId}`,
		quantity: 1,
		check: 'cant_go',
		reason: 'stained',
		comment: '',
		outcome: 'leave_out',
		...over,
	});
	const note = (...rows: unknown[]) =>
		({ id: 'son_1', number: 'SO/26-27/000004', locationId: 'loc_1', rows }) as unknown as StockOutNote;

	function setup(refuse: Error | null = null) {
		const moved: StockMove[] = [];
		const held: Array<Record<string, unknown>> = [];
		const released: unknown[] = [];
		const holds = new PieceHolds(
			{
				move: async (input: StockMove) => {
					if (refuse) throw refuse;
					moved.push(input);
				},
			} as never,
			{ save: async (hold: Record<string, unknown>) => void held.push(hold) } as never,
			{ release: async (_order: Order, lines: unknown) => void released.push(lines) } as never,
		);
		return { holds, moved, held, released };
	}

	it('lets a left-out piece go and holds it where it is, with the reason and the note’s number', async () => {
		const { holds, moved, held, released } = setup();
		await holds.settle(order, note(row('l1', { reason: 'damaged', comment: 'Torn pallu' })), 'adm_1', AT, context);
		expect(released).toEqual([[expect.objectContaining({ lineId: 'l1', quantity: 1 })]]);
		expect(moved).toMatchObject([
			{ variantId: 'v_l1', quantityDelta: 0, heldDelta: 1, reservedDelta: 0, locationId: 'loc_1' },
		]);
		expect(moved[0]).not.toHaveProperty('guardLocation');
		expect(held).toMatchObject([
			{ reason: 'damaged', note: 'damaged or torn: Torn pallu · SO/26-27/000004', quantity: 1, status: 'open' },
		]);
	});

	it('moves nothing for a made-to-order piece or a line the order no longer has', async () => {
		const { holds, moved, held, released } = setup();
		await holds.settle(
			order,
			note(row('l2'), row('l2', { outcome: 'swap' }), row('gone'), row('gone', { outcome: 'swap' })),
			'adm_1',
			AT,
			context,
		);
		expect([moved, held, released]).toEqual([[], [], []]);
	});

	it('refuses a swap with no spare piece free there, naming the SKU, and passes any other failure on', async () => {
		const swap = note(row('l1', { outcome: 'swap' }));
		const none = setup(new StockMovementRefusedError('v_l1'));
		await expect(none.holds.holdSwapped(order, swap, 'adm_1', AT, context)).rejects.toMatchObject({
			status: 409,
			response: {
				issues: [{ code: 'stock_out_swap_no_spare', path: 'rows', params: { sku: 'SAR-1' } }],
			},
		});
		expect(none.held).toEqual([]);
		const down = new Error('no primary');
		await expect(setup(down).holds.holdSwapped(order, swap, 'adm_1', AT, context)).rejects.toBe(down);
	});
});

describe('a tax invoice of the shopper’s own order', () => {
	const own = { id: 'ord_1', orderNumber: 'ST-2612-482190', userId: 'cus_1' };
	const invoices = [
		{ id: 'inv_1', status: 'cancelled' },
		{ id: 'inv_2', status: 'issued' },
	];
	const service = (taxInvoices: unknown = { listForOrder: async () => invoices }) =>
		new OrdersService(
			{ findByOrderNumber: async (number: string) => (number === own.orderNumber ? own : null) } as never,
			null,
			null,
			null,
			taxInvoices as never,
		);

	it('is found while it is in force, by the order’s number in either case', async () => {
		await expect(service().ownInvoice('cus_1', ' st-2612-482190 ', 'inv_2')).resolves.toBe(invoices[1]);
	});

	it('is "not found" when it is cancelled, of no order, or on someone else’s order', async () => {
		const gone = { status: 404, message: 'Invoice not found' };
		await expect(service().ownInvoice('cus_1', own.orderNumber, 'inv_1')).rejects.toMatchObject(gone);
		await expect(service().ownInvoice('cus_1', own.orderNumber, 'inv_9')).rejects.toMatchObject(gone);
		await expect(service(null).ownInvoice('cus_1', own.orderNumber, 'inv_2')).rejects.toMatchObject(gone);
		await expect(service().ownInvoice('cus_2', own.orderNumber, 'inv_2')).rejects.toMatchObject({ status: 404 });
	});
});

describe('taking back a payment typed in by hand', () => {
	const act = { every: false, ids: ['loc_1'] };
	const principal = { userId: 'adm_1', reach: { see: act, act } } as never;
	const bounced = { returnedOn: '2026-12-21', reason: 'No funds' } as never;
	const wrong = { reason: 'Typed on the wrong order' } as never;

	function setup() {
		const calls: unknown[][] = [];
		const undos = new Proxy(
			{},
			{
				get:
					(_target, step) =>
					async (...args: unknown[]) =>
						void calls.push([step, ...args]),
			},
		) as never;
		return {
			calls,
			orders: new OrderPaymentUndoController(undos),
			businesses: new BusinessReceiptUndoController(undos),
		};
	}

	it('hands each of the four steps its own record, and who acts with the places they work at', async () => {
		const { calls, orders, businesses } = setup();
		await orders.bounced('ord_1', 'pay_1', bounced, principal);
		await orders.enteredWrongly('ord_1', 'pay_1', wrong, principal);
		await businesses.bounced('biz_1', 'led_1', bounced, principal);
		await businesses.enteredWrongly('biz_1', 'led_1', wrong, principal);
		const actor = { id: 'adm_1', name: null, act };
		expect(calls).toEqual([
			['paymentBounced', 'ord_1', 'pay_1', bounced, principal, actor],
			['paymentEnteredWrongly', 'ord_1', 'pay_1', wrong, principal, actor],
			['receiptBounced', 'biz_1', 'led_1', bounced, principal, actor],
			['receiptEnteredWrongly', 'biz_1', 'led_1', wrong, principal, actor],
		]);
	});

	it('names nobody, with no places, where no one is signed in', async () => {
		const { calls, orders } = setup();
		await orders.bounced('ord_1', 'pay_1', bounced);
		expect(calls[0]?.at(-1)).toEqual({ id: null, name: null });
	});
});

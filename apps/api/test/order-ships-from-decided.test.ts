import { Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { OrderShipsFromService } from '../src/routing/order-ships-from.service';

/** OS-05: a line already on a tax invoice, or left out of the order, ships from where it was decided; the rest may move. */

const line = (lineId: string, over: Record<string, unknown> = {}) => ({
	lineId,
	productId: 'prd_1',
	variationId: `var_${lineId}`,
	title: { en: 'Kanchipuram Saree' },
	sku: `KAN-${lineId.toUpperCase()}`,
	quantity: 2,
	unitPriceINR: 1,
	unitPricePaid: 1,
	lineTotalINR: 2,
	lineTotalPaid: 2,
	...over,
});
const order = (second: Record<string, unknown> = {}) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-000001',
		currency: 'INR',
		status: 'placed',
		subtotalINR: 4,
		subtotalPaid: 4,
		totalINR: 4,
		totalPaid: 4,
		shipsFromLocationId: 'loc_bar',
		lines: [line('a'), line('b', second)],
	});
const invoice = (status: string, lineId = 'a') => ({ status, lines: [{ lineId, quantity: 2 }] });

function setup(current: Order, invoices: object[]) {
	const update = vi.fn(async (next: Order) => next);
	const place = (id: string) => ({ id, name: id, shortCode: id, active: true, warehouse: true, shipsOnline: true });
	const service = new OrderShipsFromService(
		{ findById: async () => current, update } as never,
		{ locationStock: async () => [] } as never,
		{ list: async () => [place('loc_bar'), place('loc_salt')] } as never,
		{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		{ append: async () => undefined } as never,
		{ release: async () => undefined, reserve: async () => undefined } as never,
		{ get: async () => ({ mode: 'auto' }) } as never,
		{ scope: async () => ({ all: true, ids: [] }) } as never,
		null,
		{ listForOrder: async () => invoices } as never,
	);
	const assign = (places: { a: string; b: string }) =>
		service.assign(
			'ord_1',
			{ locationId: null, lines: places, afterTransfer: false, revision: 0, reason: '' },
			undefined,
		);
	return { assign, update };
}
const stays = (sku: string) => ({
	status: 409,
	response: { issues: [{ code: 'ships_from_line_invoiced', path: 'lines', params: { sku } }] },
});

describe('where a decided line ships from', () => {
	it('stays the place it was invoiced at: moving it is refused by its SKU and nothing is saved', async () => {
		const { assign, update } = setup(order(), [invoice('issued')]);
		await expect(assign({ a: 'loc_salt', b: 'loc_bar' })).rejects.toMatchObject(stays('KAN-A'));
		expect(update).not.toHaveBeenCalled();
	});

	it('leaves the other lines free to go from another place', async () => {
		const { assign, update } = setup(order(), [invoice('issued')]);
		const saved = await assign({ a: 'loc_bar', b: 'loc_salt' });
		expect(update).toHaveBeenCalledOnce();
		expect(saved.lines.map((row) => row.fromLocationId ?? saved.shipsFromLocationId)).toEqual([
			'loc_bar',
			'loc_salt',
		]);
	});

	it('is decided too when the whole line was left out, and is free again once its invoice is cancelled', async () => {
		const leftOut = [
			{ quantity: 2, reason: 'damaged', noteNumber: 'SON-1', at: '2026-12-20T06:00:00.000Z', by: null },
		];
		const all = setup(order({ leftOut }), []);
		await expect(all.assign({ a: 'loc_bar', b: 'loc_salt' })).rejects.toMatchObject(stays('KAN-B'));
		const cancelled = setup(order(), [invoice('cancelled')]);
		await cancelled.assign({ a: 'loc_salt', b: 'loc_bar' });
		expect(cancelled.update).toHaveBeenCalledOnce();
	});
});

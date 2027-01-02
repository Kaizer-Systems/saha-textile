import { ConflictException } from '@nestjs/common';
import { Order, OrderSettings, type StockOutNote } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Order to Invoice brief: a cancelled order keeps no open stock-out note. Opening a Processing order's page made its
 * note, and Cancel and refund (which cancels through the same status step) left that note open on the cancelled order,
 * where its pieces would go on counting as "Being checked". The cancel now cancels each open note in its own
 * transaction; an invoiced note keeps its status.
 */

const NOW = new Date('2026-12-22T06:00:00.000Z');
const address = {
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700029',
	country: 'IN',
};
const line = {
	lineId: 'l1',
	productId: 'p1',
	title: { en: 'Kanjivaram saree' },
	sku: 'SAR-1',
	quantity: 1,
	unitPriceINR: 6_000,
	unitPricePaid: 6_000,
	lineTotalINR: 6_000,
	lineTotalPaid: 6_000,
};
const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2612-000064',
	currency: 'INR',
	lines: [line],
	subtotalINR: 6_000,
	subtotalPaid: 6_000,
	totalINR: 6_000,
	totalPaid: 6_000,
	status: 'processing',
	paymentStatus: 'unpaid',
	channel: 'admin',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
	addresses: { billing: address, delivery: address },
	createdAt: '2026-12-21T05:00:00.000Z',
});

const note = (over: Partial<StockOutNote> = {}): StockOutNote =>
	({
		id: 'sn_1',
		number: 'SN/26-27/000001',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000064',
		locationId: 'loc_1',
		status: 'open',
		rows: [],
		printedAt: null,
		printedBy: null,
		invoiceId: null,
		createdAt: '2026-12-21T06:00:00.000Z',
		createdBy: 'adm_1',
		updatedAt: '2026-12-21T06:00:00.000Z',
		revision: 3,
		...over,
	}) as StockOutNote;

function harness(
	notes: StockOutNote[] | null,
	save: (n: StockOutNote) => Promise<StockOutNote> = async (n) => n,
	status: Order['status'] = 'processing',
) {
	let stored: Order = { ...order, status };
	const update = vi.fn(async (next: Order) => {
		stored = { ...next, revision: next.revision + 1 };
		return stored;
	});
	const repo = notes && {
		forOrder: vi.fn(async () => notes),
		save: vi.fn(async (next: StockOutNote, _revision: number, _context: unknown) => save(next)),
	};
	const args: unknown[] = [
		{ findById: async () => stored, update },
		{ listByOrder: async () => [] },
		{ listByOrder: async () => [] },
		{ listByOrder: async () => [], courierNames: async () => [] },
		{ get: async () => OrderSettings.parse({}) },
		{ findById: async () => null },
		{ balance: async () => 0, append: async () => undefined, list: async () => ({ rows: [], total: 0 }) },
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async () => 'x', issue: async () => 'y' },
		{ check: async (input: object) => input },
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) },
		{ release: async () => undefined, sell: async () => new Map() },
		...Array<null>(18).fill(null),
		repo,
	];
	const service = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(...args);
	return { service, update, repo, stored: () => stored };
}

const actor = { id: 'adm_1', name: 'Staff' };
const cancel = {
	to: 'cancelled',
	comment: null,
	shipped: null,
	delivered: null,
	cancel: { reason: 'customerAsked', note: 'Changed her mind' },
	lineIds: [],
	revision: 0,
} as never;

describe('a cancelled order keeps no open stock-out note', () => {
	it('cancels each open note in the cancel’s own transaction, over the revision it read', async () => {
		const h = harness([note(), note({ id: 'sn_2', status: 'invoiced', invoiceId: 'inv_1' })]);
		const detail = await h.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(detail.order.status).toBe('cancelled');
		expect(h.repo?.forOrder).toHaveBeenCalledWith('ord_1', { tx: 1 });
		expect(h.repo?.save).toHaveBeenCalledTimes(1);
		expect(h.repo?.save).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'sn_1', status: 'cancelled', updatedAt: NOW.toISOString() }),
			3,
			{ tx: 1 },
		);
	});

	it('leaves the notes alone on any other step', async () => {
		const h = harness([note()], undefined, 'placed');
		await h.service.changeStatus('ord_1', { ...(cancel as object), to: 'processing' } as never, actor, NOW);
		// Read once for the History of the answer, never in the step, and never saved.
		expect(h.repo?.forOrder).not.toHaveBeenCalledWith('ord_1', { tx: 1 });
		expect(h.repo?.save).not.toHaveBeenCalled();
	});

	it('cancels as before where no note can be read', async () => {
		const h = harness(null);
		const detail = await h.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(detail.order.status).toBe('cancelled');
	});

	it('refuses the cancel, changing nothing, when a piece was marked at the same moment', async () => {
		const h = harness([note()], async () => {
			throw new Error('stock_out_note_changed');
		});
		const refused = h.service.changeStatus('ord_1', cancel, actor, NOW);
		await expect(refused).rejects.toBeInstanceOf(ConflictException);
		await expect(refused).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ code: 'stale_revision' })] },
		});
		expect(h.update).not.toHaveBeenCalled();
	});

	it('passes any other failure on', async () => {
		const h = harness([note()], async () => {
			throw new Error('connection lost');
		});
		await expect(h.service.changeStatus('ord_1', cancel, actor, NOW)).rejects.toThrow('connection lost');
	});
});

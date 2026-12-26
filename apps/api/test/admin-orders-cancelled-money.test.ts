import { Order, type OrderPayment, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Brief "Refunds, fees and draft entries" B7-RF3 (owner, 22 Dec 2026: "Yes, as drawn"). A cancelled order owes nothing:
 * its balance is worked out from its payments when it is cancelled and again each time a refund goes back, in that
 * refund's transaction, so the order page reads Paid so far = paid − refunded, Refunded, and Due now ₹0. The order's
 * refunds still owed (refused, or not answered) come with its detail for "Refund refused" and "Refund still due".
 */

const NOW = new Date('2026-12-22T05:00:00.000Z');
const address = {
	fullName: 'Priya Sharma',
	line1: '10 Sample Street',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
};
const baseOrder = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2612-000064',
	currency: 'INR',
	lines: [
		{
			lineId: 'l1',
			productId: 'p1',
			title: { en: 'Maroon Temple Border Semi Crepe Saree' },
			sku: 'ST-SEM-3001-3001-base',
			quantity: 2,
			unitPriceINR: 2_500,
			unitPricePaid: 2_500,
			lineTotalINR: 5_000,
			lineTotalPaid: 5_000,
		},
	],
	subtotalINR: 5_000,
	subtotalPaid: 5_000,
	totalINR: 5_000,
	totalPaid: 5_000,
	status: 'processing',
	paymentStatus: 'paid',
	channel: 'admin',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Priya Sharma' },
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
	createdAt: '2026-04-30T05:00:00.000Z',
});

const payment = (over: Partial<OrderPayment> = {}): OrderPayment =>
	({
		id: 'pay_gc',
		orderId: 'ord_1',
		method: 'giftCard',
		state: 'received',
		amountINR: 1_750,
		currency: 'INR',
		amount: 1_750,
		reference: 'CZQP',
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: '2026-12-20',
		receiptNumber: 'RC/26-27/000081',
		note: null,
		proofMediaId: null,
		recordedBy: 'adm_1',
		recordedAt: '2026-12-20T05:00:00.000Z',
		...over,
	}) as OrderPayment;
const online = (over: Partial<OrderPayment> = {}) =>
	payment({
		id: 'pay_on',
		method: 'gateway',
		amountINR: 3_250,
		amount: 3_250,
		receiptNumber: 'RC/26-27/000082',
		...over,
	});

const voucher = (over: Record<string, unknown> = {}) => ({
	id: 'rf_17',
	how: 'gateway',
	number: 'RF/26-27/000017',
	paymentId: 'pay_gc',
	status: 'refunded',
	amountINR: 1_750,
	amount: 1_750,
	refusal: null,
	...over,
});

function harness(options: { order?: Order; payments?: OrderPayment[]; vouchers?: unknown[] | null } = {}) {
	let stored: Order | null = options.order ?? baseOrder;
	const update = vi.fn(async (next: Order, _revision: number, _context?: unknown) => {
		stored = { ...next, revision: next.revision + 1 };
		return stored;
	});
	const args: unknown[] = [
		{ findById: async () => stored, update },
		{ listByOrder: async () => options.payments ?? [] },
		{ listByOrder: async () => [] },
		{ listByOrder: async () => [], courierNames: async () => [] },
		{ get: async () => OrderSettings.parse({}) },
		{ findById: async () => null },
		{ balance: async () => 0, append: async () => undefined, list: async () => ({ rows: [] }) },
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async () => 'x', issue: async () => 'y' },
		{ check: async (input: object) => input },
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) },
		{ release: async () => undefined, sell: async () => new Map() },
		...Array<null>(10).fill(null),
		{ listForOrder: async () => [] },
		...Array<null>(6).fill(null),
		options.vouchers === null ? null : { listForOrder: async () => options.vouchers ?? [] },
	];
	const service = new (AdminOrdersService as unknown as new (...parts: unknown[]) => AdminOrdersService)(...args);
	return {
		service,
		update,
		stored: () => stored as Order,
		drop: () => {
			stored = null;
		},
	};
}

const actor = { id: 'adm_1', name: 'Owner' };
const cancel = {
	to: 'cancelled',
	comment: null,
	shipped: null,
	delivered: null,
	cancel: { reason: 'customerAsked', note: null },
	lineIds: [],
	revision: 0,
} as never;

describe('a cancelled order owes nothing (B7-RF3)', () => {
	it('works the balance out when it is cancelled: nothing due, nothing paid ahead, the status as it was', async () => {
		const paid = harness({ payments: [payment(), online()] });
		const detail = await paid.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(detail.order.balance).toMatchObject({ paidINR: 5_000, refundedINR: 0, dueINR: 0, paidAheadINR: 0 });
		expect(detail.order.paymentStatus).toBe('paid');
		// An unpaid order cancelled owes nothing either, and stays Unpaid.
		const unpaid = harness({ order: { ...baseOrder, paymentStatus: 'unpaid', balance: undefined } });
		const left = await unpaid.service.changeStatus('ord_1', cancel, actor, NOW);
		expect(left.order.balance).toMatchObject({ paidINR: 0, dueINR: 0, paidAheadINR: 0, totalINR: 5_000 });
		expect(left.order.paymentStatus).toBe('unpaid');
	});

	it('works it out again in the refund’s own transaction once money has gone back: part refunded, then refunded', async () => {
		const order = { ...baseOrder, status: 'cancelled' as const };
		const part = harness({ order, payments: [payment({ state: 'refunded' }), online()] });
		await part.service.moneyMoved('ord_1', { tx: 2 } as never);
		expect(part.update).toHaveBeenCalledWith(expect.anything(), 0, { tx: 2 }, expect.anything());
		expect(part.stored().balance).toMatchObject({
			paidINR: 5_000,
			refundedINR: 1_750,
			dueINR: 0,
			paidAheadINR: 0,
		});
		expect(part.stored().paymentStatus).toBe('part_refunded');
		const all = harness({ order, payments: [payment({ state: 'refunded' }), online({ state: 'refunded' })] });
		await all.service.moneyMoved('ord_1', {} as never);
		expect(all.stored().balance).toMatchObject({ paidINR: 5_000, refundedINR: 5_000, dueINR: 0 });
		expect(all.stored().paymentStatus).toBe('refunded');
	});

	it('follows the money of an order that goes on too, and leaves one that is gone, or has nothing new, as it is', async () => {
		// ₹1,750 of the ₹5,000 went back while the order is still being packed: what is paid is worked out again.
		const open = harness({ payments: [payment({ state: 'refunded' }), online()] });
		await open.service.moneyMoved('ord_1', {} as never);
		expect(open.stored()).toMatchObject({ status: 'processing', balance: { paidINR: 5_000, refundedINR: 1_750 } });
		// Asked again with nothing changed since, nothing is written.
		await open.service.moneyMoved('ord_1', {} as never);
		expect(open.update).toHaveBeenCalledOnce();
		const gone = harness();
		gone.drop();
		await gone.service.moneyMoved('ord_1', {} as never);
		expect(gone.update).not.toHaveBeenCalled();
	});
});

describe('the order’s refunds still owed come with its detail (B7-RF3)', () => {
	it('lists the refused and unanswered refund vouchers with the gateway’s words, and none when all went back', async () => {
		const h = harness({
			vouchers: [
				voucher(),
				voucher({
					id: 'rf_18',
					number: 'RF/26-27/000018',
					paymentId: 'pay_on',
					status: 'failed',
					amountINR: 3_250,
					refusal: 'Invalid reference number',
				}),
				voucher({ id: 'rf_19', number: 'RF/26-27/000019', status: 'waiting_for_gateway', amountINR: 100 }),
				voucher({ id: 'rf_20', status: 'kept' }),
			],
		});
		expect((await h.service.detail('ord_1', NOW)).refundsDue).toEqual([
			{
				id: 'rf_18',
				number: 'RF/26-27/000018',
				paymentId: 'pay_on',
				status: 'failed',
				amountINR: 3_250,
				refusal: 'Invalid reference number',
				actions: ['ask_gateway', 'pay_by_bank'],
			},
			{
				id: 'rf_19',
				number: 'RF/26-27/000019',
				paymentId: 'pay_gc',
				status: 'waiting_for_gateway',
				amountINR: 100,
				refusal: null,
				actions: ['ask_gateway'],
			},
		]);
		expect((await harness({ vouchers: [voucher()] }).service.detail('ord_1', NOW)).refundsDue).toBeUndefined();
		expect((await harness({ vouchers: null }).service.detail('ord_1', NOW)).refundsDue).toBeUndefined();
	});
});

import { Order, OrderSettings, type PaymentRequest } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { PaymentRequestSweep } from '../src/admin-orders/payment-request-sweep';
import { type LinkEnd, PaymentRequestsService } from '../src/admin-orders/payment-requests.service';
import { cancelClaims } from './payment-request-claims';

const order = Order.parse({
	id: 'ord_1',
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	lines: [
		{
			lineId: 'l1',
			productId: 'p1',
			title: { en: 'Saree' },
			sku: 'S',
			quantity: 1,
			unitPriceINR: 5_000,
			unitPricePaid: 5_000,
			lineTotalINR: 5_000,
			lineTotalPaid: 5_000,
		},
	],
	subtotalINR: 5_000,
	subtotalPaid: 5_000,
	totalINR: 5_000,
	totalPaid: 5_000,
	status: 'awaiting_payment',
	paymentStatus: 'request_sent',
	balance: {
		goodsINR: 5_000,
		couponINR: 0,
		shippingINR: 0,
		totalINR: 5_000,
		paidINR: 0,
		dueINR: 5_000,
		paidAheadINR: 0,
	},
});
const request = {
	id: 'req_1',
	orderId: 'ord_1',
	number: 'ST-2611-482190/Q1',
	gateway: 'ccavenue',
	status: 'active',
	expiresAt: '2026-11-19T06:00:00.000Z',
} as PaymentRequest;

describe('the payment request expiry sweep (pl05, ol03)', () => {
	it('marks a request that ran out as expired, and the order is stored as needing attention', async () => {
		const metas: unknown[] = [];
		let stored = order;
		const orders = new AdminOrdersService(
			{
				findById: async () => stored,
				update: async (next: Order, _rev: number, _ctx: unknown, meta: unknown) => {
					metas.push(meta);
					stored = next;
					return next;
				},
			} as never,
			{ listByOrder: async () => [] } as never,
			{ listByOrder: async () => [{ ...request, status: 'expired' }], change: async () => true } as never,
			{} as never,
			{ get: async () => OrderSettings.parse({}) } as never,
			{} as never,
			{} as never,
			NOT_CONNECTED_EINVOICE,
			NOT_CONNECTED_EWAYBILL,
			{} as never,
			{} as never,
			{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
			{} as never,
		);
		const row = { ...request };
		const requests = {
			listExpired: async () => [request],
			listToAskAgain: async () => [],
			findById: async () => row,
			listByOrder: async () => [row],
			...cancelClaims(() => [row]),
		};
		const links = new PaymentRequestsService(
			orders,
			{} as never,
			{} as never,
			requests as never,
			{} as never,
			{} as never,
			{} as never,
			new Map() as never,
			{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({}) } as never,
			{} as never,
			{} as never,
		);
		const sweep = new PaymentRequestSweep(requests, links, {} as never);
		expect(await sweep.sweep(new Date('2026-11-20T06:00:00.000Z'))).toBe(1);
		expect(row.status).toBe('expired');
		expect(stored).toMatchObject({ paymentStatus: 'unpaid', status: 'awaiting_payment' });
		expect(metas[0]).toEqual({ attention: ['requestExpiredUnpaid'] });
		expect(stored.history.at(-1)).toMatchObject({ kind: 'paymentRequest', detail: { expired: true } });
		// Read again by a copy whose lease ran out: the link has its end already, and nothing is marked twice.
		expect(await sweep.sweep(new Date('2026-11-20T06:01:00.000Z'))).toBe(0);
		expect(metas).toHaveLength(1);
	});

	it('asks every gateway about a link at its end: paid or waiting leave it, any other end marks it (1 Dec, A-41)', async () => {
		const run = async (gateway: 'ccavenue' | 'paypal', end: LinkEnd) => {
			const calls: unknown[] = [];
			const sweep = new PaymentRequestSweep(
				{
					listExpired: async () => [{ ...request, gateway }],
					listToAskAgain: async () => [],
				},
				{
					closeAtEnd: async (row) => (calls.push(['ask', row.gateway]), end),
					expire: async (row, how) => (calls.push(['expire', how]), true),
					askAgain: async () => undefined,
				},
				{} as never,
			);
			return { marked: await sweep.sweep(new Date('2026-11-20T06:00:00.000Z')), calls };
		};
		for (const gateway of ['ccavenue', 'paypal'] as const) {
			for (const end of ['cancelled', 'expired'] as const)
				expect(await run(gateway, end)).toEqual({
					marked: 1,
					calls: [
						['ask', gateway],
						['expire', end],
					],
				});
			for (const end of ['paid', 'waiting'] as const)
				expect(await run(gateway, end)).toEqual({ marked: 0, calls: [['ask', gateway]] });
		}
	});
});

import { Order, OrderSettings } from '@saha-textile/contracts';
import { NOT_CONNECTED_EINVOICE, NOT_CONNECTED_EWAYBILL } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';

/** Brief 26 N10: an order cancelled goes into the audit trail with its number, reason, note and total; nothing else does. */

const NOW = new Date('2026-11-27T10:00:00.000Z');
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
	orderNumber: 'ST-2611-482190',
	currency: 'INR',
	lines: [line],
	subtotalINR: 6_000,
	subtotalPaid: 6_000,
	totalINR: 6_000,
	totalPaid: 6_000,
	status: 'placed',
	paymentStatus: 'unpaid',
	channel: 'admin',
	buyer: { kind: 'person', customerId: 'cus_1', name: 'Ananya Das' },
	addresses: { billing: address, delivery: address },
	balance: {
		goodsINR: 6_000,
		couponINR: 0,
		shippingINR: 0,
		totalINR: 6_000,
		paidINR: 0,
		dueINR: 6_000,
		paidAheadINR: 0,
	},
	createdAt: '2026-11-27T05:00:00.000Z',
});

const harness = (withAudit = true) => {
	let stored: Order = order;
	const audit = { append: vi.fn(async (_entry: unknown, _context?: unknown) => {}) };
	const service = new AdminOrdersService(
		{
			findById: async () => stored,
			update: async (next: Order) => {
				stored = { ...next, revision: next.revision + 1 };
				return stored;
			},
		} as never,
		{ listByOrder: async () => [] } as never,
		{ listByOrder: async () => [] } as never,
		{ listByOrder: async () => [], courierNames: async () => [] } as never,
		{ get: async () => OrderSettings.parse({}) } as never,
		{ findById: async () => null } as never,
		{ balance: async () => 0, append: async () => undefined } as never,
		NOT_CONNECTED_EINVOICE,
		NOT_CONNECTED_EWAYBILL,
		{ childNumber: async () => 'x', issue: async () => 'y' } as never,
		{ check: async (input: object) => input } as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) } as never,
		{ release: async () => undefined, sell: async () => new Map() } as never,
		null,
		null,
		null,
		null,
		null,
		withAudit ? (audit as never) : null,
	);
	return { service, audit };
};

const actor = { id: 'adm_1', name: 'Staff' };
const step = { comment: null, shipped: null, delivered: null, cancel: null, lineIds: [], revision: 0 };

describe('an order cancelled in the audit trail', () => {
	it('records the cancelling with the order’s number, the reason, the note and the total', async () => {
		const h = harness();
		await h.service.changeStatus(
			'ord_1',
			{ ...step, to: 'cancelled', cancel: { reason: 'customerAsked', note: 'Changed her mind' } } as never,
			actor,
			NOW,
		);
		expect(h.audit.append).toHaveBeenCalledTimes(1);
		expect(h.audit.append.mock.calls[0]?.[0]).toMatchObject({
			actorUserId: 'adm_1',
			action: 'order.cancel',
			entityType: 'order',
			entityId: 'ord_1',
			metadata: {
				orderNumber: 'ST-2611-482190',
				reason: 'customerAsked',
				note: 'Changed her mind',
				totalINR: 6_000,
			},
		});
		// In the cancel's own transaction: neither stands without the other.
		expect(h.audit.append.mock.calls[0]?.[1]).toEqual({ tx: 1 });
	});

	it('records an empty note when none was given', async () => {
		const h = harness();
		await h.service.changeStatus(
			'ord_1',
			{ ...step, to: 'cancelled', cancel: { reason: 'outOfStock' } } as never,
			actor,
			NOW,
		);
		expect(h.audit.append.mock.calls[0]?.[0]).toMatchObject({ metadata: { reason: 'outOfStock', note: '' } });
	});

	it('records nothing for another step', async () => {
		const h = harness();
		await h.service.changeStatus('ord_1', { ...step, to: 'processing' } as never, actor, NOW);
		expect(h.audit.append).not.toHaveBeenCalled();
	});

	it('cancels as before without an audit trail', async () => {
		const h = harness(false);
		await expect(
			h.service.changeStatus(
				'ord_1',
				{ ...step, to: 'cancelled', cancel: { reason: 'customerAsked' } } as never,
				actor,
				NOW,
			),
		).resolves.toBeDefined();
	});
});

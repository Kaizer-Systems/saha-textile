import { describe, expect, it, vi } from 'vitest';

import { UnsentOrders } from '../src/purchasing/unsent-orders';
import { STEP } from './steps';

/** A purchase order whose mail can't go after the order was saved as sent: what it says then. */

const sentNow = {
	id: 'po_1',
	number: 'PO/26-27/000001',
	supplierName: 'Bishnupur Weavers',
	status: 'sent',
	sentAt: '2026-11-24T05:00:00.000Z',
	sentVia: 'email',
	sentBy: 'adm_1',
	shopSnapshot: { legalName: 'Saha Textile' },
	supplierOnPaper: { name: 'Bishnupur Weavers' },
	version: 4,
};

/** What the order does when its mailbox gives the mail up. */
const givenUp = async (found: unknown, before: unknown = null) => {
	const orders = { findById: vi.fn(async () => found), save: vi.fn(async () => 5) };
	const log = { append: vi.fn(async () => undefined) };
	await new UnsentOrders(orders as never, log as never).takeBack({ id: 'po_1', version: 4, before } as never, STEP);
	return { orders, log };
};

describe('an order whose mail can’t go', () => {
	it('is a draft again when it was sent for the first time', async () => {
		const { orders, log } = await givenUp(sentNow);
		expect(orders.findById).toHaveBeenCalledExactlyOnceWith('po_1', STEP);
		expect(orders.save).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				status: 'draft',
				sentAt: null,
				sentVia: null,
				sentBy: null,
				shopSnapshot: null,
				supplierOnPaper: null,
			}),
			4,
			STEP,
		);
		expect(log.append).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				actorUserId: 'adm_1',
				action: 'purchase.order.send_refused',
				entityType: 'purchase_order',
				entityId: 'po_1',
				retentionTier: 'financial_security',
				metadata: {
					text: 'The email with PO/26-27/000001 for Bishnupur Weavers could not be sent. The order is a draft again.',
				},
			}),
			STEP,
		);
	});

	it('says its earlier sending again when it was sent before', async () => {
		const before = { sentAt: '2026-11-21T05:00:00.000Z', sentVia: 'pdf', sentBy: 'adm_2' };
		const { orders, log } = await givenUp(sentNow, before);
		expect(orders.save).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ ...sentNow, ...before, updatedAt: expect.any(String) }),
			4,
			STEP,
		);
		expect(log.append).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				metadata: { text: 'The email with PO/26-27/000001 for Bishnupur Weavers could not be sent.' },
			}),
			STEP,
		);
	});

	it('stays as it is when it was changed meanwhile, and its history says it', async () => {
		const { orders, log } = await givenUp({ ...sentNow, status: 'part_received', version: 5 });
		expect(orders.save).not.toHaveBeenCalled();
		expect(log.append).toHaveBeenCalledTimes(1);
	});

	it('has nothing to say when it is gone', async () => {
		const { orders, log } = await givenUp(null);
		expect(orders.save).not.toHaveBeenCalled();
		expect(log.append).not.toHaveBeenCalled();
	});
});

import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';

/**
 * Nest reads each class's constructor types from decorator metadata, which the compiler writes as
 * `typeof X === "undefined" ? Object : X`. Every other test loads the real services, so this one loads
 * the two background rounds with their service missing, as a module cycle would leave it, to show the
 * metadata falls back to Object instead of failing.
 */
vi.mock('../src/shop-checkout/shop-payments.service', async (load) => ({
	...(await load<object>()),
	ShopPaymentsService: undefined,
}));
vi.mock('../src/mailboxes/inbox.service', async (load) => ({ ...(await load<object>()), InboxService: undefined }));

describe('background rounds without the service they are given', () => {
	// The two imports load large module trees (about 0.7 s alone); a whole parallel run can take them past the
	// 5 s default, which was the one way this test failed (orders chat, 1 Dec), so it gets 30 s.
	it('still declares each round, with Object for the missing type', { timeout: 30_000 }, async () => {
		const types = (target: object) => Reflect.getMetadata('design:paramtypes', target) as unknown[];
		const { ShopPaymentSweep } = await import('../src/shop-checkout/shop-payment-sweep.js');
		const { UndoSendDispatcher } = await import('../src/mailboxes/undo-send.dispatcher.js');
		// The second parameter is the optional job registry (`ScheduledJobs | null`), which a union also declares as Object.
		expect(types(ShopPaymentSweep)).toEqual([Object, Object]);
		expect(types(UndoSendDispatcher)).toEqual([Object, Object]);
	});
});

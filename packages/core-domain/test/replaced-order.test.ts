import type { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { replacedByNewerOrder } from '../src';

const order = (...details: Array<Record<string, string | boolean>>): Pick<Order, 'history'> => ({
	history: details.map((detail) => ({
		at: '2026-12-24T10:00:00.000Z',
		kind: 'status',
		by: null,
		byName: null,
		from: 'awaiting_payment',
		to: 'cancelled',
		comment: null,
		detail,
		messages: [],
	})),
});

describe('the newer order that took an unpaid one’s place', () => {
	it('is named by the cancel, with the coupons that went with it', () => {
		expect(replacedByNewerOrder(order({ reason: 'notPaid', replacedBy: 'ST-2' }))).toEqual({
			orderNumber: 'ST-2',
			coupon: null,
			inRupees: false,
		});
		expect(replacedByNewerOrder(order({ reason: 'notPaid', replacedBy: 'ST-2', coupon: 'PUJA500' }))).toEqual({
			orderNumber: 'ST-2',
			coupon: 'PUJA500',
			inRupees: false,
		});
	});

	it('is known as made by staff when they switched the order to rupees (owner, 25 Dec 2026)', () => {
		expect(
			replacedByNewerOrder(order({ reason: 'paymentNotReceived', replacedBy: 'ST-2', inRupees: true })),
		).toMatchObject({ orderNumber: 'ST-2', inRupees: true });
	});

	it('is none for an order cancelled for another reason, or not at all', () => {
		expect(replacedByNewerOrder(order({ reason: 'notPaid', auto: true }))).toBeNull();
		expect(replacedByNewerOrder(order())).toBeNull();
	});
});

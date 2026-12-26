import { describe, expect, it } from 'vitest';

import { heldMoneyRights } from './order-money-rights';

import type { Order } from '@saha-textile/contracts';

/** Who may do what with money held on an order (OA-07, OA-08). */

const order = (buyer: unknown) => ({ buyer }) as unknown as Pick<Order, 'buyer'>;
const shopper = order({ kind: 'person', customerId: 'cus_1', name: 'Ananya Sen' });
const all = ['order.index', 'refund.action', 'order.create'];

describe('what a person may do with held money', () => {
	it('gives it back only with both See orders and Give money back', () => {
		expect(heldMoneyRights(all, shopper)).toEqual({ giveBack: true, account: true, wallet: true, another: true });
		for (const one of [['order.index'], ['refund.action'], ['order.edit', 'order.create']])
			expect(heldMoneyRights(one, shopper)).toEqual({
				giveBack: false,
				account: true,
				wallet: false,
				another: false,
			});
		// Another item is a new order: Order › Create too.
		expect(heldMoneyRights(['order.index', 'refund.action'], shopper)).toMatchObject({
			wallet: true,
			another: false,
		});
	});

	it('refunds a guest’s money only, and offers a business its own account', () => {
		const refundOnly = { giveBack: true, account: false, wallet: false, another: false };
		for (const buyer of [
			null,
			{ kind: 'person', customerId: null, name: 'Guest' },
			{ kind: 'business', businessId: null, customerId: 'cus_1' },
		])
			expect(heldMoneyRights(all, order(buyer))).toEqual(refundOnly);
		expect(heldMoneyRights(all, null)).toEqual(refundOnly);
		expect(heldMoneyRights(all, order({ kind: 'business', businessId: 'biz_1' })).another).toBe(true);
	});
});

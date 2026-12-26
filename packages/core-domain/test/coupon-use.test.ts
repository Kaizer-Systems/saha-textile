import type { Order, OrderStatus } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { couponBuyerKey, couponUseComesBack, couponUseWaits } from '../src/orders/coupon-use';

/** Every status an order can have: a status added later does not compile until it is placed in this table. */
const EVERY: Readonly<Record<OrderStatus, { held: boolean; backWithNoParcel: boolean }>> = {
	open: { held: true, backWithNoParcel: false },
	awaiting_payment: { held: true, backWithNoParcel: false },
	placed: { held: false, backWithNoParcel: false },
	processing: { held: false, backWithNoParcel: false },
	packed: { held: false, backWithNoParcel: false },
	shipped: { held: false, backWithNoParcel: false },
	out_for_delivery: { held: false, backWithNoParcel: false },
	delivered: { held: false, backWithNoParcel: false },
	not_delivered: { held: false, backWithNoParcel: false },
	cancelled: { held: false, backWithNoParcel: true },
};
const statuses = Object.keys(EVERY) as OrderStatus[];

/** One rule for a coupon use, whatever ended the order: `couponUseComesBack`. */
describe('a coupon use', () => {
	it('comes back only when the whole order is cancelled before any parcel left', () => {
		// Returns, a parcel that came back or was lost, and a part cancelled leave the order in its own status: never.
		for (const status of statuses) {
			expect(couponUseComesBack({ status, parcelsLeft: 0 })).toBe(EVERY[status].backWithNoParcel);
			expect(couponUseComesBack({ status, parcelsLeft: 1 })).toBe(false);
		}
	});

	it('is held, not spent, until the order is placed', () => {
		for (const status of statuses) expect(couponUseWaits(status)).toBe(EVERY[status].held);
	});

	it('counts for the business an order was made for, else for its customer', () => {
		const buyer: NonNullable<Order['buyer']> = {
			kind: 'person',
			customerId: 'cus_1',
			businessId: null,
			name: 'Asma',
			email: null,
			mobile: null,
			gstin: null,
			businessName: null,
			taxId: null,
		};
		expect(couponBuyerKey({ buyer, userId: 'cus_9' })).toBe('customer:cus_1');
		const business = { ...buyer, kind: 'business' as const, customerId: null, businessId: 'biz_1' };
		expect(couponBuyerKey({ buyer: business, userId: null })).toBe('business:biz_1');
		expect(couponBuyerKey({ userId: 'cus_9' })).toBe('customer:cus_9');
		expect(couponBuyerKey({ userId: null })).toBe('customer:unknown');
	});
});

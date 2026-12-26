import type { Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { giveCouponUsesBack } from '../src/admin-orders/coupon-uses';

/** An order's coupon use comes back only when the whole order was cancelled before any parcel left. */

const context = { session: 'tx' } as never;
const order = (status: Order['status'], couponIds: string[]) =>
	({ id: 'ord_1', status, coupons: couponIds.map((couponId) => ({ couponId })) }) as unknown as Order;

describe('a coupon’s use when an order ends', () => {
	it('comes back, for each coupon of an order cancelled before a parcel left', async () => {
		const releaseUse = vi.fn(async () => undefined);
		await giveCouponUsesBack({ releaseUse } as never, order('cancelled', ['cpn_puja', 'cpn_silk']), 0, context);
		expect(releaseUse.mock.calls).toEqual([
			['cpn_puja', 'ord_1', context],
			['cpn_silk', 'ord_1', context],
		]);
	});

	it('stays used when a parcel had left, or the order was not cancelled', async () => {
		const releaseUse = vi.fn(async () => undefined);
		await giveCouponUsesBack({ releaseUse } as never, order('cancelled', ['cpn_puja']), 1, context);
		await giveCouponUsesBack({ releaseUse } as never, order('open', ['cpn_puja']), 0, context);
		await giveCouponUsesBack({ releaseUse } as never, order('delivered', ['cpn_puja']), 0, context);
		expect(releaseUse).not.toHaveBeenCalled();
	});
});

import { describe, expect, it } from 'vitest';

import { leftOutINR } from './order-left-out';

import type { Order } from '@saha-textile/contracts';

const line = (over: Record<string, unknown>) => ({ quantity: 1, lineTotalINR: 2_100, couponINR: 0, ...over });
const out = (quantity: number) => ({ quantity, reason: 'damaged', noteNumber: 'SN/26-27/000001' });

describe('what left-out pieces were worth (picture 3)', () => {
	it('takes a whole line, a share of a line, its coupon off, and nothing without left-out pieces', () => {
		const order = {
			lines: [
				line({ leftOut: [out(1)] }),
				line({ quantity: 3, lineTotalINR: 6_300, couponINR: 300, leftOut: [out(1)] }),
				line({ quantity: 2, lineTotalINR: 1_000, couponINR: undefined, leftOut: [out(2)] }),
				line({ leftOut: [] }),
				line({}),
			],
		} as unknown as Order;
		// ₹2,100 + (₹6,000 × 1/3) + ₹1,000.
		expect(leftOutINR(order)).toBe(5_100);
		expect(leftOutINR(null)).toBe(0);
	});
});

import { describe, expect, it } from 'vitest';

import { ReturnStart } from '../src/returns';

/**
 * Owner's note on B7-RF2 (22 Dec 2026): "its value cannot be negative and cannot exceed the sum total of returned
 * before+return now being greater than qty bought". The API's own boundary for Start a return takes whole quantities
 * from 0 only (pieces, or tenths of a metre for fabric); the limit against what was bought is the service's
 * `return_too_many`.
 */
describe('Start a return: the quantity to return now', () => {
	const write = (quantity: number) => ({
		lines: [{ lineId: 'l1', quantity }],
		reason: 'damaged_on_arrival',
		how: 'pickup',
		refundTo: 'original_payment',
	});

	it('takes a whole quantity from 0', () => {
		expect(ReturnStart.parse(write(0)).lines[0]?.quantity).toBe(0);
		expect(ReturnStart.parse(write(2)).lines[0]?.quantity).toBe(2);
	});

	it('refuses a quantity below 0 or not whole', () => {
		expect(ReturnStart.safeParse(write(-1)).success).toBe(false);
		expect(ReturnStart.safeParse(write(1.5)).success).toBe(false);
	});
});

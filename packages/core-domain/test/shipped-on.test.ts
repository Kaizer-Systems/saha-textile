import { describe, expect, it } from 'vitest';

import { invoicesAfterShippedOn, shippedOnProblem } from '../src/orders/shipped-on';

describe('the day a parcel left', () => {
	it('is not after today, nor before the order', () => {
		const typed = { shippedOn: '2026-12-20', orderDay: '2026-12-18', today: '2026-12-21' };
		expect(shippedOnProblem(typed)).toBeNull();
		expect(shippedOnProblem({ ...typed, shippedOn: '2026-12-22' })).toBe('after_today');
		expect(shippedOnProblem({ ...typed, shippedOn: '2026-12-17' })).toBe('before_order');
		expect(shippedOnProblem({ ...typed, shippedOn: '2026-12-17', orderDay: null })).toBeNull();
	});

	it('lists the parcel’s invoices dated after it', () => {
		const invoices = [{ date: '2026-12-20' }, { date: '2026-12-21' }];
		expect(invoicesAfterShippedOn('2026-12-20', invoices)).toEqual([{ date: '2026-12-21' }]);
	});
});

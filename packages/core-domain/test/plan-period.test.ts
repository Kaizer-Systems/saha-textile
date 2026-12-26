import { describe, expect, it } from 'vitest';

import { planPeriodAfter } from '../src/notifications/plan-period';

/** When a message plan's count starts again: midnight in India, 18:30 UTC the evening before. */
describe('the start of a message plan’s next period', () => {
	it.each([
		['day', '2026-12-23T10:00:00Z', '2026-12-23T18:30:00.000Z'],
		// 23:30 UTC on the 23rd is already the 24th in India.
		['day', '2026-12-23T23:30:00Z', '2026-12-24T18:30:00.000Z'],
		// Wednesday, Monday and Sunday: the next Monday is the 28th, the 4th and the 28th.
		['week', '2026-12-23T10:00:00Z', '2026-12-27T18:30:00.000Z'],
		['week', '2026-12-28T10:00:00Z', '2027-01-03T18:30:00.000Z'],
		['week', '2026-12-27T10:00:00Z', '2026-12-27T18:30:00.000Z'],
		['month', '2026-12-23T10:00:00Z', '2026-12-31T18:30:00.000Z'],
		['month', '2026-11-30T10:00:00Z', '2026-11-30T18:30:00.000Z'],
	] as const)('of a %s plan after %s is %s', (period, after, next) =>
		expect(planPeriodAfter(period, new Date(after)).toISOString()).toBe(next),
	);

	it('counted from the last start is always a later one', () => {
		for (const period of ['day', 'week', 'month'] as const) {
			const first = planPeriodAfter(period, new Date('2026-12-23T10:00:00Z'));
			expect(planPeriodAfter(period, first).getTime()).toBeGreaterThan(first.getTime());
		}
	});
});

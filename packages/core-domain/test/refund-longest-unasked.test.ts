import { describe, expect, it } from 'vitest';

import { byLongestUnasked, refundReaskDue } from '../src/orders/refund-steps';

/** Refunds their gateway owes an answer: which are due to be asked about again, and which comes first. */
const NOW = new Date('2026-12-26T06:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const waiting = (over: object = {}) =>
	({
		how: 'gateway',
		status: 'waiting_for_gateway',
		askedAt: ago(60),
		createdAt: ago(500),
		updatedAt: ago(5),
		...over,
	}) as Parameters<typeof refundReaskDue>[0];

describe('a refund still waiting for its gateway', () => {
	it('is due when the minutes have passed since it was last asked, saved for one never sent, or made', () => {
		expect(refundReaskDue(waiting(), NOW, 60)).toBe(true);
		expect(refundReaskDue(waiting(), NOW, 61)).toBe(false);
		expect(refundReaskDue(waiting({ status: 'to_send' }), NOW, 6)).toBe(false);
		expect(refundReaskDue(waiting({ status: 'to_send' }), NOW, 5)).toBe(true);
		expect(refundReaskDue(waiting({ askedAt: null }), NOW, 500)).toBe(true);
		expect(refundReaskDue(waiting({ how: 'cash' }), NOW, 5)).toBe(false);
	});

	it('comes before one that was asked about later', () => {
		const asked = waiting({ askedAt: ago(90) });
		const never = waiting({ askedAt: null });
		const unsent = waiting({ status: 'to_send', updatedAt: ago(100) });
		expect([asked, unsent, never].sort(byLongestUnasked)).toEqual([never, unsent, asked]);
	});
});

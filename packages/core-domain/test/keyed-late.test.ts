import { describe, expect, it } from 'vitest';

import { isKeyedLate, keyedLateCounts, LEFT_BEFORE_INVOICE } from '../src/date-rules/keyed-late';

const LEVELS = { delivery: 2, money: 7, stock: 7, supplierBills: 30, journals: 7 };

describe('an entry on the accountant’s list', () => {
	it('was keyed more days late than its kind’s level, not as many', () => {
		const late = (kind: keyof typeof LEVELS, keyedLate: number) =>
			isKeyedLate({ action: 'accounts.voucher.post', keyedLate, kind }, LEVELS);
		expect([late('delivery', 2), late('delivery', 3)]).toEqual([false, true]);
		expect([late('money', 7), late('money', 8)]).toEqual([false, true]);
		expect([late('supplierBills', 30), late('supplierBills', 31)]).toEqual([false, true]);
	});

	it('is a parcel that left before its invoice, whatever the level', () => {
		const parcel = { action: LEFT_BEFORE_INVOICE, keyedLate: 1, kind: 'delivery' as const };
		expect(isKeyedLate(parcel, LEVELS)).toBe(true);
		expect(isKeyedLate({ ...parcel, action: 'order.shipped_on' }, LEVELS)).toBe(false);
	});
});

describe('the chips’ numbers', () => {
	it('count by kind what is still to look at, and every line under All', () => {
		expect(
			keyedLateCounts([
				{ kind: 'delivery', status: 'to_look_at', count: 2 },
				{ kind: 'delivery', status: 'seen', count: 1 },
				{ kind: 'money', status: 'to_look_at', count: 1 },
				{ kind: 'journals', status: 'undone', count: 1 },
			]),
		).toEqual({
			to_look_at: 3,
			delivery: 2,
			money: 1,
			stock: 0,
			supplierBills: 0,
			journals: 0,
			seen: 1,
			all: 5,
		});
		expect(Object.values(keyedLateCounts([])).every((count) => count === 0)).toBe(true);
	});
});

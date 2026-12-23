import { describe, expect, it } from 'vitest';

import { clockTime, inWindow, minutesIn, minutesOf } from './clock.js';

describe('clock', () => {
	it('reads the time of day in the layout’s zone', () => {
		// 20:15 UTC is 01:45 the next day in India.
		expect(minutesIn(new Date('2026-12-16T20:15:00Z'), 'Asia/Kolkata')).toBe(105);
		expect(minutesIn(new Date('2026-12-16T00:00:00Z'), 'UTC')).toBe(0);
		expect(clockTime(new Date('2026-12-16T08:35:00Z'), 'Asia/Kolkata')).toBe('14:05');
		expect(minutesOf('06:30')).toBe(390);
	});

	it('tells whether a time falls in a window, also one past midnight', () => {
		expect(inWindow(105, '01:30', '06:30')).toBe(true);
		expect(inWindow(390, '01:30', '06:30')).toBe(false);
		expect(inWindow(89, '01:30', '06:30')).toBe(false);
		expect(inWindow(23 * 60, '22:00', '02:00')).toBe(true);
		expect(inWindow(60, '22:00', '02:00')).toBe(true);
		expect(inWindow(12 * 60, '22:00', '02:00')).toBe(false);
	});
});

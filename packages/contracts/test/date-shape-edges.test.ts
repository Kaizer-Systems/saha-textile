import { describe, expect, it } from 'vitest';

import { IsoDateTime } from '../src/common';
import { IsoDate } from '../src/purchasing';

describe('IsoDate edge values', () => {
	it('takes a calendar date in YYYY-MM-DD', () => {
		expect(IsoDate.parse('2026-12-19')).toBe('2026-12-19');
		expect(IsoDate.parse('2028-02-29')).toBe('2028-02-29');
	});

	it.each([
		'19/12/2026',
		'2026-12-19T00:00:00Z',
		'2026-1-19',
		'26-12-19',
		' 2026-12-19',
		'2026-12-19 ',
		'',
		'20261219',
	])('refuses %j with the date-shape reason', (value) => {
		const result = IsoDate.safeParse(value);
		expect(result.success).toBe(false);
		expect(result.error?.issues[0]?.message).toBe('date_shape');
	});

	it('refuses a date given as a number or a Date', () => {
		expect(IsoDate.safeParse(20_261_219).success).toBe(false);
		expect(IsoDate.safeParse(new Date('2026-12-19')).success).toBe(false);
	});
});

describe('IsoDateTime edge values', () => {
	it('takes an ISO date-time and refuses an empty one', () => {
		expect(IsoDateTime.parse('2026-12-19T01:30:00.000Z')).toBe('2026-12-19T01:30:00.000Z');
		expect(IsoDateTime.safeParse('').success).toBe(false);
		expect(IsoDateTime.safeParse(null).success).toBe(false);
	});
});

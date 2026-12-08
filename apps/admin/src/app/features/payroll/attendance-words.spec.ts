import { describe, expect, it } from 'vitest';

import { leaveChoice, monthChoices, rangeWords, weekdayDate, weekdayShort } from './attendance-words';

/** Payfix (G4): the attendance screens' dates and choices in the admin's words. */
describe('attendance dates and choices in words', () => {
	it('names a day with its weekday, on one line, and nothing for no day', () => {
		expect(weekdayDate('2026-11-19')).toBe('Thu, 19 Nov 2026');
		expect(weekdayDate('')).toBe('');
		expect(weekdayShort('2026-12-01')).toBe('Tue 1 Dec');
	});

	it('names a range as briefly as its days allow', () => {
		expect(rangeWords('2026-11-19', '2026-11-19')).toBe('19 Nov 2026');
		expect(rangeWords('2026-11-19', '')).toBe('19 Nov 2026');
		expect(rangeWords('2026-12-18', '2026-12-19')).toBe('18–19 Dec 2026');
		expect(rangeWords('2026-11-30', '2026-12-02')).toBe('30 Nov – 2 Dec 2026');
		expect(rangeWords('2026-12-28', '2027-01-03')).toBe('28 Dec 2026 – 3 Jan 2027');
		expect(rangeWords('', '2026-12-02')).toBe('');
	});

	it('offers the months around one, the newest first, across a year’s turn', () => {
		expect(monthChoices('2026-12', 2, 1)).toEqual(['2027-01', '2026-12', '2026-11', '2026-10']);
	});

	it('names a leave type with the person’s days left and what waits, or alone before it is read', () => {
		const t = (key: string, params: Record<string, unknown>) =>
			`${key}${params['n'] === undefined ? '' : `:${String(params['n'])}`}`;
		const type = { key: 'CL', name: 'Casual leave' };
		expect(leaveChoice(type, null, t)).toBe('Casual leave (CL)');
		expect(leaveChoice(type, { left: 5, waiting: 0 }, t)).toBe('Casual leave (CL) · att_left_n:5');
		expect(leaveChoice(type, { left: 5, waiting: 1.5 }, t)).toBe(
			'Casual leave (CL) · att_left_n:5 · att_waiting_n:1.5',
		);
		expect(leaveChoice(type, { left: null, waiting: 0 }, t)).toBe('Casual leave (CL) · att_no_balance');
	});
});

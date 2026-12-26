import { describe, expect, it, vi } from 'vitest';

import {
	DEFAULT_SHIFT,
	halfOnLeave,
	hasLeft,
	monthFromDays,
	personShift,
	workedShare,
} from '../src/payroll/attendance-days';
import { leaveLeft, WEST_BENGAL_LEAVE, type LeaveRule } from '../src/payroll/leave';
import { openingPayMissing } from '../src/payroll/opening-pay';

/** Earned leave from the attendance where it is kept, by the calendar before it began (six days of every seven). */

const base = WEST_BENGAL_LEAVE[0]?.rules[0] as LeaveRule;
const rule: LeaveRule = {
	...base,
	year: { startMonth: 4, months: 12 },
	credit: { kind: 'per_days_worked', every: 10, give: 1 },
	waitDays: 0,
	rounding: 'none',
} as LeaveRule;
const left = (over: Partial<Parameters<typeof leaveLeft>[1]>, by: LeaveRule = rule) =>
	leaveLeft(by, { joinedOn: '2026-04-01', today: '2026-07-31', opening: null, taken: () => 0, ...over });

describe('leave credited by days worked', () => {
	it('counts the days in the attendance alone when it was kept from the start', () => {
		const between = vi.fn(() => 50);
		expect(left({ worked: { since: '2026-04-01', between } })).toBe(5);
		expect(between).toHaveBeenCalledWith('2026-04-01', '2026-07-31');
	});

	it('adds the days before the attendance began by the calendar', () => {
		const between = vi.fn(() => 40);
		// 1 April to 26 May is 56 days: 48 worked by the calendar, then 40 in the attendance.
		expect(left({ worked: { since: '2026-05-27', between } })).toBeCloseTo(8.8, 5);
		expect(between).toHaveBeenCalledWith('2026-05-27', '2026-07-31');
	});

	it('counts from the day after an opening balance, and from joining in the middle of the year', () => {
		const between = vi.fn(() => 30);
		const opening = { asOf: '2026-06-15', carried: null, credited: 4, creditedWorkedOut: 4, taken: 0 };
		left({ opening, worked: { since: '2026-04-01', between } });
		expect(between).toHaveBeenLastCalledWith('2026-06-16', '2026-07-31');
		left({ joinedOn: '2026-06-01', worked: { since: '2026-04-01', between } });
		expect(between).toHaveBeenLastCalledWith('2026-06-01', '2026-07-31');
	});

	it('goes by the calendar alone when the attendance begins after the day, or the rule reads no days worked', () => {
		const between = vi.fn(() => 1);
		const byCalendar = left({});
		expect(left({ worked: { since: '2026-08-10', between } })).toBe(byCalendar);
		const yearly: LeaveRule = { ...rule, credit: { kind: 'monthly', days: 1 } };
		expect(left({ worked: { since: '2026-04-01', between } }, yearly)).toBe(left({}, yearly));
		expect(between).not.toHaveBeenCalled();
	});

	it('reads the attendance for a rule that only waits for days worked', () => {
		const waits = { ...rule, credit: { kind: 'monthly', days: 1 }, waitDays: 60 } as LeaveRule;
		expect(left({ worked: { since: '2026-04-01', between: () => 59 } }, waits)).toBe(0);
		expect(left({ worked: { since: '2026-04-01', between: () => 60 } }, waits)).toBeGreaterThan(0);
	});
});

describe('a day’s halves and a person’s shift', () => {
	const night = { ...DEFAULT_SHIFT, start: '22:00', end: '06:00' };
	const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();

	it('reads which half of a night shift the leave was from the mark in', () => {
		const half = { status: 'half', leaveKey: 'CL' } as const;
		expect(halfOnLeave({ ...half, inAt: at('2026-11-25', '22:05') }, night)).toBe('second');
	});

	it('counts what was worked of a day, and leave only on a day that has some', () => {
		expect(['present', 'half', 'absent'].map((status) => workedShare({ status } as never))).toEqual([1, 0.5, 0]);
		expect(workedShare({ status: 'half', halfAbsent: true })).toBe(0);
		// An absent day that still names a leave type is absent, not leave.
		expect(monthFromDays([{ day: '2026-11-02', status: 'absent', leaveKey: 'CL' }], () => 'full')).toEqual({
			paidDays: 0,
			leaveByType: {},
			withoutPay: 1,
			incomplete: 0,
		});
	});

	it('works by the person’s own times, else the shift of their location', () => {
		const own = { ...DEFAULT_SHIFT, start: '11:00' };
		const location = { shifts: [{ key: 'day', start: '09:00', end: '17:00', fullDayHours: 7, graceMinutes: 10 }] };
		expect(personShift({ locationId: 'loc_1', shift: own }, location, undefined)).toBe(own);
		expect(personShift({ locationId: 'loc_1', shift: null }, location, undefined).start).toBe('09:00');
	});

	it('takes someone as gone only after their last day', () => {
		expect(hasLeft({ leftOn: '2026-11-30' }, '2026-11-30')).toBe(false);
		expect(hasLeft({ leftOn: '2026-11-30' }, '2026-12-01')).toBe(true);
		expect(hasLeft({}, '2026-12-01')).toBe(false);
	});
});

describe('pay from before the books start', () => {
	const person = { joinedOn: '2025-01-10', leftOn: null };
	const opening = (year: string) => ({ openingPay: [{ year }] as never });

	it('is missing for someone employed in a month of that year before it, until it is brought in', () => {
		expect(openingPayMissing('2026-10-01', { ...person, openingPay: undefined })).toBe(true);
		expect(openingPayMissing('2026-10-01', { ...person, ...opening('2025-26') })).toBe(true);
		expect(openingPayMissing('2026-10-01', { ...person, ...opening('2026-27') })).toBe(false);
	});

	it('is never asked for someone who joined later, or books that start with the year or not at all', () => {
		expect(openingPayMissing('2026-10-01', { ...person, joinedOn: '2026-10-05', openingPay: undefined })).toBe(
			false,
		);
		expect(openingPayMissing('2026-04-01', { ...person, openingPay: undefined })).toBe(false);
		expect(openingPayMissing(null, { ...person, openingPay: undefined })).toBe(false);
	});
});

import { describe, expect, it } from 'vitest';

import { calendarDayOf, closedDay, tallyDay, type CalendarRecord } from '../src/payroll/attendance-calendars';
import type { Shift, StoreCalendar } from '../src/payroll/attendance-days';

/** Section 14 (K A): what one person's day is on the calendars, and a day counted across people. */
const SHIFT: Shift = { start: '10:30', end: '19:30', fullDayHours: 8, graceMinutes: 10, weeklyOff: [0] };
const CAL: StoreCalendar = {
	offDays: ['2026-11-29'],
	holidays: [{ day: '2026-11-24', name: 'Guru Nanak’s birthday' }],
	closures: [{ day: '2026-11-26', reason: 'Stock-taking', paid: true }],
	extraDays: [{ day: '2026-11-22', reason: 'Wedding season sale' }],
};
const ROLL = { joinedOn: '2026-11-16', leftOn: null };
const at = (day: string, ist: string) => new Date(Date.parse(`${day}T${ist}:00+05:30`)).toISOString();
const rec = (day: string, over: Partial<CalendarRecord> = {}): CalendarRecord => ({
	day,
	status: 'present',
	inAt: at(day, '10:25'),
	outAt: at(day, '19:38'),
	lateMinutes: 0,
	markedBy: 'adm_rina',
	...over,
});
const of = (day: string, record: CalendarRecord | null, over: Partial<Parameters<typeof calendarDayOf>[0]> = {}) =>
	calendarDayOf({ day, today: '2026-12-02', roll: ROLL, record, calendar: CAL, shift: SHIFT, ...over });

describe('a person’s day on the calendars (K A)', () => {
	it('is not employed before joining or after leaving, whatever waits on it', () => {
		expect(of('2026-11-10', rec('2026-11-10', { pending: { status: 'leave', leaveKey: 'CL' } }))).toMatchObject({
			kind: 'not_employed',
			asked: null,
			upcoming: false,
		});
		expect(of('2026-12-20', null, { roll: { joinedOn: '2019-03-11', leftOn: '2026-12-15' } })).toMatchObject({
			kind: 'not_employed',
			upcoming: true,
		});
	});

	it('reads a set day: on time, late by its minutes, left early past the grace, a half day', () => {
		expect(of('2026-11-17', rec('2026-11-17')).kind).toBe('present');
		expect(of('2026-11-18', rec('2026-11-18', { lateMinutes: 12 }))).toMatchObject({
			kind: 'late',
			lateMinutes: 12,
		});
		expect(of('2026-11-19', rec('2026-11-19', { outAt: at('2026-11-19', '17:50') }))).toMatchObject({
			kind: 'early',
			earlyMinutes: 100,
		});
		// Within the grace it is on time.
		expect(of('2026-11-20', rec('2026-11-20', { outAt: at('2026-11-20', '19:25') })).kind).toBe('present');
		expect(of('2026-11-21', rec('2026-11-21', { status: 'half' }))).toMatchObject({ kind: 'half', half: true });
		expect(of('2026-11-23', rec('2026-11-23', { outAt: null, lateMinutes: undefined }))).toMatchObject({
			kind: 'present',
			earlyMinutes: 0,
			lateMinutes: 0,
		});
	});

	it('reads leave by type, half a day of leave, and a leave day without a type', () => {
		const leave = (over: Partial<CalendarRecord>) =>
			rec('2026-11-20', { inAt: null, outAt: null, markedBy: null, changedBy: 'adm_owner', ...over });
		expect(of('2026-11-20', leave({ status: 'leave', leaveKey: 'EL' }))).toMatchObject({
			kind: 'leave',
			leaveKey: 'EL',
		});
		expect(of('2026-11-20', leave({ status: 'half', leaveKey: 'CL' }))).toMatchObject({
			kind: 'leave',
			leaveKey: 'CL',
			half: true,
		});
		expect(of('2026-11-20', leave({ status: 'leave' })).leaveKey).toBeNull();
		expect(of('2026-11-20', leave({ status: 'absent' })).kind).toBe('absent');
		expect(of('2026-11-20', leave({ status: 'weekly_off' })).kind).toBe('off');
		expect(of('2026-11-20', leave({ status: 'holiday' })).kind).toBe('holiday');
	});

	it('keeps a day marked in today as at work, and a past one without a mark out as incomplete', () => {
		const inOnly = (day: string, late = 0) => rec(day, { status: 'incomplete', outAt: null, lateMinutes: late });
		expect(of('2026-12-02', inOnly('2026-12-02')).kind).toBe('present');
		expect(of('2026-12-02', inOnly('2026-12-02', 12)).kind).toBe('late');
		expect(of('2026-11-19', inOnly('2026-11-19')).kind).toBe('incomplete');
	});

	it('settles a day with no record by the calendar: closed, holiday, weekly off, the extra day not worked', () => {
		expect(of('2026-11-26', null).kind).toBe('closed');
		expect(of('2026-11-24', null).kind).toBe('holiday');
		expect(of('2026-11-29', null).kind).toBe('off');
		expect(of('2026-11-22', null)).toMatchObject({ kind: 'off', extra: true });
		expect(of('2026-11-22', rec('2026-11-22'))).toMatchObject({ kind: 'present', extra: true });
	});

	it('leaves a past day with no answer unmarked, with what waits on it', () => {
		expect(of('2026-12-01', null)).toMatchObject({ kind: 'unmarked', asked: null, upcoming: false });
		const kept = { ...rec('2026-12-01'), inAt: null, markedBy: null, changedBy: null };
		expect(of('2026-12-01', { ...kept, pending: { status: 'present' } }).asked).toEqual({
			leave: false,
			leaveKey: null,
			half: false,
		});
		expect(
			of('2026-12-09', { ...kept, day: '2026-12-09', pending: { status: 'half', leaveKey: 'CL' } }),
		).toMatchObject({
			kind: 'upcoming',
			upcoming: true,
			asked: { leave: true, leaveKey: 'CL', half: true },
		});
		expect(of('2026-12-01', { ...kept, pending: { status: 'half', leaveKey: null } }).asked?.leave).toBe(false);
	});

	it('counts today as begun once the shift and its grace have started, or when no time is given', () => {
		expect(of('2026-12-02', null, { minutesNow: 10 * 60 + 39 }).kind).toBe('upcoming');
		expect(of('2026-12-02', null, { minutesNow: 10 * 60 + 40 }).kind).toBe('unmarked');
		expect(of('2026-12-02', null).kind).toBe('unmarked');
		expect(of('2026-12-03', null, { minutesNow: 23 * 60 }).kind).toBe('upcoming');
	});

	it('reads a calendar without closures or extra days', () => {
		expect(of('2026-11-25', null, { calendar: { offDays: [], holidays: [] } })).toMatchObject({
			kind: 'unmarked',
			extra: false,
		});
	});
});

describe('a day counted across people (K A)', () => {
	it('counts the people expected, who came in, leave by type, absences and days with no answer', () => {
		const day = (day: string, record: CalendarRecord | null, over = {}) => of(day, record, over);
		const kept = { ...rec('2026-12-01'), inAt: null, markedBy: null, changedBy: null };
		const tally = tallyDay([
			day('2026-11-17', rec('2026-11-17')),
			day('2026-11-18', rec('2026-11-18', { lateMinutes: 12 })),
			day('2026-11-21', rec('2026-11-21', { status: 'half' })),
			day('2026-11-20', rec('2026-11-20', { status: 'leave', leaveKey: 'SL', inAt: null })),
			day('2026-11-20', rec('2026-11-20', { status: 'leave', leaveKey: 'SL', inAt: null })),
			day('2026-11-20', rec('2026-11-20', { status: 'leave', leaveKey: null, inAt: null })),
			day('2026-11-20', rec('2026-11-20', { status: 'absent', inAt: null })),
			day('2026-12-01', null),
			day('2026-12-01', { ...kept, pending: { status: 'present' } }),
			day('2026-12-05', null),
			day('2026-11-24', null),
			day('2026-11-26', null),
			day('2026-11-29', null),
			day('2026-11-01', null),
		]);
		expect(tally).toEqual({
			expected: 10,
			in: 3,
			late: 1,
			half: 1,
			absent: 1,
			unmarked: 2,
			asked: 1,
			leave: { SL: 2 },
		});
	});

	it('is closed for somebody when it is off, a holiday, shut or outside their employment, never when it is worked by some', () => {
		const closed = (day: string, record: CalendarRecord | null = null) => closedDay(of(day, record));
		expect(['2026-11-24', '2026-11-26', '2026-11-29', '2026-11-01'].map((day) => closed(day))).toEqual([
			true,
			true,
			true,
			true,
		]);
		// An ordinary day to come, a day of leave, and the extra working day, whoever has it off.
		const leave = rec('2026-11-20', { inAt: null, status: 'leave', leaveKey: 'EL' });
		expect([closed('2026-12-05'), closed('2026-11-20', leave), closed('2026-11-22')]).toEqual([
			false,
			false,
			false,
		]);
		expect(of('2026-11-22', null)).toMatchObject({ kind: 'off', extra: true });
		// Not employed on it, the extra day asks nothing of them.
		expect(closedDay(of('2026-11-22', null, { roll: { joinedOn: '2026-11-23', leftOn: null } }))).toBe(true);
	});
});

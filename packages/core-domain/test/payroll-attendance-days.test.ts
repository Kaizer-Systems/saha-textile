import { describe, expect, it } from 'vitest';

import {
	crossesMidnight,
	DEFAULT_SHIFT,
	dayLetter,
	daysOfMonth,
	halfOnLeave,
	halfShift,
	istTime,
	lateMinutes,
	markedDay,
	markedStatus,
	monthFromDays,
	settledMonth,
	shiftOf,
	shiftToWork,
	storeCalendar,
	timesTyped,
	workedShare,
	type DayRecord,
} from '../src/payroll/attendance-days';

/** Brief 26 AT1, AT2: a marked day's status, late minutes, and the month counted from its days. */
const at = (ist: string) => new Date(Date.parse(`2026-11-25T${ist}:00+05:30`)).toISOString();

describe('a marked day (AT1)', () => {
	it('is present for a full day’s hours, half for half of them, absent for less, incomplete without a mark out', () => {
		expect(markedStatus(at('10:02'), at('19:00'), DEFAULT_SHIFT)).toBe('present');
		expect(markedStatus(at('10:00'), at('14:30'), DEFAULT_SHIFT)).toBe('half');
		expect(markedStatus(at('10:00'), at('12:00'), DEFAULT_SHIFT)).toBe('absent');
		expect(markedStatus(at('10:00'), null, DEFAULT_SHIFT)).toBe('incomplete');
		expect(markedStatus(null, null, DEFAULT_SHIFT)).toBe('absent');
	});

	it('counts minutes late against the shift’s start and grace, in India’s time', () => {
		expect(istTime(at('10:02'))).toBe('10:02');
		expect(lateMinutes(at('10:02'), DEFAULT_SHIFT)).toBe(2);
		expect(lateMinutes(at('10:02'), { ...DEFAULT_SHIFT, graceMinutes: 5 })).toBe(0);
		expect(lateMinutes(at('09:55'), DEFAULT_SHIFT)).toBe(0);
	});
});

describe('the times typed for a day (date rules)', () => {
	const DAY = '2026-11-25';
	const LATER = '2026-11-28T06:00:00.000Z';
	const next = (ist: string) => new Date(Date.parse(at(ist)) + 86_400_000).toISOString();

	it('stay as typed; an out before the in is the next morning’s', () => {
		const typed = (inAt: string | null, outAt: string | null) => timesTyped(DAY, { inAt, outAt }, LATER);
		expect(typed(at('10:00'), at('19:00'))).toEqual({ inAt: at('10:00'), outAt: at('19:00') });
		expect(typed(at('22:00'), at('06:00'))).toEqual({ inAt: at('22:00'), outAt: next('06:00') });
		expect(typed(at('22:00'), next('06:00'))).toEqual({ inAt: at('22:00'), outAt: next('06:00') });
		expect(typed(at('10:00'), at('10:00'))).toEqual({ inAt: at('10:00'), outAt: at('10:00') });
		expect(typed(at('10:00'), null)).toEqual({ inAt: at('10:00'), outAt: null });
		expect(typed(null, at('19:00'))).toEqual({ inAt: null, outAt: at('19:00') });
		expect(typed(null, null)).toEqual({ inAt: null, outAt: null });
	});

	it('are refused on another day: the day in India, not in London', () => {
		// Half past midnight on the 25th in India is still the 24th in London.
		expect(timesTyped(DAY, { inAt: '2026-11-24T19:00:00.000Z', outAt: null }, LATER)).toMatchObject({
			inAt: '2026-11-24T19:00:00.000Z',
		});
		for (const other of ['2026-11-24T18:29:00.000Z', '2026-11-26T18:30:00.000Z'])
			expect(timesTyped(DAY, { inAt: other, outAt: null }, LATER)).toBe('attendance_times_other_day');
	});

	it('are refused while they are still to come, the next morning’s out too', () => {
		const now = at('15:00');
		expect(timesTyped(DAY, { inAt: at('10:00'), outAt: at('15:00') }, now)).toMatchObject({ outAt: at('15:00') });
		expect(timesTyped(DAY, { inAt: at('10:00'), outAt: at('15:01') }, now)).toBe('attendance_time_to_come');
		expect(timesTyped(DAY, { inAt: at('14:00'), outAt: at('06:00') }, now)).toBe('attendance_time_to_come');
	});
});

describe('half a day of leave (AT1)', () => {
	const night = { ...DEFAULT_SHIFT, start: '22:00', end: '06:00' };
	it('leaves the other half of the shift to work, over midnight too', () => {
		expect(halfShift(DEFAULT_SHIFT, 'first')).toMatchObject({ start: '14:30', end: '19:00', fullDayHours: 4 });
		expect(halfShift(DEFAULT_SHIFT, 'second')).toMatchObject({ start: '10:00', end: '14:30', fullDayHours: 4 });
		expect(halfShift(night, 'first')).toMatchObject({ start: '02:00', end: '06:00' });
		expect(halfShift(night, 'second')).toMatchObject({ start: '22:00', end: '02:00' });
	});

	it('is the half asked for, else the one the mark in leaves over; none without leave', () => {
		const half = { status: 'half', leaveKey: 'CL' } as const;
		expect(halfOnLeave({ ...half, halfOf: 'second', inAt: at('14:30') }, DEFAULT_SHIFT)).toBe('second');
		expect(halfOnLeave({ ...half, inAt: at('14:20') }, DEFAULT_SHIFT)).toBe('first');
		expect(halfOnLeave({ ...half, inAt: at('10:05') }, DEFAULT_SHIFT)).toBe('second');
		expect(halfOnLeave(half, DEFAULT_SHIFT)).toBeNull();
		expect(halfOnLeave({ status: 'half', inAt: at('14:20') }, DEFAULT_SHIFT)).toBeNull();
		expect(halfOnLeave({ status: 'leave', leaveKey: 'CL', inAt: at('14:20') }, DEFAULT_SHIFT)).toBeNull();
		expect(shiftToWork({ ...half, halfOf: 'first' }, DEFAULT_SHIFT).start).toBe('14:30');
		expect(shiftToWork({ status: 'present' }, DEFAULT_SHIFT)).toBe(DEFAULT_SHIFT);
	});

	it('keeps the leave on a marked day, whatever the hours', () => {
		const day = (from: string, to: string, half: boolean, key: string | null = 'CL') =>
			markedDay({ inAt: at(from), outAt: at(to) }, { key, half }, DEFAULT_SHIFT);
		// Half a day of leave: the other half worked, not worked, or the whole day worked after all.
		expect(day('14:30', '18:30', true)).toEqual({ status: 'half', halfAbsent: false });
		expect(day('14:30', '16:00', true)).toEqual({ status: 'half', halfAbsent: true });
		expect(day('10:00', '19:00', true)).toEqual({ status: 'present', halfAbsent: false });
		// A whole day of leave worked after all: half of it, too little to count, all of it.
		expect(day('10:00', '15:00', false)).toEqual({ status: 'half', halfAbsent: false });
		expect(day('10:00', '11:00', false)).toEqual({ status: 'leave', halfAbsent: false });
		expect(day('10:00', '19:00', false)).toEqual({ status: 'present', halfAbsent: false });
		// No leave: the hours alone, as ever.
		expect(day('10:00', '11:00', false, null)).toEqual({ status: 'absent', halfAbsent: false });
		expect(workedShare({ status: 'half', halfAbsent: true })).toBe(0);
		expect(workedShare({ status: 'half' })).toBe(0.5);
	});
});

describe('the month from its days (AT2)', () => {
	const paidAs = (key: string) => (({ CL: 'full', SL: 'half', LOP: 'unpaid' }) as const)[key as 'CL'] ?? 'full';
	it('pays present days, offs and holidays, half days by half, and leave as its type says', () => {
		const days: DayRecord[] = [
			{ day: '2026-11-01', status: 'weekly_off' },
			{ day: '2026-11-02', status: 'present' },
			{ day: '2026-11-03', status: 'half' },
			{ day: '2026-11-04', status: 'leave', leaveKey: 'CL' },
			{ day: '2026-11-05', status: 'leave', leaveKey: 'SL' },
			{ day: '2026-11-06', status: 'leave', leaveKey: 'LOP' },
			{ day: '2026-11-07', status: 'holiday' },
			{ day: '2026-11-08', status: 'absent' },
			{ day: '2026-11-09', status: 'incomplete' },
			{ day: '2026-11-10', status: 'leave', leaveKey: null },
		];
		expect(monthFromDays(days, paidAs)).toEqual({
			paidDays: 1 + 1 + 0.5 + 1 + 0.5 + 0 + 1,
			leaveByType: { CL: 1, SL: 1, LOP: 1 },
			withoutPay: 0.5 + 0.5 + 1 + 1 + 1,
			incomplete: 1,
		});
	});

	it('pays half a day of leave for the half worked and the half of leave, as its type says', () => {
		const month = (over: Partial<DayRecord>) =>
			monthFromDays([{ day: '2026-11-03', status: 'half', ...over }], paidAs);
		const table = [
			// [leave type, was the other half worked, paid days, days without pay]
			[null, true, 0.5, 0.5],
			['CL', true, 1, 0],
			['CL', false, 0.5, 0.5],
			['SL', true, 0.75, 0.25],
			['SL', false, 0.25, 0.75],
			['LOP', true, 0.5, 0.5],
			['LOP', false, 0, 1],
		] as const;
		for (const [leaveKey, worked, paidDays, withoutPay] of table)
			expect(month({ leaveKey, halfAbsent: !worked }), `${leaveKey} ${worked}`).toEqual({
				paidDays,
				withoutPay,
				leaveByType: leaveKey ? { [leaveKey]: 0.5 } : {},
				incomplete: 0,
			});
	});

	it('shows each day as its letter, a leave day as its type', () => {
		const letters = (['present', 'half', 'absent', 'weekly_off', 'holiday', 'incomplete'] as const).map((status) =>
			dayLetter({ day: '2026-11-01', status }),
		);
		expect(letters).toEqual(['P', '½', 'A', 'WO', 'H', '?']);
		expect(dayLetter({ day: '2026-11-01', status: 'leave', leaveKey: 'CL' })).toBe('CL');
		expect(dayLetter({ day: '2026-11-01', status: 'leave' })).toBe('L');
	});
});

describe('a store’s month: its shift, weekly offs and holidays, and each day settled (AT2)', () => {
	it('takes the store’s own shift, or the default one', () => {
		const own = { ...DEFAULT_SHIFT, locationId: 'loc_gariahat', start: '11:00', weeklyOff: [2] };
		expect(shiftOf([own], 'loc_gariahat').start).toBe('11:00');
		expect(shiftOf([own], 'loc_far')).toBe(DEFAULT_SHIFT);
		expect(shiftOf(undefined, 'loc_far')).toBe(DEFAULT_SHIFT);
	});

	it('lists a month’s days, February’s in a leap year too', () => {
		expect(daysOfMonth('2026-11')).toHaveLength(30);
		expect(daysOfMonth('2028-02').at(-1)).toBe('2028-02-29');
	});

	it('finds the weekly offs by the shift (Sunday when not set) and the holidays for the store or the whole State', () => {
		const holidays = [
			{ day: '2026-11-08', name: 'Kali Puja', locationId: null },
			{ day: '2026-11-09', name: 'Store anniversary', locationId: 'loc_far' },
			{ day: '2026-12-25', name: 'Christmas', locationId: null },
		];
		const sundays = storeCalendar('2026-11', 'loc_gariahat', { ...DEFAULT_SHIFT, weeklyOff: undefined }, holidays);
		expect(sundays.offDays).toEqual(['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29']);
		expect(sundays.holidays).toEqual([{ day: '2026-11-08', name: 'Kali Puja' }]);
		const tuesdays = storeCalendar('2026-11', 'loc_far', { ...DEFAULT_SHIFT, weeklyOff: [2] }, holidays);
		expect(tuesdays.offDays[0]).toBe('2026-11-03');
		expect(tuesdays.holidays.map((h) => h.day)).toEqual(['2026-11-08', '2026-11-09']);
	});

	it('settles each day on the roll: the record, else a holiday, else a weekly off, else not marked', () => {
		const calendar = {
			offDays: ['2026-11-01', '2026-11-08'],
			holidays: [{ day: '2026-11-08', name: 'Kali Puja' }],
		};
		const records: DayRecord[] = [
			{ day: '2026-11-01', status: 'present' },
			{ day: '2026-11-02', status: 'leave', leaveKey: 'CL' },
		];
		const joined = settledMonth('2026-11', { joinedOn: '2026-10-01', leftOn: '2026-11-09' }, records, calendar);
		expect(joined.days.map((d) => d.status)).toEqual([
			'present',
			'leave',
			'absent',
			'absent',
			'absent',
			'absent',
			'absent',
			'holiday',
			'absent',
		]);
		expect(joined.unmarked).toBe(6);
		const late = settledMonth('2026-11', { joinedOn: '2026-11-29', leftOn: null }, [], calendar);
		expect(late).toEqual({
			days: [
				{ day: '2026-11-29', status: 'absent' },
				{ day: '2026-11-30', status: 'absent' },
			],
			unmarked: 2,
			unmarkedDays: ['2026-11-29', '2026-11-30'],
		});
		expect(settledMonth('2026-11', { joinedOn: '2026-11-01', leftOn: '2026-11-01' }, [], calendar).days).toEqual([
			{ day: '2026-11-01', status: 'weekly_off' },
		]);
	});

	it('counts a month still running only so far: upcoming days left out, today open until marked (payfix bug 2)', () => {
		const calendar = { offDays: ['2026-11-08'], holidays: [] };
		const roll = { joinedOn: '2026-10-01', leftOn: null };
		// On the 4th: the 2nd is marked, the 3rd nobody marked, the 4th not yet; the rest of the month is to come.
		const marked: DayRecord[] = [{ day: '2026-11-02', status: 'present' }];
		const open = settledMonth('2026-11', roll, marked, calendar, '2026-11-04');
		expect(open.days.map((d) => d.day)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
		expect(open.unmarkedDays).toEqual(['2026-11-01', '2026-11-03']);
		// Today counts once someone marks it; a leave set on a day to come waits for its day.
		const today = settledMonth(
			'2026-11',
			roll,
			[
				...marked,
				{ day: '2026-11-04', status: 'present' },
				{ day: '2026-11-20', status: 'leave', leaveKey: 'CL' },
			],
			calendar,
			'2026-11-04',
		);
		expect(today.days.map((d) => d.day)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']);
		expect(today.unmarked).toBe(2);
	});
});

describe('a shift crossing midnight (PN-D3)', () => {
	const night = { start: '22:00', end: '06:00', fullDayHours: 8, graceMinutes: 0 };
	const atIst = (day: string, hhmm: string) => new Date(Date.parse(`${day}T${hhmm}:00+05:30`)).toISOString();

	it('counts lateness across midnight, and the hours worked into the morning', () => {
		expect(crossesMidnight(night)).toBe(true);
		expect(crossesMidnight(DEFAULT_SHIFT)).toBe(false);
		expect(lateMinutes(atIst('2026-11-25', '22:10'), night)).toBe(10);
		expect(lateMinutes(atIst('2026-11-26', '00:30'), night)).toBe(150);
		expect(lateMinutes(atIst('2026-11-25', '21:50'), night)).toBe(0);
		expect(markedStatus(atIst('2026-11-25', '22:00'), atIst('2026-11-26', '06:00'), night)).toBe('present');
	});
});

import { describe, expect, it } from 'vitest';

import {
	DEFAULT_SHIFT,
	extraDayEarned,
	extraDayPaise,
	type ExtraRule,
	locationShift,
	type MarkedDay,
	ruleIsFor,
	settledMonth,
	storeCalendar,
} from '../src/payroll/attendance-days';
import { monthPay, PAYROLL_RULES_2026 } from '../src/payroll/payroll-rules';

/** Location hours and shifts, extra working days and closures (brief 26 N4–N7). */

const kolkata = 'loc_kolkata';

describe('a store’s month with its closures and extra working days (N6, N7)', () => {
	const marked: MarkedDay[] = [
		{ locationId: kolkata, day: '2026-11-11', kind: 'closed', reason: 'Waterlogging', paid: true },
		{ locationId: kolkata, day: '2026-11-18', kind: 'closed', reason: 'Power cut', paid: false },
		{ locationId: kolkata, day: '2026-11-15', kind: 'extra', reason: 'Diwali week', paid: true },
		// Another store's day, and this store's day in another month: neither counts.
		{ locationId: 'loc_siliguri', day: '2026-11-12', kind: 'closed', reason: 'Strike', paid: true },
		{ locationId: kolkata, day: '2026-12-01', kind: 'extra', reason: 'Year end', paid: true },
	];

	it('lists only this store’s marked days in the month, closures with whether they are paid', () => {
		const calendar = storeCalendar('2026-11', kolkata, DEFAULT_SHIFT, [], marked);
		expect(calendar.closures).toEqual([
			{ day: '2026-11-11', reason: 'Waterlogging', paid: true },
			{ day: '2026-11-18', reason: 'Power cut', paid: false },
		]);
		expect(calendar.extraDays).toEqual([{ day: '2026-11-15', reason: 'Diwali week' }]);
	});

	it('marks nothing when no day is marked', () => {
		expect(storeCalendar('2026-11', kolkata, DEFAULT_SHIFT, [])).toMatchObject({ closures: [], extraDays: [] });
	});

	it('pays a closure as a holiday or not at all, and gives an extra day not worked as a day off, none of them unmarked', () => {
		const calendar = storeCalendar('2026-11', kolkata, DEFAULT_SHIFT, [], marked);
		const roll = { joinedOn: '2026-11-10', leftOn: '2026-11-19' };
		const records = [{ day: '2026-11-12', status: 'present' as const }];
		const { days, unmarked, unmarkedDays } = settledMonth('2026-11', roll, records, calendar);
		const status = (day: string) => days.find((d) => d.day === day)?.status;
		expect([status('2026-11-11'), status('2026-11-18'), status('2026-11-15')]).toEqual([
			'holiday',
			'absent',
			'weekly_off',
		]);
		expect(unmarkedDays).not.toContain('2026-11-18');
		expect(unmarkedDays).not.toContain('2026-11-15');
		expect(unmarked).toBe(unmarkedDays.length);
		// A person who worked the extra day keeps their own record.
		const worked = settledMonth('2026-11', roll, [{ day: '2026-11-15', status: 'present' }], calendar);
		expect(worked.days.find((d) => d.day === '2026-11-15')?.status).toBe('present');
	});

	it('reads a calendar from before closures and extra days as before', () => {
		const older = { offDays: ['2026-11-01'], holidays: [] };
		const { unmarkedDays } = settledMonth('2026-11', { joinedOn: '2026-11-01', leftOn: '2026-11-03' }, [], older);
		expect(unmarkedDays).toEqual(['2026-11-02', '2026-11-03']);
	});
});

describe('the shift a person works at a location (N4)', () => {
	const fallback = { ...DEFAULT_SHIFT, weeklyOff: [2] };
	const morning = { key: 'AM', start: '08:00', end: '16:00', fullDayHours: 8, graceMinutes: 10 };
	const evening = { key: 'PM', start: '14:00', end: '22:00', fullDayHours: 8, graceMinutes: 5 };

	it('follows the store’s shift with no location or none named there', () => {
		expect(locationShift(undefined, null, fallback)).toBe(fallback);
		expect(locationShift({}, 'AM', fallback)).toBe(fallback);
		expect(locationShift({ shifts: [] }, 'AM', fallback)).toBe(fallback);
	});

	it('works the shift picked, else the location’s first, keeping the store’s weekly offs', () => {
		expect(locationShift({ shifts: [morning, evening] }, 'PM', fallback)).toEqual({
			start: '14:00',
			end: '22:00',
			fullDayHours: 8,
			graceMinutes: 5,
			weeklyOff: [2],
		});
		expect(locationShift({ shifts: [morning, evening] }, 'NIGHT', fallback).start).toBe('08:00');
		expect(locationShift({ shifts: [morning, evening] }, undefined, fallback).start).toBe('08:00');
		expect(
			locationShift({ shifts: [morning] }, null, { ...DEFAULT_SHIFT, weeklyOff: undefined }).weeklyOff,
		).toEqual([0]);
	});

	it('takes the location’s closed days as the weekly offs once its hours are set, the store’s while none are', () => {
		const hours = [
			{ day: 0, open: false },
			{ day: 1, open: true },
			{ day: 3, open: false },
		];
		expect(locationShift({ hours }, null, fallback)).toEqual({ ...fallback, weeklyOff: [0, 3] });
		expect(locationShift({ hours, shifts: [morning] }, 'AM', fallback).weeklyOff).toEqual([0, 3]);
		expect(locationShift({ hours: [{ day: 1, open: true }] }, null, fallback).weeklyOff).toEqual([]);
		expect(locationShift({ hours: [] }, null, fallback)).toBe(fallback);
	});
});

describe('what an extra working day earns (N6)', () => {
	const double: ExtraRule = { pay: { kind: 'multiple', times: 2 }, who: 'all', employeeIds: [] };
	const bonus: ExtraRule = { pay: { kind: 'fixed', amountINR: 300 }, who: 'only', employeeIds: ['emp_priya'] };
	const compOff: ExtraRule = {
		pay: { kind: 'comp_off', leaveKey: 'CO', days: 1 },
		who: 'except',
		employeeIds: ['emp_rahul'],
	};
	const halfCompOff: ExtraRule = {
		pay: { kind: 'comp_off', leaveKey: 'CO', days: 0.5 },
		who: 'all',
		employeeIds: [],
	};

	it('is for everyone, only the people named, or everyone except them', () => {
		expect([ruleIsFor(double, 'emp_priya'), ruleIsFor(double, 'emp_rahul')]).toEqual([true, true]);
		expect([ruleIsFor(bonus, 'emp_priya'), ruleIsFor(bonus, 'emp_rahul')]).toEqual([true, false]);
		expect([ruleIsFor(compOff, 'emp_priya'), ruleIsFor(compOff, 'emp_rahul')]).toEqual([true, false]);
	});

	it('earns for a day worked, half for a half day, nothing otherwise', () => {
		const rules = [double, bonus, compOff, halfCompOff];
		expect(extraDayEarned(rules, 'emp_priya', 'present')).toEqual({
			pay: [double.pay, bonus.pay],
			share: 1,
			compOff: { CO: 1.5 },
		});
		expect(extraDayEarned(rules, 'emp_priya', 'half')).toEqual({
			pay: [double.pay, bonus.pay],
			share: 0.5,
			compOff: { CO: 0.75 },
		});
		expect(extraDayEarned(rules, 'emp_rahul', 'present')).toEqual({
			pay: [double.pay],
			share: 1,
			compOff: { CO: 0.5 },
		});
		for (const status of ['absent', 'leave', 'weekly_off', 'incomplete', null] as const)
			expect(extraDayEarned(rules, 'emp_priya', status)).toEqual({ pay: [], share: 0, compOff: {} });
	});

	it('pays a multiple or a % of a day’s pay, or a fixed amount, times the share, rounded to the paisa', () => {
		// A day's pay of ₹733.33 (₹22,000 over 30 days).
		expect(extraDayPaise({ kind: 'multiple', times: 2 }, 73_333, 1)).toBe(146_666);
		expect(extraDayPaise({ kind: 'multiple', times: 1.5 }, 73_333, 0.5)).toBe(55_000);
		expect(extraDayPaise({ kind: 'fixed', amountINR: 300 }, 73_333, 0.5)).toBe(15_000);
		expect(extraDayPaise({ kind: 'percent', percent: 150 }, 73_333, 1)).toBe(110_000);
		expect(extraDayPaise({ kind: 'percent', percent: 33 }, 73_333, 1)).toBe(24_200);
	});
});

describe('a month’s pay with extra working days (N6)', () => {
	const base = {
		structure: { basic: 12_000_00, da: 0, hra: 0, special: 3_000_00, conveyance: 0, other: 0 },
		daysInMonth: 30,
		paidDays: 30,
		pfOn: true,
		esiOn: true,
		advanceDuePaise: 0,
		tdsPaise: 0,
		rules: PAYROLL_RULES_2026,
	};

	it('adds the extra days’ pay to the gross, and ESI on it, never to PF wages', () => {
		const plain = monthPay(base);
		const extra = monthPay({ ...base, extraPaise: 1_000_00 });
		expect(extra.grossPaise).toBe(plain.grossPaise + 1_000_00);
		expect([extra.pfWagesPaise, extra.pfEmployeePaise]).toEqual([plain.pfWagesPaise, plain.pfEmployeePaise]);
		// ESI 0.75% rounded up to the rupee: ₹113 on ₹15,000, ₹120 on ₹16,000.
		expect([plain.esiEmployeePaise, extra.esiEmployeePaise]).toEqual([113_00, 120_00]);
		expect(monthPay({ ...base, extraPaise: 0 })).toEqual(plain);
	});
});

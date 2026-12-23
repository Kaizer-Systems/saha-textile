import { describe, expect, it } from 'vitest';

import {
	AttendanceRow,
	CalendarDay,
	CalendarDayWrite,
	EmployeeWrite,
	ExtraDayPay,
	ExtraDayRule,
	MarkEveryone,
	PayrollRow,
	PenaltyMonth,
} from '../src/payroll';

/** Extra working days, closures and marking everyone at once (brief 26 N4–N8). */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);

describe('a person’s named shift (N4)', () => {
	const employee = {
		name: 'Priya Das',
		locationId: 'loc_kolkata',
		joinedOn: '2024-06-01',
		structure: { basic: 9_000 },
	};

	it('works their location’s first shift unless one is picked', () => {
		expect(EmployeeWrite.parse(employee)).not.toHaveProperty('shiftKey');
		expect(EmployeeWrite.parse({ ...employee, shiftKey: ' PM ' }).shiftKey).toBe('PM');
		expect(EmployeeWrite.parse({ ...employee, shiftKey: null }).shiftKey).toBeNull();
		refused(EmployeeWrite.safeParse({ ...employee, shiftKey: 'x'.repeat(9) }).success);
	});
});

describe('what an extra working day pays (N6)', () => {
	it('pays a multiple of a day’s pay from half to ten times, a fixed amount, or a % of a day’s pay', () => {
		const ok = [
			{ kind: 'multiple', times: 0.5 },
			{ kind: 'multiple', times: 10 },
			{ kind: 'fixed', amountINR: 500 },
			{ kind: 'fixed', amountINR: 1_000_000 },
			{ kind: 'percent', percent: 150 },
			{ kind: 'percent', percent: 1000 },
		];
		for (const pay of ok) expect(ExtraDayPay.parse(pay)).toEqual(pay);
		const bad = [
			{ kind: 'multiple', times: 0.4 },
			{ kind: 'multiple', times: 10.5 },
			{ kind: 'fixed', amountINR: 0 },
			{ kind: 'fixed', amountINR: 1_000_001 },
			{ kind: 'percent', percent: 0 },
			{ kind: 'percent', percent: 1001 },
			{ kind: 'comp_off', leaveKey: 'CO', days: 1 },
		];
		for (const pay of bad) refused(ExtraDayPay.safeParse(pay).success);
	});

	it('gives a rule’s pay or a compensatory day off in half days up to three, to everyone unless people are named', () => {
		expect(ExtraDayRule.parse({ pay: { kind: 'multiple', times: 2 }, who: 'all' })).toEqual({
			pay: { kind: 'multiple', times: 2 },
			who: 'all',
			employeeIds: [],
		});
		const comp = {
			pay: { kind: 'comp_off', leaveKey: ' CO ', days: 1.5 },
			who: 'except',
			employeeIds: ['emp_rahul'],
		};
		expect(ExtraDayRule.parse(comp).pay).toEqual({ kind: 'comp_off', leaveKey: 'CO', days: 1.5 });
		for (const days of [0, 0.25, 3.5])
			refused(ExtraDayRule.safeParse({ ...comp, pay: { ...comp.pay, days } }).success);
		accepted(ExtraDayRule.safeParse({ ...comp, pay: { ...comp.pay, days: 3 } }).success);
		refused(ExtraDayRule.safeParse({ ...comp, pay: { ...comp.pay, leaveKey: '' } }).success);
		refused(ExtraDayRule.safeParse({ ...comp, who: 'some' }).success);
		accepted(
			ExtraDayRule.safeParse({ ...comp, employeeIds: Array.from({ length: 500 }, (_, at) => `emp_${at}`) })
				.success,
		);
		refused(
			ExtraDayRule.safeParse({ ...comp, employeeIds: Array.from({ length: 501 }, (_, at) => `emp_${at}`) })
				.success,
		);
	});

	it('keeps the extra days a person worked on their attendance row, up to 62, none until there are', () => {
		const row = { employeeId: 'emp_priya', paidDays: 30 };
		expect(AttendanceRow.parse(row)).not.toHaveProperty('extraDays');
		const worked = { day: '2026-11-15', reason: 'Diwali week', pay: { kind: 'multiple', times: 2 }, share: 0.5 };
		expect(AttendanceRow.parse({ ...row, extraDays: [worked] }).extraDays).toEqual([worked]);
		refused(AttendanceRow.safeParse({ ...row, extraDays: [{ ...worked, share: 1.5 }] }).success);
		refused(AttendanceRow.safeParse({ ...row, extraDays: [{ ...worked, reason: 'x'.repeat(121) }] }).success);
		refused(AttendanceRow.safeParse({ ...row, extraDays: Array.from({ length: 63 }, () => worked) }).success);
	});
});

describe('a day marked on a location’s calendar (N6, N7)', () => {
	const extra = {
		kind: 'extra',
		locationId: 'loc_kolkata',
		reason: ' Diwali week ',
		rules: [{ pay: { kind: 'multiple', times: 2 }, who: 'all' }],
	};
	const closed = { kind: 'closed', locationIds: ['loc_kolkata'], reason: 'Waterlogging' };

	it('marks an extra working day with 1 to 10 pay rules and a reason of 3 to 120 letters', () => {
		expect(CalendarDayWrite.parse(extra)).toMatchObject({ kind: 'extra', reason: 'Diwali week' });
		refused(CalendarDayWrite.safeParse({ ...extra, rules: [] }).success);
		refused(
			CalendarDayWrite.safeParse({ ...extra, rules: Array.from({ length: 11 }, () => extra.rules[0]) }).success,
		);
		for (const reason of ['ok', 'x'.repeat(121)]) refused(CalendarDayWrite.safeParse({ ...extra, reason }).success);
	});

	it('closes one location, several or up to 200, paid as a holiday unless said', () => {
		expect(CalendarDayWrite.parse(closed)).toEqual({ ...closed, paid: true });
		expect(CalendarDayWrite.parse({ ...closed, paid: false })).toMatchObject({ paid: false });
		refused(CalendarDayWrite.safeParse({ ...closed, locationIds: [] }).success);
		accepted(
			CalendarDayWrite.safeParse({ ...closed, locationIds: Array.from({ length: 200 }, (_, at) => `loc_${at}`) })
				.success,
		);
		refused(
			CalendarDayWrite.safeParse({ ...closed, locationIds: Array.from({ length: 201 }, (_, at) => `loc_${at}`) })
				.success,
		);
		refused(CalendarDayWrite.safeParse({ ...closed, reason: 'no' }).success);
		refused(CalendarDayWrite.safeParse({ ...closed, kind: 'holiday' }).success);
	});

	it('keeps a marked day paid, with no rules, by nobody and at version 0 until set', () => {
		const day = {
			id: 'loc_kolkata_2026-11-11',
			locationId: 'loc_kolkata',
			day: '2026-11-11',
			kind: 'closed',
			reason: 'Waterlogging',
			at: '2026-11-11T04:00:00.000Z',
		};
		expect(CalendarDay.parse(day)).toEqual({ ...day, paid: true, rules: [], by: null, version: 0 });
		refused(CalendarDay.safeParse({ ...day, kind: 'holiday' }).success);
		refused(CalendarDay.safeParse({ ...day, at: undefined }).success);
	});

	it('marks everyone not yet marked present or absent, with a reason', () => {
		expect(MarkEveryone.parse({ status: 'present', reason: ' Card reader down ' })).toEqual({
			status: 'present',
			reason: 'Card reader down',
		});
		refused(MarkEveryone.safeParse({ status: 'half', reason: 'Card reader down' }).success);
		refused(MarkEveryone.safeParse({ status: 'absent', reason: 'no' }).success);
	});
});

describe('extra days on the run and comp-offs at the lock (N6)', () => {
	it('keeps the extra days’ pay inside the gross, day by day, none until there is', () => {
		const row = {
			employeeId: 'emp_1',
			name: 'Priya Sen',
			locationId: 'loc_kolkata',
			paidDays: 30,
			grossPaise: 16_000_00,
			pfWagesPaise: 12_000_00,
			pfEmployeePaise: 1_440_00,
			pfEmployerPaise: 1_440_00,
			epsPaise: 1_000_00,
			esiEmployeePaise: 120_00,
			esiEmployerPaise: 520_00,
			ptPaise: 130_00,
			tdsPaise: 0,
			advancePaise: 0,
			netPaise: 14_310_00,
		};
		expect(PayrollRow.parse(row)).not.toHaveProperty('extraDayPaise');
		const paid = {
			...row,
			extraDayPaise: 1_000_00,
			extraDays: [{ day: '2026-11-15', reason: 'Diwali week', paise: 1_000_00 }],
		};
		expect(PayrollRow.parse(paid)).toMatchObject({ extraDayPaise: 1_000_00, extraDays: paid.extraDays });
		refused(PayrollRow.safeParse({ ...paid, extraDayPaise: -1 }).success);
		refused(PayrollRow.safeParse({ ...paid, extraDays: [{ day: '2026-11-15', reason: 'x', paise: 0.5 }] }).success);
	});

	it('keeps the compensatory days off credited at the lock by leave type, none until then', () => {
		const month = { id: 'emp_priya_2026-11', employeeId: 'emp_priya', month: '2026-11', locationId: 'loc_kolkata' };
		expect(PenaltyMonth.parse(month).credited).toEqual({});
		expect(PenaltyMonth.parse({ ...month, credited: { CO: 1.5 } }).credited).toEqual({ CO: 1.5 });
		refused(PenaltyMonth.safeParse({ ...month, credited: { CO: 'one' } }).success);
	});
});

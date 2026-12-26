import { describe, expect, it } from 'vitest';

import {
	EmployeeWrite,
	MyAttendance,
	PenaltyAction,
	PenaltyCondition,
	PenaltyCorrection,
	PenaltyCorrectionWrite,
	PenaltyEvent,
	PenaltyMonth,
	PenaltyMonthView,
	PenaltyRule,
	PenaltySet,
	PenaltyStep,
	PenaltyWindow,
	PersonShift,
	StatePayrollRules,
} from '../src/payroll';

/** Penalty leave and each person's own shift (brief 26 PN1–PN3). */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);
const message = (result: { error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

describe('a person’s own shift (PN2)', () => {
	const night = { start: '22:00', end: '06:00', fullDayHours: 8 };

	it('crosses midnight when it must, with no grace and Sundays off until set', () => {
		expect(PersonShift.parse(night)).toEqual({ ...night, graceMinutes: 0, weeklyOff: [0] });
		accepted(PersonShift.safeParse({ ...night, start: '09:30', end: '18:30' }).success);
	});

	it('refuses a shift that starts when it ends, and times, hours, grace or offs out of range', () => {
		expect(message(PersonShift.safeParse({ ...night, end: '22:00' }))).toBe('shift_ends_before_start');
		for (const time of ['24:00', '9:00', '22:60'])
			refused(PersonShift.safeParse({ ...night, start: time }).success);
		for (const fullDayHours of [0, 24.5]) refused(PersonShift.safeParse({ ...night, fullDayHours }).success);
		for (const graceMinutes of [-1, 241]) refused(PersonShift.safeParse({ ...night, graceMinutes }).success);
		refused(PersonShift.safeParse({ ...night, weeklyOff: [7] }).success);
		refused(PersonShift.safeParse({ ...night, weeklyOff: Array.from({ length: 8 }, () => 0) }).success);
	});

	it('follows the store’s shift and the State’s default set unless the employee has their own', () => {
		const employee = {
			name: 'Priya Das',
			locationId: 'loc_kolkata',
			joinedOn: '2024-06-01',
			structure: { basic: 9_000 },
		};
		const parsed = EmployeeWrite.parse(employee);
		expect(parsed).not.toHaveProperty('shift');
		expect(parsed).not.toHaveProperty('penaltySet');
		expect(EmployeeWrite.parse({ ...employee, shift: night, penaltySet: ' STRICT ' })).toMatchObject({
			shift: { ...night, graceMinutes: 0, weeklyOff: [0] },
			penaltySet: 'STRICT',
		});
		expect(EmployeeWrite.parse({ ...employee, shift: null, penaltySet: null })).toMatchObject({
			shift: null,
			penaltySet: null,
		});
		expect(EmployeeWrite.parse({ ...employee, penaltySet: '' }).penaltySet).toBe('');
		refused(EmployeeWrite.safeParse({ ...employee, penaltySet: 'x'.repeat(9) }).success);
		refused(EmployeeWrite.safeParse({ ...employee, shift: { ...night, end: '22:00' } }).success);
	});
});

const lateRule = {
	key: 'LATE',
	name: ' Late three times ',
	counts: { events: ['late'] },
	steps: [{ count: 3, window: { kind: 'month' }, action: { kind: 'leave', leaveKey: 'CL', days: 0.5 } }],
};

describe('a penalty rule’s parts (PN1)', () => {
	it('counts lateness, leaving early, short hours, incomplete days or absence', () => {
		expect(PenaltyEvent.options).toEqual(['late', 'early_out', 'short_hours', 'incomplete', 'absent']);
	});

	it('counts in a row, in a month, over 2 to 366 days, or in a year', () => {
		for (const window of [
			{ kind: 'in_a_row' },
			{ kind: 'month' },
			{ kind: 'days', n: 2 },
			{ kind: 'days', n: 366 },
			{ kind: 'year' },
		])
			expect(PenaltyWindow.parse(window)).toEqual(window);
		for (const window of [
			{ kind: 'days', n: 1 },
			{ kind: 'days', n: 367 },
			{ kind: 'days', n: 7.5 },
			{ kind: 'week' },
		])
			refused(PenaltyWindow.safeParse(window).success);
	});

	it('warns, takes leave in half days up to 31 then pay unless told not to, or takes pay', () => {
		expect(PenaltyAction.parse({ kind: 'warning' })).toEqual({ kind: 'warning' });
		expect(PenaltyAction.parse({ kind: 'leave', leaveKey: ' CL ', days: 0.5 })).toEqual({
			kind: 'leave',
			leaveKey: 'CL',
			days: 0.5,
			thenWithoutPay: true,
		});
		expect(PenaltyAction.parse({ kind: 'leave', leaveKey: 'EL', days: 31, thenWithoutPay: false })).toMatchObject({
			thenWithoutPay: false,
		});
		expect(PenaltyAction.parse({ kind: 'without_pay', days: 1.5 })).toEqual({ kind: 'without_pay', days: 1.5 });
		for (const days of [0, 0.25, 31.5, -0.5]) {
			refused(PenaltyAction.safeParse({ kind: 'without_pay', days }).success);
			refused(PenaltyAction.safeParse({ kind: 'leave', leaveKey: 'CL', days }).success);
		}
		refused(PenaltyAction.safeParse({ kind: 'leave', leaveKey: '', days: 1 }).success);
		refused(PenaltyAction.safeParse({ kind: 'leave', leaveKey: 'EARNED1', days: 1 }).success);
		refused(PenaltyAction.safeParse({ kind: 'fine', paise: 100 }).success);
	});

	it('steps in after 1 to 100 events, and narrows to stores, designations, departments or weekdays by 1 to 50 values', () => {
		const step = lateRule.steps[0];
		for (const count of [1, 100]) accepted(PenaltyStep.safeParse({ ...step, count }).success);
		for (const count of [0, 101, 2.5]) refused(PenaltyStep.safeParse({ ...step, count }).success);
		expect(PenaltyCondition.parse({ field: 'weekday', values: [' 6 '] })).toEqual({
			field: 'weekday',
			values: ['6'],
		});
		for (const field of ['locationId', 'designation', 'department', 'weekday'])
			accepted(PenaltyCondition.safeParse({ field, values: ['x'] }).success);
		refused(PenaltyCondition.safeParse({ field: 'gender', values: ['woman'] }).success);
		refused(PenaltyCondition.safeParse({ field: 'weekday', values: [] }).success);
		accepted(
			PenaltyCondition.safeParse({ field: 'designation', values: Array.from({ length: 50 }, () => 'Weaver') })
				.success,
		);
		refused(
			PenaltyCondition.safeParse({ field: 'designation', values: Array.from({ length: 51 }, () => 'Weaver') })
				.success,
		);
		refused(PenaltyCondition.safeParse({ field: 'designation', values: ['  '] }).success);
		refused(PenaltyCondition.safeParse({ field: 'designation', values: ['x'.repeat(81)] }).success);
	});
});

describe('a penalty rule and its set (PN1, PN2)', () => {
	it('is active, counts from the first minute, applies to everyone and restarts its count, until set', () => {
		expect(PenaltyRule.parse(lateRule)).toEqual({
			...lateRule,
			name: 'Late three times',
			active: true,
			counts: { events: ['late'], minutes: 0 },
			when: [],
			steps: [
				{ ...lateRule.steps[0], action: { kind: 'leave', leaveKey: 'CL', days: 0.5, thenWithoutPay: true } },
			],
			restart: true,
		});
	});

	it('takes 1 to 5 events and steps, minutes from 0 to 600, up to 10 conditions, and a key of up to 8 letters', () => {
		const step = lateRule.steps[0];
		refused(PenaltyRule.safeParse({ ...lateRule, steps: [] }).success);
		accepted(PenaltyRule.safeParse({ ...lateRule, steps: Array.from({ length: 5 }, () => step) }).success);
		refused(PenaltyRule.safeParse({ ...lateRule, steps: Array.from({ length: 6 }, () => step) }).success);
		refused(PenaltyRule.safeParse({ ...lateRule, counts: { events: [] } }).success);
		refused(
			PenaltyRule.safeParse({ ...lateRule, counts: { events: Array.from({ length: 6 }, () => 'late') } }).success,
		);
		for (const minutes of [0, 600])
			accepted(PenaltyRule.safeParse({ ...lateRule, counts: { events: ['late'], minutes } }).success);
		for (const minutes of [-1, 601, 10.5])
			refused(PenaltyRule.safeParse({ ...lateRule, counts: { events: ['late'], minutes } }).success);
		const condition = { field: 'weekday', values: ['6'] };
		accepted(PenaltyRule.safeParse({ ...lateRule, when: Array.from({ length: 10 }, () => condition) }).success);
		refused(PenaltyRule.safeParse({ ...lateRule, when: Array.from({ length: 11 }, () => condition) }).success);
		refused(PenaltyRule.safeParse({ ...lateRule, key: '' }).success);
		refused(PenaltyRule.safeParse({ ...lateRule, key: 'x'.repeat(9) }).success);
		refused(PenaltyRule.safeParse({ ...lateRule, name: '  ' }).success);
	});

	const set = { key: 'STD', name: 'Standard', rules: [lateRule] };

	it('keeps a set of up to 20 rules, not the default until said, each rule key once', () => {
		expect(PenaltySet.parse(set)).toMatchObject({ key: 'STD', isDefault: false });
		expect(message(PenaltySet.safeParse({ ...set, rules: [lateRule, { ...lateRule, name: 'Again' }] }))).toBe(
			'penalty_rule_key_twice',
		);
		const rules = (n: number) => Array.from({ length: n }, (_, at) => ({ ...lateRule, key: `R${at}` }));
		accepted(PenaltySet.safeParse({ ...set, rules: rules(20) }).success);
		refused(PenaltySet.safeParse({ ...set, rules: rules(21) }).success);
		accepted(PenaltySet.safeParse({ ...set, rules: [] }).success);
	});

	it('keeps up to 10 sets on a State, each key once and one default at most, none on a State saved before', () => {
		const state = { stateCode: '19', ptSlabs: [{ upToPaise: null, taxPaise: 200_00 }] };
		expect(StatePayrollRules.parse(state)).not.toHaveProperty('penaltySets');
		const strict = { ...set, key: 'STRICT', name: 'Strict' };
		expect(
			StatePayrollRules.parse({ ...state, penaltySets: [{ ...set, isDefault: true }, strict] }).penaltySets?.map(
				(s) => [s.key, s.isDefault],
			),
		).toEqual([
			['STD', true],
			['STRICT', false],
		]);
		expect(message(StatePayrollRules.safeParse({ ...state, penaltySets: [set, { ...strict, key: 'STD' }] }))).toBe(
			'penalty_set_key_twice',
		);
		expect(
			message(
				StatePayrollRules.safeParse({
					...state,
					penaltySets: [
						{ ...set, isDefault: true },
						{ ...strict, isDefault: true },
					],
				}),
			),
		).toBe('penalty_set_two_defaults');
		const sets = (n: number) => Array.from({ length: n }, (_, at) => ({ ...set, key: `S${at}` }));
		accepted(StatePayrollRules.safeParse({ ...state, penaltySets: sets(10) }).success);
		refused(StatePayrollRules.safeParse({ ...state, penaltySets: sets(11) }).success);
	});
});

describe('correcting a month’s penalties (PN3)', () => {
	it('adds a penalty as leave or as pay, reduces one to nothing or in half days, or cancels one, always with a reason', () => {
		const add = { kind: 'add', leaveKey: ' CL ', days: 0.5, reason: ' Late four times ' };
		expect(PenaltyCorrectionWrite.parse(add)).toEqual({ ...add, leaveKey: 'CL', reason: 'Late four times' });
		expect(PenaltyCorrectionWrite.parse({ ...add, leaveKey: null })).toMatchObject({ leaveKey: null });
		const reduce = { kind: 'reduce', penaltyId: 'pen_1', days: 0, reason: 'Bus strike' };
		expect(PenaltyCorrectionWrite.parse(reduce)).toEqual(reduce);
		expect(PenaltyCorrectionWrite.parse({ ...reduce, days: 1.5 })).toMatchObject({ days: 1.5 });
		const cancel = { kind: 'cancel', penaltyId: 'pen_1', reason: 'Wrong person' };
		expect(PenaltyCorrectionWrite.parse(cancel)).toEqual(cancel);
	});

	it('refuses a reason under 3 or over 300 letters, days out of range or in quarters, and a penalty with no id', () => {
		const cancel = { kind: 'cancel', penaltyId: 'pen_1', reason: 'Wrong person' };
		for (const reason of ['ok', '  no  ', 'x'.repeat(301)])
			refused(PenaltyCorrectionWrite.safeParse({ ...cancel, reason }).success);
		accepted(PenaltyCorrectionWrite.safeParse({ ...cancel, reason: 'x'.repeat(300) }).success);
		refused(PenaltyCorrectionWrite.safeParse({ ...cancel, penaltyId: '' }).success);
		refused(PenaltyCorrectionWrite.safeParse({ ...cancel, penaltyId: 'x'.repeat(41) }).success);
		for (const days of [-0.5, 31.5, 0.25])
			refused(
				PenaltyCorrectionWrite.safeParse({ kind: 'reduce', penaltyId: 'pen_1', days, reason: 'Bus strike' })
					.success,
			);
		refused(
			PenaltyCorrectionWrite.safeParse({ kind: 'add', leaveKey: 'CL', days: 0, reason: 'Late again' }).success,
		);
		refused(PenaltyCorrectionWrite.safeParse({ kind: 'add', days: 1, reason: 'Late again' }).success);
		refused(PenaltyCorrectionWrite.safeParse({ kind: 'waive', penaltyId: 'pen_1', reason: 'Kind boss' }).success);
	});

	const correction = {
		id: 'cor_1',
		change: { kind: 'cancel', penaltyId: 'pen_1', reason: 'Wrong person' },
		askedBy: 'adm_manager',
		askedAt: '2026-11-27T06:00:00.000Z',
		status: 'waiting',
	};

	it('applies a correction at once, or keeps it waiting or turned down, with who decided and when', () => {
		expect(PenaltyCorrection.parse(correction)).toEqual({ ...correction, decidedBy: null, decidedAt: null });
		for (const status of ['applied', 'waiting', 'turned_down'])
			accepted(PenaltyCorrection.safeParse({ ...correction, status }).success);
		refused(PenaltyCorrection.safeParse({ ...correction, status: 'pending' }).success);
		expect(
			PenaltyCorrection.parse({
				...correction,
				status: 'applied',
				decidedBy: 'adm_owner',
				decidedAt: '2026-11-27T07:00:00.000Z',
			}),
		).toMatchObject({ decidedBy: 'adm_owner' });
	});

	it('keeps a person’s month with no corrections and nothing taken until the lock, at version 0', () => {
		const month = { id: 'emp_priya_2026-11', employeeId: 'emp_priya', month: '2026-11', locationId: 'loc_kolkata' };
		expect(PenaltyMonth.parse(month)).toMatchObject({ ...month, corrections: [], taken: null, version: 0 });
		const locked = {
			...month,
			corrections: [correction],
			taken: { leaveByType: { CL: 0.5 }, withoutPay: 1 },
			version: 2,
		};
		expect(PenaltyMonth.parse(locked)).toMatchObject({ taken: locked.taken, version: 2 });
		refused(PenaltyMonth.safeParse({ ...month, taken: { leaveByType: {}, withoutPay: -1 } }).success);
		refused(
			PenaltyMonth.safeParse({ ...month, corrections: Array.from({ length: 101 }, () => correction) }).success,
		);
		refused(PenaltyMonth.safeParse({ ...month, month: '2026-13' }).success);
	});
});

describe('the Penalties tab and My attendance (PN2, PN3)', () => {
	const person = {
		employeeId: 'emp_priya',
		name: 'Priya Das',
		setName: 'Standard',
		fired: [
			{
				id: 'pen_1',
				ruleName: 'Late three times',
				on: '2026-11-19',
				days: ['2026-11-05', '2026-11-12', '2026-11-19'],
				action: { kind: 'leave', leaveKey: 'CL', days: 0.5 },
			},
		],
		corrections: [],
		taken: { leaveByType: { CL: 0.5 }, withoutPay: 0 },
	};
	const view = {
		month: '2026-11',
		locationId: 'loc_kolkata',
		lockedAt: null,
		addUntil: '2026-11',
		leaveTypes: [{ key: 'CL', name: 'Casual leave' }],
		people: [person, { ...person, employeeId: 'emp_rahul', name: 'Rahul', setName: null, fired: [] }],
	};

	it('shows each person with the set they follow, what fired, the corrections and what is taken', () => {
		const parsed = PenaltyMonthView.parse(view);
		expect(parsed.people[0]?.fired[0]?.action).toEqual({
			kind: 'leave',
			leaveKey: 'CL',
			days: 0.5,
			thenWithoutPay: true,
		});
		expect(parsed.people[1]?.setName).toBeNull();
		refused(PenaltyMonthView.safeParse({ ...view, lockedAt: undefined }).success);
		expect(PenaltyMonthView.parse({ ...view, addUntil: null }).addUntil).toBeNull();
		refused(PenaltyMonthView.safeParse({ ...view, addUntil: '2026-11-30' }).success);
		refused(
			PenaltyMonthView.safeParse({
				...view,
				people: [{ ...person, fired: [{ ...person.fired[0], on: '19 Nov' }] }],
			}).success,
		);
		refused(PenaltyMonthView.safeParse({ ...view, people: [{ ...person, taken: { leaveByType: {} } }] }).success);
	});

	it('lists the month’s penalties, warnings too, on My attendance, none until there are', () => {
		const mine = {
			employeeId: 'emp_priya',
			name: 'Priya Das',
			locationId: 'loc_kolkata',
			locationName: 'Kolkata shop',
			today: '2026-11-27',
			shift: { start: '10:00', end: '19:00' },
			day: null,
			present: 20,
			leaveByType: {},
			leave: [],
		};
		expect(MyAttendance.parse(mine)).not.toHaveProperty('penalties');
		const penalties = [
			{ ruleName: 'Late twice', on: '2026-11-12', action: { kind: 'warning' } },
			{ ruleName: 'Late three times', on: '2026-11-19', action: { kind: 'leave', leaveKey: 'CL', days: 0.5 } },
		];
		expect(MyAttendance.parse({ ...mine, penalties }).penalties).toEqual(penalties);
		refused(
			MyAttendance.safeParse({ ...mine, penalties: [{ ruleName: 'Late', on: '2026-11-12', action: {} }] })
				.success,
		);
	});
});

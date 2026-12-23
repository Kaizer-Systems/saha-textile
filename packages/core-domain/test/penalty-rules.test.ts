import { describe, expect, it } from 'vitest';

import {
	earlyMinutes,
	monthPenalties,
	penaltiesOf,
	penaltiesTaken,
	penaltySetFor,
	ruleAppliesTo,
	settlePenalties,
	shortMinutes,
	type PenaltyDay,
	type PenaltyRule,
	type PenaltySet,
} from '../src/payroll';

/** Brief 26 PN1-PN3: penalty leave for late entries and early check-outs, and its corrections. */

const day = (d: string, over: Partial<PenaltyDay> = {}): PenaltyDay => ({
	day: d,
	lateMinutes: 0,
	earlyMinutes: 0,
	shortMinutes: 0,
	incomplete: false,
	absent: false,
	...over,
});
const late = (d: string, minutes = 20) => day(d, { lateMinutes: minutes });
const LATE_RUN: PenaltyRule = {
	key: 'R1',
	name: 'Late three days running',
	active: true,
	counts: { events: ['late'], minutes: 15 },
	when: [],
	steps: [
		{
			count: 3,
			window: { kind: 'in_a_row' },
			action: { kind: 'leave', leaveKey: 'CL', days: 0.5, thenWithoutPay: true },
		},
		{ count: 2, window: { kind: 'in_a_row' }, action: { kind: 'warning' } },
	],
	restart: true,
};
const ids = (list: { id: string }[]) => list.map((p) => p.id);

describe('a rule over a month of days (PN1)', () => {
	it('warns on the second late day running and takes half a CL on the third, then counts again', () => {
		const days = ['04', '05', '06', '07', '09', '10', '11'].map((d) => late(`2026-11-${d}`));
		const fired = penaltiesOf(LATE_RUN, days, '2026-11', '2026-04-01');
		expect(fired.map((f) => [f.on, f.action.kind, f.days])).toEqual([
			['2026-11-05', 'warning', ['2026-11-04', '2026-11-05']],
			['2026-11-06', 'leave', ['2026-11-04', '2026-11-05', '2026-11-06']],
			['2026-11-09', 'warning', ['2026-11-07', '2026-11-09']],
			['2026-11-10', 'leave', ['2026-11-07', '2026-11-09', '2026-11-10']],
		]);
		expect(fired[1]?.id).toBe('R1_2026-11-06');
	});

	it('breaks a run on a day on time, never on a day off, and counts only past the minutes', () => {
		const days = [
			late('2026-11-04'),
			late('2026-11-05'),
			late('2026-11-06', 10),
			late('2026-11-07'),
			late('2026-11-09'),
		];
		expect(penaltiesOf(LATE_RUN, days, '2026-11', '2026-04-01').map((f) => f.action.kind)).toEqual([
			'warning',
			'warning',
		]);
	});

	it('adds the penalty for each further day when the count does not start again', () => {
		const rule = { ...LATE_RUN, restart: false, steps: [LATE_RUN.steps[0] as PenaltyRule['steps'][number]] };
		const days = ['04', '05', '06', '07'].map((d) => late(`2026-11-${d}`));
		const fired = penaltiesOf(rule, days, '2026-11', '2026-04-01');
		expect(fired.map((f) => [f.on, f.days])).toEqual([
			['2026-11-06', ['2026-11-04', '2026-11-05', '2026-11-06']],
			['2026-11-07', ['2026-11-07']],
		]);
	});

	it('counts in the month, in any N days and in the year, with early check-outs, short hours, incomplete and absent days', () => {
		const rule = (window: PenaltyRule['steps'][number]['window'], count: number): PenaltyRule => ({
			...LATE_RUN,
			counts: { events: ['early_out', 'short_hours', 'incomplete', 'absent'], minutes: 60 },
			steps: [{ count, window, action: { kind: 'without_pay', days: 1 } }],
		});
		const days = [
			day('2026-10-30', { earlyMinutes: 90 }),
			day('2026-11-02', { shortMinutes: 61 }),
			day('2026-11-03', { earlyMinutes: 30 }),
			day('2026-11-10', { incomplete: true }),
			day('2026-11-20', { absent: true }),
		];
		expect(ids(penaltiesOf(rule({ kind: 'month' }, 3), days, '2026-11', '2026-04-01'))).toEqual(['R1_2026-11-20']);
		expect(ids(penaltiesOf(rule({ kind: 'days', n: 10 }, 2), days, '2026-11', '2026-04-01'))).toEqual([
			'R1_2026-11-02',
		]);
		expect(ids(penaltiesOf(rule({ kind: 'year' }, 2), days, '2026-11', '2026-04-01'))).toEqual([
			'R1_2026-11-02',
			'R1_2026-11-20',
		]);
		// A year starting in November leaves October out; a month elsewhere shows nothing.
		expect(ids(penaltiesOf(rule({ kind: 'year' }, 2), days, '2026-11', '2026-11-01'))).toEqual(['R1_2026-11-10']);
		expect(penaltiesOf(rule({ kind: 'year' }, 2), days, '2026-12', '2026-04-01')).toEqual([]);
	});

	it('gives nothing for a rule switched off or without steps, and counts only the weekdays named', () => {
		const days = ['01', '08', '15'].map((d) => late(`2026-11-${d}`));
		expect(penaltiesOf({ ...LATE_RUN, active: false }, days, '2026-11', '2026-04-01')).toEqual([]);
		expect(penaltiesOf({ ...LATE_RUN, steps: [] }, days, '2026-11', '2026-04-01')).toEqual([]);
		const sundays = { ...LATE_RUN, when: [{ field: 'weekday' as const, values: ['0'] }] };
		expect(ids(penaltiesOf(sundays, [...days, late('2026-11-02')], '2026-11', '2026-04-01'))).toEqual([
			'R1_2026-11-08',
			'R1_2026-11-15',
		]);
	});
});

describe('who a rule and a set apply to (PN2)', () => {
	const SET: PenaltySet = { key: 'S1', name: 'Store staff', isDefault: true, rules: [LATE_RUN] };
	const OTHER: PenaltySet = { key: 'S2', name: 'Managers', isDefault: false, rules: [] };

	it('picks the person’s own set, none, or the State’s default', () => {
		expect(penaltySetFor([SET, OTHER], 'S2')).toBe(OTHER);
		expect(penaltySetFor([SET, OTHER], undefined)).toBe(SET);
		expect(penaltySetFor([SET, OTHER], 'gone')).toBe(SET);
		expect(penaltySetFor([SET, OTHER], null)).toBeNull();
		expect(penaltySetFor(undefined, undefined)).toBeNull();
		expect(penaltySetFor([OTHER], undefined)).toBeNull();
	});

	it('holds a rule to the stores, designations and departments named', () => {
		const rule = {
			...LATE_RUN,
			when: [
				{ field: 'locationId' as const, values: ['loc_1'] },
				{ field: 'designation' as const, values: ['Sales'] },
				{ field: 'department' as const, values: ['Store'] },
				{ field: 'weekday' as const, values: ['1'] },
			],
		};
		expect(ruleAppliesTo(rule, { locationId: 'loc_1', designation: 'Sales', department: 'Store' })).toBe(true);
		expect(ruleAppliesTo(rule, { locationId: 'loc_1', designation: 'Manager', department: 'Store' })).toBe(false);
		expect(ruleAppliesTo(rule, { locationId: 'loc_1' })).toBe(false);
	});

	it('gives a set’s penalties for the month in day order, and nothing without a set', () => {
		const other = {
			...LATE_RUN,
			key: 'R0',
			steps: [{ count: 1, window: { kind: 'month' as const }, action: { kind: 'warning' as const } }],
		};
		const sameDay = {
			...other,
			key: 'R2',
			steps: [{ count: 2, window: { kind: 'month' as const }, action: { kind: 'warning' as const } }],
		};
		const days = ['04', '05', '06'].map((d) => late(`2026-11-${d}`));
		expect(
			monthPenalties(
				{ ...SET, rules: [sameDay, LATE_RUN, other] },
				{ locationId: 'loc_1' },
				days,
				'2026-11',
				'2026-04-01',
			).map((p) => p.id),
		).toEqual(['R0_2026-11-04', 'R1_2026-11-05', 'R2_2026-11-05', 'R1_2026-11-06']);
		const elsewhere = { ...LATE_RUN, when: [{ field: 'locationId' as const, values: ['loc_2'] }] };
		expect(
			monthPenalties({ ...SET, rules: [elsewhere] }, { locationId: 'loc_1' }, days, '2026-11', '2026-04-01'),
		).toEqual([]);
		expect(monthPenalties(null, { locationId: 'loc_1' }, days, '2026-11', '2026-04-01')).toEqual([]);
	});
});

describe('corrections and what is taken (PN3)', () => {
	const fired = penaltiesOf(
		{
			...LATE_RUN,
			restart: false,
			steps: [
				{
					count: 1,
					window: { kind: 'month' },
					action: { kind: 'leave', leaveKey: 'CL', days: 1, thenWithoutPay: false },
				},
			],
		},
		[late('2026-11-04'), late('2026-11-05'), late('2026-11-06')],
		'2026-11',
		'2026-04-01',
	);

	it('cancels one, reduces one, adds one, and ignores warnings and reductions to nothing', () => {
		const taken = penaltiesTaken(
			[
				...fired,
				{ ...(fired[0] as (typeof fired)[number]), id: 'W', action: { kind: 'warning' } },
				{ ...(fired[0] as (typeof fired)[number]), id: 'P', action: { kind: 'without_pay', days: 1 } },
			],
			[
				{ id: 'c1', change: { kind: 'cancel', penaltyId: 'R1_2026-11-04' } },
				{ id: 'c2', change: { kind: 'reduce', penaltyId: 'R1_2026-11-05', days: 0.5 } },
				{ id: 'c3', change: { kind: 'reduce', penaltyId: 'R1_2026-11-06', days: 0 } },
				{ id: 'c4', change: { kind: 'add', leaveKey: 'EL', days: 1 } },
				{ id: 'c5', change: { kind: 'add', leaveKey: null, days: 0 } },
			],
		);
		expect(taken.map((t) => [t.id, t.leaveKey, t.days, t.thenWithoutPay])).toEqual([
			['R1_2026-11-05', 'CL', 0.5, false],
			['P', null, 1, true],
			['c4', 'EL', 1, true],
		]);
	});

	it('takes leave while it lasts, the rest without pay when the rule says so', () => {
		const settled = settlePenalties(
			[
				{ id: 'a', ruleName: 'x', leaveKey: 'CL', days: 1, thenWithoutPay: true },
				{ id: 'b', ruleName: 'x', leaveKey: 'CL', days: 1, thenWithoutPay: true },
				{ id: 'c', ruleName: 'x', leaveKey: 'EL', days: 1, thenWithoutPay: false },
				{ id: 'd', ruleName: 'x', leaveKey: 'LOP', days: 2, thenWithoutPay: false },
				{ id: 'e', ruleName: 'x', leaveKey: null, days: 0.5, thenWithoutPay: true },
			],
			(key) => (key === 'CL' ? 1.5 : key === 'EL' ? 0 : null),
		);
		expect(settled).toEqual({ leaveByType: { CL: 1.5, LOP: 2 }, withoutPay: 1 });
	});
});

describe('a mark out against the shift (PN1)', () => {
	const DAY = { start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 0 };
	const NIGHT = { start: '22:00', end: '06:00', fullDayHours: 8, graceMinutes: 0 };
	const at = (ist: string, d = '2026-11-25') => new Date(Date.parse(`${d}T${ist}:00+05:30`)).toISOString();

	it('counts minutes before the end, none after it or past midnight on a day shift, and a night shift’s evening', () => {
		expect(earlyMinutes(at('18:00'), DAY)).toBe(60);
		expect(earlyMinutes(at('19:30'), DAY)).toBe(0);
		expect(earlyMinutes(at('00:30'), DAY)).toBe(0);
		expect(earlyMinutes(at('23:00'), NIGHT)).toBe(420);
		expect(earlyMinutes(at('05:00'), NIGHT)).toBe(60);
		expect(earlyMinutes(at('07:00'), NIGHT)).toBe(0);
	});

	it('counts minutes short of the full day, none without both marks', () => {
		expect(shortMinutes(at('10:00'), at('17:00'), DAY)).toBe(60);
		expect(shortMinutes(at('10:00'), at('19:00'), DAY)).toBe(0);
		expect(shortMinutes(null, at('19:00'), DAY)).toBe(0);
		expect(shortMinutes(at('10:00'), null, DAY)).toBe(0);
	});
});

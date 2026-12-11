import { describe, expect, it } from 'vitest';

import { daysOnRoll, employedOn, LEAVE_STARTING_SETS, leaveStartFor, WEST_BENGAL_LEAVE } from '../src';

/** Audit F-20 (12 Dec 2026): the days a person was employed in a month bound what the payroll may pay them. */

describe('the days a person was employed in a month (F-20)', () => {
	const always = { joinedOn: '2025-04-01', leftOn: null };

	it('counts every day of the month for someone employed throughout', () => {
		expect([daysOnRoll('2026-11', always), daysOnRoll('2027-02', always), daysOnRoll('2028-02', always)]).toEqual([
			30, 28, 29,
		]);
	});

	it('counts from joining and to leaving, both days in, and none outside employment', () => {
		expect(daysOnRoll('2027-03', { joinedOn: '2025-04-01', leftOn: '2027-03-15' })).toBe(15);
		expect(daysOnRoll('2027-04', { joinedOn: '2027-04-23', leftOn: null })).toBe(8);
		expect(daysOnRoll('2027-04', { joinedOn: '2027-04-10', leftOn: '2027-04-10' })).toBe(1);
		expect(daysOnRoll('2027-05', { joinedOn: '2025-04-01', leftOn: '2027-03-15' })).toBe(0);
		expect(daysOnRoll('2027-03', { joinedOn: '2027-04-01', leftOn: null })).toBe(0);
	});

	it('tells whether a day is inside employment', () => {
		const roll = { joinedOn: '2027-04-23', leftOn: '2027-06-30' };
		expect(['2027-04-22', '2027-04-23', '2027-06-30', '2027-07-01'].map((day) => employedOn(day, roll))).toEqual([
			false,
			true,
			true,
			false,
		]);
		expect(employedOn('2099-01-01', always)).toBe(true);
	});
});

describe('the leave starting sets, by State (owner lock: State-keyed data)', () => {
	it('gives West Bengal’s set for its State code, and none for a State without one', () => {
		expect(LEAVE_STARTING_SETS.map((set) => [set.stateCode, set.label])).toEqual([['19', 'West Bengal']]);
		expect(leaveStartFor('19')).toBe(WEST_BENGAL_LEAVE);
		expect(leaveStartFor('27')).toBeNull();
	});
});

import { describe, expect, it } from 'vitest';

import { DATE_FIELDS, type DateFacts, dateBounds, dateProblem } from '../src/date-rules/index';
import {
	adolescentUnder,
	ageOnDay,
	type AgeRules,
	bornBy,
	type EmployeeDays,
	employeeDays,
	mayJoinFrom,
	reachedAge,
} from '../src/payroll/employee-days';

/** The law's ages as the labour data holds them: 14 to work, 18 for an adult, both from 30 July 2016. */
const age = (years: number, from = '2016-07-30', to: string | null = null) => ({ from, to, years });
const LAW: AgeRules = { youngest: [age(14)], adult: [age(18)], own: null };
const COMPANY_18: AgeRules = { ...LAW, own: 18 };
/** 26 December 2026 in India. */
const TODAY = '2026-12-26';

const facts: DateFacts = {
	now: `${TODAY}T05:00:00.000Z`,
	booksStartOn: '2026-04-01',
	yearStartMonth: 4,
	years: [],
	locks: [],
	filedGst: [],
	settings: {
		horizonMonths: 12,
		claimBackDays: 90,
		staffBackDays: 7,
		attendanceStaffBackDays: 7,
		attendanceManagerBackDays: 30,
	},
	accountant: false,
	mayPostWhenClosed: false,
	recordsKeptFrom: '2019-04-01',
};
const person = (over: Partial<EmployeeDays>): EmployeeDays => ({
	joinedOn: '2027-01-01',
	leftOn: null,
	dateOfBirth: null,
	...over,
});
/** Why one day of a person can't be saved, and the first and last day that would. */
const refused = (which: 'joinedOn' | 'leftOn' | 'dateOfBirth', days: EmployeeDays, ages = LAW) => {
	const bounds = dateBounds(DATE_FIELDS[`employee.${which}`], facts, employeeDays(days, ages, TODAY)[which]);
	const problem = dateProblem(days[which] as string, bounds);
	return problem && [problem.why, problem.event ?? null, problem.works?.first ?? null, problem.works?.last ?? null];
};

describe('the youngest age on the joining day', () => {
	it('is the law’s, or the company’s where that is more', () => {
		// Born 10 Feb 2013: 13 years old on 1 Jan 2027, 14 on 10 Feb 2027, 18 on 10 Feb 2031.
		const thirteen = person({ dateOfBirth: '2013-02-10' });
		expect(refused('joinedOn', thirteen)).toEqual(['under_age', null, '2027-02-10', '2027-12-26']);
		expect(refused('joinedOn', { ...thirteen, joinedOn: '2027-02-10' })).toBeNull();
		expect(mayJoinFrom('2013-02-10', '2027-01-01', COMPANY_18)).toBe('2031-02-10');
		// Born 3 May 2010: 16 on that day.
		const sixteen = person({ dateOfBirth: '2010-05-03' });
		expect(refused('joinedOn', sixteen)).toBeNull();
		expect(refused('joinedOn', sixteen, COMPANY_18)?.[0]).toBe('under_age');
		// Born 3 May 2008: 18. No birth date: nothing to judge by.
		expect(refused('joinedOn', person({ dateOfBirth: '2008-05-03' }), COMPANY_18)).toBeNull();
		expect(refused('joinedOn', person({}), COMPANY_18)).toBeNull();
	});

	it('follows the law of the joining day when the age changes', () => {
		const changing: AgeRules = { ...LAW, youngest: [age(16, '2028-01-01'), age(14, '2016-07-30', '2027-12-31')] };
		// Born 1 June 2013: 14 on 1 June 2027, while 14 is enough; 16 only on 1 June 2029.
		expect(mayJoinFrom('2013-06-01', '2027-07-01', changing)).toBe('2027-06-01');
		expect(mayJoinFrom('2013-06-01', '2028-02-01', changing)).toBe('2029-06-01');
	});

	it('asks nothing of a joining the data doesn’t reach, unless the person was still too young when it began', () => {
		// Born 1 Jan 1999, joined at 13 in 2012, 14 before the data begins.
		expect(mayJoinFrom('1999-01-01', '2012-06-01', LAW)).toBeNull();
		// Born 3 May 2010 and joined in 2015: a slip of ten years.
		expect(mayJoinFrom('2010-05-03', '2015-06-01', LAW)).toBe('2024-05-03');
		expect(mayJoinFrom('1990-05-03', '2026-12-01', LAW)).toBeNull();
		const ended: AgeRules = { ...LAW, youngest: [age(14, '2016-07-30', '2020-12-31')] };
		expect(mayJoinFrom('2010-05-03', '2021-06-01', ended)).toBeNull();
		expect(mayJoinFrom('2010-05-03', '2021-06-01', { youngest: [], adult: [], own: 18 })).toBeNull();
	});

	it('reads the same from the birth date, for somebody born on 29 February too', () => {
		expect(bornBy('2027-01-01', LAW)).toBe('2013-01-01');
		expect(bornBy('2027-01-01', COMPANY_18)).toBe('2009-01-01');
		// 14 years after 29 Feb 2012 is 28 Feb 2026.
		expect(mayJoinFrom('2012-02-29', '2026-02-28', LAW)).toBe('2026-02-28');
		expect(bornBy('2026-02-28', LAW)).toBe('2012-02-29');
		expect(bornBy('2026-03-01', LAW)).toBe('2012-03-01');
		// Before the data only somebody younger than 14 on its first day is asked.
		expect(bornBy('2015-06-01', LAW)).toBe('2002-07-30');
		expect(mayJoinFrom('2002-07-30', '2015-06-01', LAW)).toBeNull();
		expect(mayJoinFrom('2002-07-31', '2015-06-01', LAW)).toBe('2016-07-31');
		expect(bornBy('2021-06-01', { youngest: [], adult: [], own: null })).toBeNull();
	});

	it('an adolescent is one until the birthday the law counts to', () => {
		const joins = (joinedOn: string, dateOfBirth: string | null = '2008-05-03') =>
			adolescentUnder(person({ joinedOn, dateOfBirth }), LAW);
		expect([joins('2026-05-02'), joins('2026-05-03')]).toEqual([18, null]);
		// Nothing to say without a birth date or a joining day, or before the data begins.
		expect([joins('2026-05-02', null), joins(''), joins('2015-01-01')]).toEqual([null, null, null]);
	});
});

describe('a person’s days beside one another', () => {
	it('nobody joins before the birth or after leaving', () => {
		const grown = person({ dateOfBirth: '1990-05-03', leftOn: '2026-11-30' });
		expect(refused('joinedOn', { ...grown, joinedOn: '1989-01-01' })).toEqual([
			'before_event',
			'birth',
			'1990-05-03',
			'2026-11-30',
		]);
		expect(refused('joinedOn', { ...grown, joinedOn: '2026-12-01' })).toEqual([
			'after_event',
			'leaving',
			'1990-05-03',
			'2026-11-30',
		]);
		expect(refused('joinedOn', { ...grown, joinedOn: '2026-11-30' })).toBeNull();
	});

	it('nobody leaves before joining; a notice may lie ahead, as far as plans go', () => {
		const joined = { joinedOn: '2026-06-01' };
		expect(refused('leftOn', person({ ...joined, leftOn: '2026-05-31' }))).toEqual([
			'before_event',
			'joining',
			'2026-06-01',
			'2027-12-26',
		]);
		expect(refused('leftOn', person({ ...joined, leftOn: '2026-06-01' }))).toBeNull();
		expect(refused('leftOn', person({ ...joined, leftOn: '2027-01-31' }))).toBeNull();
		expect(refused('leftOn', person({ ...joined, leftOn: '2028-01-01' }))?.[0]).toBe('beyond_horizon');
		expect(refused('leftOn', person({ joinedOn: '', leftOn: '2020-01-01' }))).toBeNull();
	});

	it('a birth lies before today, and far enough before the joining', () => {
		const joined = { joinedOn: '2026-06-01' };
		expect(refused('dateOfBirth', person({ ...joined, dateOfBirth: '2012-06-01' }))).toBeNull();
		expect(refused('dateOfBirth', person({ ...joined, dateOfBirth: '2012-06-02' }))).toEqual([
			'under_age',
			null,
			null,
			'2012-06-01',
		]);
		const unknown: AgeRules = { youngest: [], adult: [], own: null };
		expect(refused('dateOfBirth', person({ ...joined, dateOfBirth: '2026-06-02' }), unknown)?.slice(0, 2)).toEqual([
			'after_event',
			'joining',
		]);
		expect(refused('dateOfBirth', person({ joinedOn: '', dateOfBirth: '2026-12-27' }))?.[0]).toBe('after_today');
	});

	it('an age is read on a day by the law’s dates, and reached on the birthday', () => {
		const ages = [
			{ from: '2025-11-21', to: '2026-12-31', years: 58 },
			{ from: '2027-01-01', to: null, years: 60 },
		];
		expect(['2025-11-20', '2025-11-21', '2027-01-01'].map((day) => ageOnDay(ages, day))).toEqual([null, 58, 60]);
		expect(reachedAge('1969-01-10', 58, '2027-01-09')).toBe(false);
		expect(reachedAge('1969-01-10', 58, '2027-01-10')).toBe(true);
		// Born on 29 February: the year is complete on the 28th of a common one.
		expect(reachedAge('1968-02-29', 58, '2026-02-28')).toBe(true);
		expect(reachedAge(null, 58, '2027-01-10')).toBe(false);
	});

	it('with no joining day yet, the age is asked by today’s law', () => {
		const { joinedOn, dateOfBirth } = employeeDays(person({ joinedOn: '', dateOfBirth: '2013-02-10' }), LAW, TODAY);
		expect(joinedOn.first).toEqual([{ on: '2027-02-10', why: 'under_age' }]);
		expect(dateOfBirth.last).toEqual([]);
	});
});

import { describe, expect, it } from 'vitest';

import { dayAfter, dayBefore, monthEnd } from '../src/days/days';
import { agedOn } from '../src/payroll/employee-days';
import { monthPay, PAYROLL_RULES_2026, type PayrollRules } from '../src/payroll/payroll-rules';
import { payslipFromLines } from '../src/payroll/payslip-edits';
import {
	birthDateNeeded,
	NO_PENSION_LAW,
	type PensionLaw,
	pensionToOf,
	type PensionPerson,
} from '../src/payroll/pension-scheme';
import { pfCeilingParts, pfMonthOf, pfShares } from '../src/payroll/pf-shares';
import { ageOn } from '../src/payroll/state-rules';
import { PF_CEILING_SEPT_2026 } from '../src/templates/pf-wage-ceilings';

/**
 * The end of the pension scheme (EPS) for one person: the day they reach the law's age, which is the day before the
 * birthday, and the pension share of the month it ends in, by the days (our own reading; the law's data holds it).
 */
const rs = (rupees: number) => Math.round(rupees * 100);
const LAW = { age: 58, putOffAge: 60, month: 'by_days' };
const RULES: PayrollRules = { ...PAYROLL_RULES_2026, ...PF_CEILING_SEPT_2026 };
/** 58 on 10 January 2027, 60 on 10 January 2029. */
const person = (over: Partial<PensionPerson> = {}): PensionPerson => ({
	dateOfBirth: '1969-01-10',
	joinedOn: '2020-04-01',
	leftOn: null,
	...over,
});
const last = (over: Partial<PensionPerson>, month = '2027-01', law: PensionLaw = LAW) =>
	pensionToOf(person(over), month, law);

describe('the last day in the pension scheme', () => {
	it('is the day before the birthday: all of the months before it, none of those after', () => {
		expect(['2026-12', '2027-01', '2027-02'].map((month) => last({}, month))).toEqual([
			undefined,
			'2027-01-09',
			null,
		]);
		// On the 1st, none of the month; on the 1st of the next, all of it; on the last day, all but that day.
		expect(last({ dateOfBirth: '1969-01-01' })).toBeNull();
		expect(last({ dateOfBirth: '1969-02-01' })).toBeUndefined();
		expect(last({ dateOfBirth: '1969-01-31' })).toBe('2027-01-30');
	});

	it('is the last day of the month before for somebody born on the 1st: that month counts fully, their own not at all', () => {
		const share = (month: string) => {
			const { pfMonth } = pfMonthOf([], null, last({ dateOfBirth: '1969-02-01' }, month));
			return pfShares(rs(25_000), RULES, pfMonth).epsPaise / 100;
		};
		expect(['2027-01', '2027-02'].map((month) => last({ dateOfBirth: '1969-02-01' }, month))).toEqual([
			undefined,
			null,
		]);
		expect(['2027-01', '2027-02'].map(share)).toEqual([2_083, 0]);
	});

	it('is 28 February for somebody born on the 29th, in a year with a 29th and in one without', () => {
		const born = { dateOfBirth: '1968-02-29' };
		// 58 in 2026: all of February. 60 in 2028: 28 of its 29 days.
		expect(['2026-02', '2026-03'].map((month) => last(born, month))).toEqual([undefined, null]);
		const putOff = { ...born, pensionPutOff: true };
		expect(['2028-02', '2028-03'].map((month) => last(putOff, month))).toEqual(['2028-02-28', null]);
	});

	it.each([
		[LAW.age, false],
		[LAW.putOffAge, true],
	])('is the first day `ageOn` says %i, for every birthday of a year', (age, pensionPutOff) => {
		for (let born = '1968-01-01'; born < '1969-01-01'; born = dayAfter(born)) {
			let reached = dayBefore(dayBefore(agedOn(born, age)));
			while (ageOn(born, reached) < age) reached = dayAfter(reached);
			const month = reached.slice(0, 7);
			const to = last({ dateOfBirth: born, pensionPutOff }, month);
			expect([born, to === undefined ? monthEnd(month) : to]).toEqual([born, reached]);
			expect(last({ dateOfBirth: born, pensionPutOff }, dayAfter(monthEnd(month)).slice(0, 7))).toBeNull();
		}
	});

	it('is two years later for somebody who has put the pension off, while the law names that age', () => {
		expect(last({ pensionPutOff: true })).toBeUndefined();
		expect(last({ pensionPutOff: true }, '2029-01')).toBe('2029-01-09');
		expect(last({ pensionPutOff: true }, '2029-02')).toBeNull();
		expect(last({ pensionPutOff: true }, '2027-01', { ...LAW, putOffAge: null })).toBe('2027-01-09');
	});

	it('counts only the days somebody was employed', () => {
		expect(last({ joinedOn: '2027-01-05' })).toBe('2027-01-09');
		expect(last({ joinedOn: '2027-01-10' })).toBeNull();
		expect(last({ leftOn: '2027-01-09' })).toBeUndefined();
		expect(last({ leftOn: '2027-01-10' })).toBe('2027-01-09');
		expect(last({ leftOn: '2027-03-31' })).toBe('2027-01-09');
	});

	it('is nobody’s without a birth date or an age in the law, and nothing at all outside the scheme', () => {
		expect(last({ dateOfBirth: null }, '2035-01')).toBeUndefined();
		expect(last({}, '2035-01', NO_PENSION_LAW)).toBeUndefined();
		expect(last({ inPensionScheme: false }, '2020-01')).toBeNull();
	});

	it('follows the law’s data on the month of the birthday, by the days when it says nothing known', () => {
		const month = (code: string | null) => last({}, '2027-01', { ...LAW, month: code });
		expect([month('whole_month'), month('none'), month('by_days'), month('another'), month(null)]).toEqual([
			undefined,
			null,
			'2027-01-09',
			'2027-01-09',
			'2027-01-09',
		]);
		expect(last({}, '2027-02', { ...LAW, month: 'whole_month' })).toBeNull();
	});

	it('needs the birth date of a member of both, and of nobody else', () => {
		expect(birthDateNeeded({ pfOn: true })).toBe(true);
		expect(birthDateNeeded({ pfOn: true, inPensionScheme: true, dateOfBirth: null })).toBe(true);
		expect(birthDateNeeded({ pfOn: true, dateOfBirth: '1990-05-01' })).toBe(false);
		expect(birthDateNeeded({ pfOn: true, inPensionScheme: false })).toBe(false);
		expect(birthDateNeeded({ inPensionScheme: true })).toBe(false);
	});
});

describe('the pension share of the month the scheme ends in', () => {
	const eps = (wages: number, month: Parameters<typeof pfShares>[2]) => {
		const shares = pfShares(rs(wages), RULES, month);
		return [shares.basePaise, shares.employerPaise, shares.epsWagesPaise, shares.epsPaise].map((p) => p / 100);
	};
	const january = { ceilings: [], joinedOn: null, leftOn: null, pensionTo: '2027-01-09' };

	it('is worked on the wages of the days before the birthday, out of the month’s', () => {
		// 25,000 × 9 ÷ 31 = 7,258.06; 8.33% of it is ₹604.60, and the cap ₹2,083 × 9 ÷ 31 = ₹604.74.
		expect(eps(25_000, january)).toEqual([25_000, 3_000, 7_258.06, 605]);
		// 20,000 × 9 ÷ 31 = 5,806.45; 8.33% of it is ₹483.68.
		expect(eps(20_000, january)).toEqual([20_000, 2_400, 5_806.45, 484]);
		// Wages above the ceiling count up to it, day by day.
		expect(eps(40_000, january)).toEqual([25_000, 3_000, 7_258.06, 605]);
		expect(eps(0, january)).toEqual([0, 0, 0, 0]);
		// Put off and 60 on 28 February 2028: 25,000 × 28 ÷ 29 = 24,137.93; 8.33% of it is ₹2,010.69.
		expect(eps(25_000, { ...january, pensionTo: '2028-02-28' })).toEqual([25_000, 3_000, 24_137.93, 2_011]);
	});

	it('takes the days out of those employed, for somebody who joined and left in that month', () => {
		// 5 to 20 January is 16 days, 5 to 9 is 5 of them: 16,000 × 5 ÷ 16 = 5,000, and 8.33% is ₹416.50.
		const part = { ...january, joinedOn: '2027-01-05', leftOn: '2027-01-20' };
		expect(eps(16_000, part)).toEqual([16_000, 1_920, 5_000, 417]);
	});

	it('keeps each day within its own ceiling when a new one started in that month', () => {
		const ceilings = pfCeilingParts('2026-09', [PAYROLL_RULES_2026, { ...RULES, from: '2026-09-17' }]);
		// 58 on 20 September: 16 days within ₹15,000 and 3 of ₹20,000: (15,000 × 16 + 20,000 × 3) ÷ 30 = 10,000.
		const month = pfMonthOf(ceilings, null, '2026-09-19').pfMonth;
		expect(eps(20_000, month)).toEqual([17_333.33, 2_080, 10_000, 833]);
		expect(eps(20_000, pfMonthOf(ceilings, null, null).pfMonth)).toEqual([17_333.33, 2_080, 0, 0]);
		expect(eps(20_000, pfMonthOf(ceilings).pfMonth)).toEqual([17_333.33, 2_080, 17_333.33, 1_444]);
	});

	it('is kept with its wages on the run and an edited payslip, in that month only', () => {
		const pay = {
			structure: { basic: rs(25_000), da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
			daysInMonth: 31,
			paidDays: 31,
			pfOn: true,
			esiOn: false,
			advanceDuePaise: 0,
			tdsPaise: 0,
			rules: RULES,
			ptFor: () => 0,
		};
		const ends = pfMonthOf([], null, '2027-01-09');
		const split = { pfEmployerPaise: rs(3_000), epsPaise: rs(605), epsWagesPaise: 725_806 };
		expect(monthPay({ ...pay, ...ends })).toMatchObject({ ...split, netPaise: rs(22_000) });
		const slip = {
			rulesHeads: pay.structure,
			edits: { heads: {}, deductions: {}, added: [], reasons: {} },
			pfOn: true,
			esiOn: false,
			rules: RULES,
			ptFor: () => 0,
			tdsPaise: 0,
			advancePaise: 0,
		};
		expect(payslipFromLines({ ...slip, ...ends })).toMatchObject(split);
		for (const pensionTo of [null, undefined])
			for (const made of [
				monthPay({ ...pay, ...pfMonthOf([], null, pensionTo) }),
				payslipFromLines({ ...slip, ...pfMonthOf([], null, pensionTo) }),
			])
				expect(made).not.toHaveProperty('epsWagesPaise');
	});
});

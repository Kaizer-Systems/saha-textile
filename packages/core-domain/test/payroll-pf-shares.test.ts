import { describe, expect, it } from 'vitest';

import { PAYROLL_RULES_2026, monthPay, type SalaryStructure } from '../src/payroll/payroll-rules';
import { NO_EDITS, payslipFromLines } from '../src/payroll/payslip-edits';
import { pfBaseOf, pfCeilingParts, pfMonthOf, pfShares } from '../src/payroll/pf-shares';
import { PF_CEILING_SEPT_2026, PF_WAGE_CEILINGS } from '../src/templates/pf-wage-ceilings';

/**
 * The PF wage ceiling of 17 September 2026: ₹25,000 a month in place of ₹15,000 (S.O. 5109(E)), and September worked in
 * two parts by days, as the EPFO answers it (questions 7 to 9 of its answers, read 26 Dec 2026). Its own example of
 * ₹20,000 a month: 15,000 × 16/30 + 20,000 × 14/30 = ₹17,333.33, so ₹2,080 from the employee, ₹1,444 to the pension
 * scheme and ₹636 to the fund. The other figures are worked by hand the same way.
 */
const rs = (rupees: number) => Math.round(rupees * 100);
const before = PAYROLL_RULES_2026;
const after = { ...PAYROLL_RULES_2026, ...PF_CEILING_SEPT_2026 };
const september = pfCeilingParts('2026-09', [before, after]);
/** What PF comes to in rupees: the base in paise, then the employee's, the pension scheme's and the fund's. */
const pf = (wages: number, ends: { joinedOn?: string; leftOn?: string } = {}) => {
	const { pfMonth } = pfMonthOf(september, { joinedOn: null, leftOn: null, ...ends });
	const of = pfShares(rs(wages), after, pfMonth);
	expect(of.employerPaise).toBe(of.employeePaise);
	return [of.basePaise, of.employeePaise / 100, of.epsPaise / 100, (of.employerPaise - of.epsPaise) / 100];
};

describe('the ceilings as dated law data', () => {
	it('are oldest first, each with its source, short enough for a rules version’s note', () => {
		expect(PF_WAGE_CEILINGS.map(({ from }) => from)).toEqual(['2026-09-17']);
		for (const { source } of PF_WAGE_CEILINGS) {
			expect(source).toMatch(/S\.O\. .+https:\/\/.+\(read \d+ \w+ \d{4}\)$/);
			expect(source.length).toBeLessThanOrEqual(300);
		}
	});

	it('hold 8.33% of the ceiling as the pension scheme’s most, to the nearest rupee', () => {
		expect(rs(25_000 * 0.0833) / 100).toBe(2_082.5);
		expect(PF_CEILING_SEPT_2026).toMatchObject({ pfWageCapPaise: rs(25_000), epsCapPaise: rs(2_083) });
	});
});

describe('the parts of a month with their own ceiling', () => {
	it('are 1 to 16 and 17 to 30 September 2026, and none in a month one ceiling holds', () => {
		expect(september).toEqual([
			{ from: '2026-09-01', to: '2026-09-16', pfWageCapPaise: rs(15_000), epsCapPaise: rs(1_250) },
			{ from: '2026-09-17', to: '2026-09-30', pfWageCapPaise: rs(25_000), epsCapPaise: rs(2_083) },
		]);
		expect(pfCeilingParts('2026-08', [before, after])).toEqual([]);
		expect(pfCeilingParts('2026-10', [before, after])).toEqual([]);
		expect(pfCeilingParts('2026-09', [])).toEqual([]);
	});

	it('run on through a version that starts inside the month with the same ceiling', () => {
		const [early, late] = [
			{ ...before, from: '2026-09-10' },
			{ ...after, from: '2026-09-25' },
		];
		expect(pfCeilingParts('2026-09', [before, early, after, late])).toEqual(september);
	});

	it('are apart when only the pension scheme’s most changes', () => {
		const changed = { ...before, from: '2026-09-11', epsCapPaise: rs(1_300) };
		expect(pfCeilingParts('2026-09', [before, changed]).map(({ to }) => to)).toEqual(['2026-09-10', '2026-09-30']);
	});
});

describe('PF on September 2026', () => {
	it('gives the EPFO’s own figures for ₹20,000 a month', () => {
		expect(pf(20_000)).toEqual([1_733_333, 2_080, 1_444, 636]);
	});

	it('works wages within both ceilings whole, and wages over both on ₹19,666.67', () => {
		expect(pf(14_000)).toEqual([rs(14_000), 1_680, 1_166, 514]);
		expect(pf(25_000)).toEqual([1_966_667, 2_360, 1_638, 722]);
		expect(pf(35_000)).toEqual([1_966_667, 2_360, 1_638, 722]);
		expect(pf(0)).toEqual([0, 0, 0, 0]);
	});

	it('counts the days a joiner was employed: the whole new ceiling after the 17th, both parts before it', () => {
		expect(pf(24_000, { joinedOn: '2026-09-20' })).toEqual([rs(24_000), 2_880, 1_999, 881]);
		// 7 days within ₹15,000 and 14 within ₹25,000, out of 21: (15,000 × 7 + 21,000 × 14) ÷ 21 = ₹19,000.
		expect(pf(21_000, { joinedOn: '2026-09-10' })).toEqual([rs(19_000), 2_280, 1_583, 697]);
	});

	it('keeps the older ceiling for someone who left before the 17th, and splits for one who left after', () => {
		expect(pf(18_000, { leftOn: '2026-09-10' })).toEqual([rs(15_000), 1_800, 1_250, 550]);
		// 16 days within ₹15,000 and 4 within ₹25,000, out of 20: (15,000 × 16 + 20,000 × 4) ÷ 20 = ₹16,000.
		expect(pf(20_000, { leftOn: '2026-09-20' })).toEqual([rs(16_000), 1_920, 1_333, 587]);
	});

	it('limits the pension share by both parts’ most, by the same days', () => {
		const low = september.map((part) => ({ ...part, epsCapPaise: rs(1_000) }));
		expect(pfShares(rs(35_000), after, pfMonthOf(low).pfMonth).epsPaise).toBe(rs(1_000));
	});
});

describe('PF in a month with one ceiling', () => {
	it('is on ₹15,000 at most until August 2026 and on ₹25,000 from October', () => {
		expect(pfMonthOf([])).toEqual({});
		expect(pfShares(rs(20_000), before)).toEqual({
			basePaise: rs(15_000),
			employeePaise: rs(1_800),
			employerPaise: rs(1_800),
			epsWagesPaise: rs(15_000),
			epsPaise: rs(1_250),
		});
		expect(pfShares(rs(20_000), after)).toMatchObject({ employeePaise: rs(2_400), epsPaise: rs(1_666) });
		expect(pfShares(rs(35_000), after)).toEqual({
			basePaise: rs(25_000),
			employeePaise: rs(3_000),
			employerPaise: rs(3_000),
			epsWagesPaise: rs(25_000),
			epsPaise: rs(2_083),
		});
	});
});

describe('the wages a row’s PF was worked on', () => {
	it('are the row’s own, nothing included, or its PF wages within the ceiling of the rules its run used', () => {
		expect(pfBaseOf({ pfBasePaise: 1_733_333, pfWagesPaise: rs(20_000) }, before)).toBe(1_733_333);
		expect(pfBaseOf({ pfBasePaise: 0, pfWagesPaise: rs(20_000) }, before)).toBe(0);
		expect(pfBaseOf({ pfWagesPaise: rs(20_000) }, before)).toBe(rs(15_000));
		expect(pfBaseOf({ pfWagesPaise: rs(14_000) }, before)).toBe(rs(14_000));
	});
});

describe('the month’s pay and an edited payslip', () => {
	const structure: SalaryStructure = { basic: rs(20_000), da: 0, hra: 0, special: 0, conveyance: 0, other: 0 };
	const input = { structure, daysInMonth: 30, esiOn: true, advanceDuePaise: 0, tdsPaise: 0, rules: after };

	it('work September in the same two parts, on the wages of the days paid', () => {
		const month = pfMonthOf(september);
		const same = {
			pfWagesPaise: rs(20_000),
			pfBasePaise: 1_733_333,
			pfEmployeePaise: rs(2_080),
			epsPaise: rs(1_444),
		};
		expect(monthPay({ ...input, ...month, paidDays: 30, pfOn: true })).toMatchObject(same);
		const slip = {
			rulesHeads: structure,
			edits: NO_EDITS,
			esiOn: true,
			rules: after,
			ptFor: () => 0,
			tdsPaise: 0,
			advancePaise: 0,
			...month,
		};
		expect(payslipFromLines({ ...slip, pfOn: true })).toMatchObject(same);
		// 27 days paid of 30: ₹18,000 earned, (15,000 × 16 + 18,000 × 14) ÷ 30 = ₹16,400.
		expect(monthPay({ ...input, ...month, paidDays: 27, pfOn: true })).toMatchObject({
			pfBasePaise: rs(16_400),
			pfEmployeePaise: rs(1_968),
			epsPaise: rs(1_366),
		});
		// Outside PF there is nothing it was worked on.
		expect(monthPay({ ...input, ...month, paidDays: 30, pfOn: false })).toMatchObject({
			pfWagesPaise: rs(20_000),
			pfBasePaise: 0,
			pfEmployerPaise: 0,
			epsPaise: 0,
		});
		expect(payslipFromLines({ ...slip, pfOn: false })).toMatchObject({ pfBasePaise: 0, pfEmployerPaise: 0 });
	});

	it('leave the whole employer’s share in PF for somebody who isn’t in the pension scheme, whatever the ceilings', () => {
		expect(pfMonthOf([])).toEqual({});
		expect(pfMonthOf([], null, null)).toEqual({
			pfMonth: { ceilings: [], joinedOn: null, leftOn: null, pensionTo: null },
		});
		const paid = { ...input, paidDays: 30, pfOn: true };
		// October: 12% of ₹20,000 from each side. September in its two parts: 12% of ₹17,333.33.
		expect(monthPay({ ...paid, ...pfMonthOf([], null, null) })).toMatchObject({
			pfEmployeePaise: rs(2_400),
			pfEmployerPaise: rs(2_400),
			epsPaise: 0,
		});
		expect(monthPay({ ...paid, ...pfMonthOf(september, null, null) })).toMatchObject({
			pfBasePaise: 1_733_333,
			pfEmployerPaise: rs(2_080),
			epsPaise: 0,
		});
	});
});

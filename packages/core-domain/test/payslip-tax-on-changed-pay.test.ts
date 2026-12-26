import type { CommissionEarningCounts } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { INCOME_TAX_2026, tdsOfYear, type TaxYear } from '../src/payroll/income-tax';
import { PAYROLL_RULES_2026 } from '../src/payroll/payroll-rules';
import {
	claimsOn,
	incomeTaxDeducted,
	keptLinesOf,
	NO_EDITS,
	NO_KEPT_LINES,
	payslipFromLines,
	type PayslipEdits,
} from '../src/payroll/payslip-edits';

/** A payslip edited on the draft: the year's tax is worked again with this month's pay as it now is. */

const r = (rupees: number) => Math.round(rupees * 100);
const HEADS = { basic: r(60_000), da: 0, hra: r(30_000), conveyance: 0, special: r(20_000), other: 0 };
const PT = r(200);
const PF = r(1_800);
const year: TaxYear = {
	input: {
		regime: 'old',
		ageBand: 'below_60',
		salaryPaise: 12 * r(110_000),
		hraPaise: 12 * r(30_000),
		basicDaPaise: 12 * r(60_000),
		pfPaise: 12 * PF,
		professionalTaxPaise: 12 * PT,
		rentPaise: 12 * r(25_000),
		metro: false,
		s80cPaise: 0,
		s80dPaise: 0,
		homeLoanInterestPaise: 0,
	},
	deductedBeforePaise: 0,
	monthsLeft: 12,
};
const tdsPaise = tdsOfYear(year, INCOME_TAX_2026);
const slip = (over: Partial<Parameters<typeof payslipFromLines>[0]> = {}) =>
	payslipFromLines({
		rulesHeads: HEADS,
		edits: NO_EDITS,
		pfOn: true,
		esiOn: true,
		rules: PAYROLL_RULES_2026,
		ptFor: () => PT,
		tdsPaise,
		tax: { year, rules: INCOME_TAX_2026 },
		advancePaise: 0,
		...over,
	});
const added = (kind: PayslipEdits['added'][number]['kind'], rupees: number): PayslipEdits => ({
	...NO_EDITS,
	added: [{ id: 'l1', kind, name: 'Added', paise: r(rupees), oneOff: true }],
});
const counts = (over: Partial<CommissionEarningCounts> = {}): CommissionEarningCounts => ({
	pfWages: false,
	esi: false,
	bonusWages: false,
	gratuityWages: false,
	halfPayAddBack: false,
	tds: true,
	pt: true,
	source: 'Test rules',
	...over,
});
const commission = (rupees: number, over: Partial<CommissionEarningCounts> = {}) => ({
	...NO_KEPT_LINES,
	commission: { paise: r(rupees), counts: counts(over), deductionPaise: 0 },
});

describe('TDS on a payslip whose pay was edited', () => {
	it('stays as the run worked it while the pay is the rules’, or changes only by an exempt allowance', () => {
		expect(slip()).toMatchObject({ tdsPaise, grossPaise: r(110_000) });
		expect(slip()).not.toHaveProperty('taxYear');
		const exempt = slip({ edits: added('exempt', 2_000) });
		expect([exempt.tdsPaise, exempt.grossPaise]).toEqual([tdsPaise, r(112_000)]);
		expect(slip({ edits: added('taxable', 10_000), tax: null }).tdsPaise).toBe(tdsPaise);
	});

	it('is worked again on the year with this month’s pay as edited, the months to come as they were', () => {
		const more = slip({ edits: added('taxable', 10_000) });
		expect(more.taxYear?.input).toEqual({ ...year.input, salaryPaise: year.input.salaryPaise + r(10_000) });
		expect(more.tdsPaise).toBe(tdsOfYear(more.taxYear as TaxYear, INCOME_TAX_2026));
		expect(more.tdsPaise).toBeGreaterThan(tdsPaise);
		const typedOver = slip({ edits: { ...NO_EDITS, heads: { hra: 0, basic: r(50_000) } } });
		expect(typedOver.taxYear?.input).toMatchObject({
			salaryPaise: year.input.salaryPaise - r(40_000),
			hraPaise: year.input.hraPaise - r(30_000),
			basicDaPaise: year.input.basicDaPaise - r(10_000),
		});
	});

	it('is never more than the pay itself', () => {
		const heads = { basic: 0, da: 0, hra: 0, conveyance: 0, special: 0, other: 0 };
		const cut = slip({
			edits: { ...NO_EDITS, heads },
			tax: { year: { ...year, monthsLeft: 1 }, rules: INCOME_TAX_2026 },
		});
		expect([cut.grossPaise, cut.tdsPaise]).toEqual([0, 0]);
	});

	it('leaves Sales commission out of the year when the payroll rules do', () => {
		const edits = added('taxable', 10_000);
		const counted = slip({ edits, kept: commission(5_000) });
		const leftOut = slip({ edits, kept: commission(5_000, { tds: false }) });
		// Either way only the ₹10,000 added on the payslip changes the year the run worked.
		for (const one of [counted, leftOut])
			expect(one.taxYear?.input.salaryPaise).toBe(year.input.salaryPaise + r(10_000));
		expect(counted.grossPaise).toBe(r(125_000));
	});
});

describe('Sales commission in the wages of each scheme', () => {
	const low = { basic: r(8_000), da: 0, hra: r(2_000), conveyance: 0, special: 0, other: 0 };
	const esi = (over: Partial<CommissionEarningCounts>) =>
		slip({ rulesHeads: low, kept: commission(4_000, over), tax: null, tdsPaise: 0 });

	it('is in the ESI wages only when the rules count it, or as far as half of all the pay', () => {
		const pct = PAYROLL_RULES_2026.esiEmployeePct / 100;
		const rupeeUp = (paise: number) => Math.ceil(paise / 100) * 100;
		expect(esi({ esi: true }).esiEmployeePaise).toBe(rupeeUp(r(14_000) * pct));
		expect(esi({}).esiEmployeePaise).toBe(rupeeUp(r(10_000) * pct));
	});

	it('is in the gross professional tax is worked on unless the rules leave it out', () => {
		expect(esi({}).ptGrossPaise).toBe(r(14_000));
		expect(esi({ pt: false }).ptGrossPaise).toBe(r(10_000));
	});
});

describe('lines read off a payroll row', () => {
	it('counts a tax adjustment as income tax taken, beside the TDS line', () => {
		const adjustment = added('tax_adjustment', 300).added;
		const loan = added('after_tax', 900).added;
		expect(incomeTaxDeducted({ tdsPaise: r(500), edits: { added: [...adjustment, ...loan] } })).toBe(r(800));
		expect(incomeTaxDeducted({ tdsPaise: r(500) })).toBe(r(500));
	});

	it('adds up the staff claims paid back, and keeps the month’s salary the run judged ESI on', () => {
		expect(claimsOn({ claims: [{ paise: r(250) }, { paise: r(120.5) }] })).toBe(r(370.5));
		expect(claimsOn({})).toBe(0);
		expect(keptLinesOf({ monthSalaryPaise: r(20_000), claims: [{ paise: r(250) }] }, undefined)).toEqual({
			...NO_KEPT_LINES,
			claimsPaise: r(250),
			monthSalaryPaise: r(20_000),
		});
	});
});

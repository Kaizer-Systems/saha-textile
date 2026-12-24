import { describe, expect, it } from 'vitest';

import { PAYROLL_RULES_2026 } from '../src/payroll/payroll-rules';
import {
	headsPaid,
	keptLinesOf,
	NO_EDITS,
	NO_KEPT_LINES,
	payslipChecks,
	payslipFromLines,
	type AddedLineKind,
	type PayslipEdits,
} from '../src/payroll/payslip-edits';

/** Brief 26 PE2: a payslip worked out from its lines, typed over and added to, and the checks before publishing. */
const r = (rupees: number) => Math.round(rupees * 100);
const HEADS = { basic: r(8_700), da: 0, hra: r(3_480), conveyance: 0, special: r(5_220), other: 0 };
const ptFor = (gross: number) => (gross > r(15_000) ? r(150) : r(110));
const base = (edits: PayslipEdits = NO_EDITS, over: Partial<Parameters<typeof payslipFromLines>[0]> = {}) =>
	payslipFromLines({
		rulesHeads: HEADS,
		edits,
		pfOn: true,
		esiOn: true,
		rules: PAYROLL_RULES_2026,
		ptFor,
		tdsPaise: r(500),
		advancePaise: r(1_000),
		...over,
	});
const edits = (over: Partial<PayslipEdits>): PayslipEdits => ({ ...NO_EDITS, ...over });

describe('a payslip from its lines (PE2)', () => {
	it('works the rules’ payslip: PF on Basic and DA, ESI rounded up, the State’s tax, TDS and the advance', () => {
		expect(base()).toMatchObject({
			grossPaise: r(17_400),
			pfWagesPaise: r(8_700),
			pfEmployeePaise: r(1_044),
			pfEmployerPaise: r(1_044),
			esiEmployeePaise: r(131),
			ptPaise: r(150),
			tdsPaise: r(500),
			advancePaise: r(1_000),
			netPaise: r(17_400 - 1_044 - 131 - 150 - 500 - 1_000),
		});
	});

	it('follows a head typed over and an added earning: PF, ESI and the gross move with them', () => {
		const p = base(
			edits({
				heads: { basic: r(9_000) },
				added: [{ id: 'l1', kind: 'taxable', name: 'Shop incentive', paise: r(500), oneOff: true }],
			}),
		);
		// Basic ₹9,000 is over half the heads (₹17,700), so it is the PF wages; the one-off incentive is not a head.
		expect(p).toMatchObject({
			grossPaise: r(18_200),
			pfWagesPaise: r(9_000),
			pfEmployeePaise: r(1_080),
			esiEmployeePaise: r(137),
		});
	});

	it('pays a reimbursement beside the wages, takes added deductions, and keeps a deduction typed over', () => {
		const p = base(
			edits({
				added: [
					{ id: 'a', kind: 'reimbursement', name: 'Travel', paise: r(300), oneOff: true },
					{ id: 'b', kind: 'before_tax', name: 'Loan', paise: r(200), oneOff: false },
					{ id: 'c', kind: 'tax_adjustment', name: 'TDS correction', paise: r(50), oneOff: true },
					{ id: 'd', kind: 'arrears', name: 'Arrears', paise: r(1_000), oneOff: true },
				],
				deductions: { advance: r(500) },
			}),
		);
		expect(p).toMatchObject({
			grossPaise: r(18_400),
			pfWagesPaise: r(8_700 + 1_000),
			reimbursementsPaise: r(300),
			otherDeductionsPaise: r(250),
			advancePaise: r(500),
		});
		expect(p.netPaise).toBe(
			r(18_400) - p.pfEmployeePaise - p.esiEmployeePaise - r(150) - r(500) - r(500) - r(250) + r(300),
		);
	});

	it('takes no PF or ESI for someone outside them, none above the ESI limit, no tax on nothing, PF by the Codes’ heads', () => {
		expect(base(NO_EDITS, { pfOn: false, esiOn: false })).toMatchObject({
			pfEmployeePaise: 0,
			pfEmployerPaise: 0,
			epsPaise: 0,
			esiEmployeePaise: 0,
		});
		expect(base(edits({ heads: { special: r(20_000) } })).esiEmployeePaise).toBe(0);
		const none = { basic: 0, da: 0, hra: 0, conveyance: 0, special: 0, other: 0 };
		expect(base(edits({ heads: none }))).toMatchObject({ grossPaise: 0, ptPaise: 0, esiEmployeePaise: 0 });
		const codes = base(NO_EDITS, { rules: { ...PAYROLL_RULES_2026, pfUsesCodeWages: true } });
		expect(codes.pfWagesPaise).toBe(r(8_700 + 5_220));
		const own = base(NO_EDITS, {
			rules: { ...PAYROLL_RULES_2026, pfUsesCodeWages: true, wageHeads: ['basic', 'hra'] },
		});
		expect(own.pfWagesPaise).toBe(r(8_700 + 3_480));
	});
});

describe('the checks before publishing (PE-D2)', () => {
	const check = (e: PayslipEdits, shortfall = 0) =>
		payslipChecks({ edited: base(e), byRules: base(), edits: e, ptFor, minimumWageShortfallPaise: shortfall }).map(
			(c) => [c.code, c.blocking, c.line ?? null],
		);

	it('passes the rules’ payslip with nothing to say', () => {
		expect(check(NO_EDITS)).toEqual([]);
	});

	it('blocks PF or ESI below the law, TDS lowered without a reason, net below nothing, deductions over half', () => {
		expect(check(edits({ deductions: { pf: r(1_000), esi: r(100) }, reasons: { pf: 'x', esi: 'y' } }))).toEqual([
			['pf_below_law', true, 'pf'],
			['esi_below_law', true, 'esi'],
		]);
		expect(check(edits({ deductions: { tds: 0 } }))).toEqual([['tds_lowered_without_reason', true, 'tds']]);
		expect(check(edits({ deductions: { tds: 0 }, reasons: { tds: 'Proof of rent came in' } }))).toEqual([]);
		expect(check(edits({ deductions: { tds: r(600) } }))).toEqual([]);
		expect(
			check(edits({ added: [{ id: 'x', kind: 'after_tax', name: 'Recovery', paise: r(30_000), oneOff: true }] })),
		).toEqual([
			['net_below_zero', true, null],
			['deductions_over_half', true, null],
		]);
	});

	it('warns of a line changed without a reason, tax off the slab, and pay under the minimum wage', () => {
		expect(check(edits({ heads: { basic: r(9_000) }, deductions: { pt: 0 } }), r(400))).toEqual([
			['reason_needed', false, 'basic'],
			['reason_needed', false, 'pt'],
			['pt_off_slab', false, 'pt'],
			['below_minimum_wage', false, null],
		]);
		expect(
			check(edits({ heads: { basic: r(9_000) }, reasons: { basic: 'Paid for a day marked absent in error' } })),
		).toEqual([]);
		const none = { basic: 0, da: 0, hra: 0, conveyance: 0, special: 0, other: 0 };
		// No pay, and nothing taken from it: nothing to say about the deductions.
		const reasons = Object.fromEntries([...Object.keys(none), 'tds', 'advance'].map((k) => [k, 'left']));
		expect(check(edits({ heads: none, deductions: { tds: 0, advance: 0 }, reasons }))).toEqual([]);
	});
});

describe('an edited payslip keeps the lines the run worked out beside the heads (payfix)', () => {
	// The run paid ₹3,200 of arrears (₹2,000 of them PF wages), ₹580 for an extra working day, and ₹3 of welfare fund.
	const kept = {
		arrearsPaise: r(3_200),
		arrearsPfWagesPaise: r(2_000),
		extraDayPaise: r(580),
		lwfEmployeePaise: r(3),
	};
	const incentive = edits({
		added: [{ id: 'p1', kind: 'taxable', name: 'Puja incentive', paise: r(1_500), oneOff: true }],
	});

	it('works the rules’ payslip as the run did: arrears and extra-day pay in the gross, the welfare fund off the net', () => {
		const p = base(NO_EDITS, { kept });
		// ESI is judged on the month's own ₹17,400, so the ₹21,180 with arrears and the extra day still pays it.
		expect(p).toMatchObject({
			grossPaise: r(17_400 + 3_200 + 580),
			pfWagesPaise: r(8_700 + 2_000),
			pfEmployeePaise: r(1_284),
			esiEmployeePaise: r(159),
			esiEmployerPaise: r(689),
			ptPaise: r(150),
			netPaise: r(21_180 - 1_284 - 159 - 150 - 500 - 1_000 - 3),
		});
	});

	it('adds a one-off line to that payslip and changes nothing else but what follows the gross', () => {
		const before = base(NO_EDITS, { kept });
		const after = base(incentive, { kept });
		expect(after.grossPaise).toBe(before.grossPaise + r(1_500));
		expect([after.pfWagesPaise, after.pfEmployeePaise, after.ptPaise]).toEqual([
			before.pfWagesPaise,
			before.pfEmployeePaise,
			before.ptPaise,
		]);
		// ESI follows the gross: 0.75% of ₹22,680, rounded up.
		expect(after.esiEmployeePaise).toBe(r(171));
		expect(after.netPaise).toBe(before.netPaise + r(1_500) - (r(171) - r(159)));
	});

	it('keeps the run’s own PF wages while no head is typed over, and works them from the heads once one is', () => {
		// The run rounds the month's PF wages to the rupee; the heads carry the paise.
		const own = { ...kept, pfWagesPaise: r(10_699.67) };
		const arrearsLine = edits({
			added: [{ id: 'a1', kind: 'arrears', name: 'August arrears', paise: r(400), oneOff: true }],
		});
		expect(base(arrearsLine, { kept: own }).pfWagesPaise).toBe(r(10_699.67 + 400));
		expect(base(edits({ heads: { basic: r(9_000) } }), { kept: own }).pfWagesPaise).toBe(r(9_000 + 2_000));
		expect(base(NO_EDITS, { kept }).pfWagesPaise).toBe(r(8_700 + 2_000));
	});

	it('reads the kept lines off a payroll row, none where the row has none', () => {
		const row = {
			arrearsPaise: r(3_200),
			arrearsPfWagesPaise: r(2_000),
			extraDayPaise: r(580),
			lwfEmployeePaise: r(3),
		};
		expect(keptLinesOf(row, r(10_700))).toEqual({ ...kept, claimsPaise: 0, pfWagesPaise: r(10_700) });
		expect(keptLinesOf({}, undefined)).toEqual(NO_KEPT_LINES);
		expect(base()).toEqual(base(NO_EDITS, { kept: NO_KEPT_LINES }));
	});

	it('keeps a person in or out of ESI as the run judged them, whatever is typed on one payslip', () => {
		const raised = edits({ heads: { special: r(9_000) } });
		const lowered = edits({ heads: { special: r(100) } });
		// A full month's salary of ₹17,400 is covered; one of ₹30,000 is not, however little the month paid.
		const covered = { ...kept, monthSalaryPaise: r(17_400) };
		const above = { ...kept, monthSalaryPaise: r(30_000) };
		expect(base(raised, { kept: covered }).esiEmployeePaise).toBeGreaterThan(0);
		expect(base(lowered, { kept: above }).esiEmployeePaise).toBe(0);
		expect(base(NO_EDITS, { kept: above }).esiEmployerPaise).toBe(0);
		// A payslip kept without that salary is judged on its own pay.
		expect(base(raised, { kept }).esiEmployeePaise).toBe(0);
		expect(base(NO_EDITS, { kept, esiOn: false }).esiEmployeePaise).toBe(0);
	});

	it('counts the welfare fund among the deductions the checks weigh against half the wages', () => {
		// ₹7,497 recovered takes the deductions to exactly half of ₹21,180; the ₹3 welfare fund tips them over it.
		const heavy = edits({
			added: [{ id: 'x', kind: 'after_tax', name: 'Recovery', paise: r(7_497), oneOff: true }],
		});
		const checks = (k: typeof kept) =>
			payslipChecks({
				edited: base(heavy, { kept: k }),
				byRules: base(NO_EDITS, { kept: k }),
				edits: heavy,
				ptFor,
				minimumWageShortfallPaise: 0,
			}).map((c) => c.code);
		expect(checks({ ...kept, lwfEmployeePaise: 0 })).toEqual([]);
		expect(checks(kept)).toEqual(['deductions_over_half']);
	});
});

describe('what a month’s salary heads paid (SR4, 2 Dec 2026)', () => {
	const line = (kind: AddedLineKind, paise: number) => ({ id: kind, kind, name: kind, paise, oneOff: true });

	it('leaves out the run’s arrears, its extra-day pay and the earnings added on the payslip', () => {
		const paid = headsPaid({
			// Heads 16,000, arrears 3,200, an extra day 500, a bonus 200, an exempt 50 and an arrears line 100 added.
			grossPaise: 1_600_000 + 320_000 + 50_000 + 20_000 + 5_000 + 10_000,
			pfWagesPaise: 1_000_000 + 200_000 + 10_000,
			arrearsPaise: 320_000,
			arrearsPfWagesPaise: 200_000,
			extraDayPaise: 50_000,
			edits: {
				added: [
					line('taxable', 20_000),
					line('exempt', 5_000),
					line('arrears', 10_000),
					// Paid beside the wages, or taken off them: never in the gross.
					line('reimbursement', 7_000),
					line('after_tax', 3_000),
				],
			},
		});
		expect(paid).toEqual({ paise: 1_600_000, pfWagesPaise: 1_000_000 });
	});

	it('leaves out extra days topped up with a rise’s arrears too (3 Dec 2026)', () => {
		expect(headsPaid({ grossPaise: 1_600_000 + 6_666, pfWagesPaise: 1_000_000, arrearsExtraPaise: 6_666 })).toEqual(
			{ paise: 1_600_000, pfWagesPaise: 1_000_000 },
		);
		// An edited payslip keeps both parts of the arrears in its gross.
		expect(keptLinesOf({ arrearsPaise: 200_000, arrearsExtraPaise: 6_666 }, undefined).arrearsPaise).toBe(206_666);
	});

	it('is the gross and PF wages themselves for a month paid on its heads alone', () => {
		expect(headsPaid({ grossPaise: 1_600_000, pfWagesPaise: 1_000_000 })).toEqual({
			paise: 1_600_000,
			pfWagesPaise: 1_000_000,
		});
	});
});

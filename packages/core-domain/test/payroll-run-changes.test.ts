import type { PayrollRow, PayrollRowCommission, PayrollRun } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	PAYROLL_RULES_2026,
	PAYROLL_SCHEMES_2026,
	payrollRunChanges,
	type PayrollRulesUsed,
	PF_CEILING_SEPT_2026,
	SALES_COMMISSION_COUNTS_2026,
} from '../src/index';

/** Whether a draft still says what it would say if it were prepared now, figure by figure. */

const at = '2026-12-01T06:00:00.000Z';
const row = (id: string, over: Partial<PayrollRow> = {}): PayrollRow => ({
	employeeId: id,
	name: id,
	locationId: 'loc_bar',
	paidDays: 30,
	grossPaise: 32_000_00,
	pfWagesPaise: 16_000_00,
	pfEmployeePaise: 1_800_00,
	pfEmployerPaise: 1_800_00,
	epsPaise: 1_250_00,
	esiEmployeePaise: 0,
	esiEmployerPaise: 0,
	ptPaise: 150_00,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 30_050_00,
	...over,
});
const run = (rows: PayrollRow[], over: Partial<PayrollRun> = {}): PayrollRun => ({
	id: 'pay_nov',
	month: '2026-11',
	status: 'draft',
	rows,
	rulesFrom: '2026-04-01',
	voucherId: null,
	payVoucherId: null,
	approvedBy: null,
	approvedAt: null,
	createdAt: at,
	updatedAt: at,
	version: 0,
	...over,
});
const commission = (over: Partial<PayrollRowCommission> = {}): PayrollRowCommission => ({
	earnedPaise: 0,
	duePaise: 0,
	takenBackPaise: 0,
	deductionPaise: 0,
	carriedPaise: 0,
	writtenOffPaise: 0,
	entries: [],
	takeBacks: [],
	onHold: [],
	finalSettlement: false,
	counts: SALES_COMMISSION_COUNTS_2026,
	pfWagesPaise: 0,
	...over,
});

const APRIL: PayrollRulesUsed = { pay: PAYROLL_RULES_2026, schemes: PAYROLL_SCHEMES_2026 };
const { from, pfWageCapPaise, epsCapPaise } = PF_CEILING_SEPT_2026;
/** The version of 17 September 2026: the same figures with the new PF ceiling. */
const SEPTEMBER: PayrollRulesUsed = {
	pay: { ...PAYROLL_RULES_2026, from, pfWageCapPaise, epsCapPaise },
	schemes: { ...PAYROLL_SCHEMES_2026, from },
};
const changes = (kept: PayrollRun, now: PayrollRun, rules = { kept: APRIL, now: APRIL }) =>
	payrollRunChanges(kept, now, rules);

describe('a draft compared with what it would say now', () => {
	it.each<[string, Partial<PayrollRow>, Partial<PayrollRow>]>([
		['the same run', {}, {}],
		['a figure not kept and the same figure as nothing', { lwfEmployeePaise: 0, checks: [] }, {}],
		[
			'the same list in another order',
			{
				arrearsFor: [
					{ month: '2026-09', paise: 1 },
					{ month: '2026-10', paise: 2 },
				],
			},
			{
				arrearsFor: [
					{ month: '2026-10', paise: 2 },
					{ month: '2026-09', paise: 1 },
				],
			},
		],
		[
			'commission put on hold by a sale made since',
			{ commission: commission({ onHold: [{ month: '2026-12', paise: 100_00 }] }) },
			{ commission: commission({ onHold: [{ month: '2026-12', paise: 900_00 }] }) },
		],
		[
			'the first commission put on hold since',
			{},
			{ commission: commission({ onHold: [{ month: '2026-12', paise: 1 }] }) },
		],
	])('says nothing for %s', (_, kept, now) => {
		expect(changes(run([row('a', kept)]), run([row('a', now)]))).toBeNull();
	});

	it.each<[string, Partial<PayrollRow>]>([
		['days paid', { paidDays: 10, grossPaise: 10_667_00, netPaise: 9_000_00 }],
		['the TDS alone', { tdsPaise: 500_00, netPaise: 29_550_00 }],
		['an advance', { advancePaise: 1_000_00, netPaise: 29_050_00 }],
		['the company’s own cost only', { esiEmployerPaise: 683_00 }],
		['the shop the pay is booked at', { locationId: 'loc_shop' }],
		['the State', { stateCode: '27' }],
		['the head the pay is under', { headsPaise: { basic: 32_000_00 } }],
		['commission due', { commission: commission({ duePaise: 100_00, earnedPaise: 100_00 }) }],
		['a take-back', { commission: commission({ takeBacks: [{ entryId: 'e1', paise: 5_00, deducted: true }] }) }],
	])('names the person for %s', (_, now) => {
		const fresh = row('a', now);
		expect(changes(run([row('a'), row('b')]), run([fresh, row('b')]))).toEqual([
			{ employeeId: 'a', name: 'a', netPaise: 30_050_00, netNowPaise: fresh.netPaise },
		]);
	});

	it('names someone on only one of the two, and no one when only the run’s own figures differ', () => {
		expect(changes(run([row('gone'), row('b')]), run([row('b'), row('new')]))).toEqual([
			{ employeeId: 'gone', name: 'gone', netPaise: 30_050_00, netNowPaise: null },
			{ employeeId: 'new', name: 'new', netPaise: null, netNowPaise: 30_050_00 },
		]);
		const kept = run([row('a')], { edliPaise: 75_00, statesMissing: [] });
		expect(changes(kept, run([row('a')], { edliPaise: 75_00 }))).toBeNull();
		expect(changes(kept, run([row('a')], { edliPaise: 90_00 }))).toEqual([]);
		expect(changes(kept, run([row('a')], { edliPaise: 75_00, paidBeyondEmployment: ['a'] }))).toEqual([]);
	});
});

describe('what never counts as a change', () => {
	it('is what the year’s tax was worked from, and an empty object beside none', () => {
		const tax = (input: object, over: object = {}) => ({ tax: { yearPaise: 1_200_00, input, ...over } }) as never;
		const kept = run([row('a', tax({ salary: 1 }))]);
		expect(changes(kept, run([row('a', tax({ salary: 2 }, { reliefs: {} }))]))).toBeNull();
		const more = run([row('a', { tax: { yearPaise: 1_300_00, input: { salary: 1 } } as never })]);
		expect(changes(kept, more)?.map((change) => change.employeeId)).toEqual(['a']);
	});
});

describe('a draft made before the PF ceiling of 17 September 2026 was in the rules', () => {
	const since = { kept: APRIL, now: SEPTEMBER };
	const newer = { rulesFrom: from, schemesFrom: from };
	const older = { rulesFrom: '2026-04-01', schemesFrom: '2026-04-01' };
	const pf = (wages: number, share: number, pension: number, base?: number): Partial<PayrollRow> => ({
		pfWagesPaise: wages,
		pfEmployeePaise: share,
		pfEmployerPaise: share,
		epsPaise: pension,
		...(base === undefined ? {} : { pfBasePaise: base }),
	});

	it('stays as it is when nobody’s PF wages pass the old ceiling, or no PF is taken', () => {
		const kept = run([row('a', pf(10_000_00, 1_200_00, 833_00)), row('off', pf(40_000_00, 0, 0))], older);
		const now = run(
			[row('a', pf(10_000_00, 1_200_00, 833_00, 10_000_00)), row('off', pf(40_000_00, 0, 0, 0))],
			newer,
		);
		expect(changes(kept, now, since)).toBeNull();
	});

	it('of a month before the new ceiling stays as it is for everybody, above the old ceiling too', () => {
		const kept = run([row('a', pf(40_000_00, 1_800_00, 1_250_00))], older);
		const now = run([row('a', pf(40_000_00, 1_800_00, 1_250_00, 15_000_00))], older);
		expect(changes(kept, now)).toBeNull();
	});

	it('names only the person whose PF would differ', () => {
		const kept = run(
			[row('a', pf(10_000_00, 1_200_00, 833_00)), row('b', pf(20_000_00, 1_800_00, 1_250_00))],
			older,
		);
		const now = run(
			[
				row('a', pf(10_000_00, 1_200_00, 833_00, 10_000_00)),
				row('b', { ...pf(20_000_00, 2_400_00, 1_666_00, 20_000_00), netPaise: 29_450_00 }),
			],
			newer,
		);
		expect(changes(kept, now, since)).toEqual([
			{ employeeId: 'b', name: 'b', netPaise: 30_050_00, netNowPaise: 29_450_00 },
		]);
	});

	it('reads an edited payslip’s own rules the same way, also one that kept no PF wages', () => {
		const slip = (over: object) =>
			({
				headsPaise: { basic: 20_000_00 },
				grossPaise: 32_000_00,
				pfEmployeePaise: 1_800_00,
				pfEmployerPaise: 1_800_00,
				esiEmployeePaise: 0,
				esiEmployerPaise: 0,
				ptPaise: 150_00,
				tdsPaise: 0,
				advancePaise: 0,
				netPaise: 30_050_00,
				...over,
			}) as NonNullable<PayrollRow['byRules']>;
		const edited = (byRules: NonNullable<PayrollRow['byRules']>, base?: number) =>
			run([row('a', { ...pf(20_000_00, 1_800_00, 1_250_00, base), byRules })]);
		const wages = { pfWagesPaise: 20_000_00 };
		expect(changes(edited(slip(wages)), edited(slip({ ...wages, pfBasePaise: 15_000_00 }), 15_000_00))).toBeNull();
		expect(changes(edited(slip({})), edited(slip({}), 15_000_00))).toBeNull();
	});

	it('is still out of date when the newer version changes anything else', () => {
		const kept = run([row('a')], older);
		const now = run([row('a', { pfBasePaise: 15_000_00 })], newer);
		const withPay = (over: object) => ({ kept: APRIL, now: { ...SEPTEMBER, pay: { ...SEPTEMBER.pay, ...over } } });
		expect(changes(kept, now, since)).toBeNull();
		expect(changes(kept, now, withPay({ maxDeductionPct: 40 }))).toEqual([]);
		expect(
			changes(kept, now, { kept: APRIL, now: { ...SEPTEMBER, schemes: { ...SEPTEMBER.schemes, pfDueDay: 16 } } }),
		).toEqual([]);
	});
});

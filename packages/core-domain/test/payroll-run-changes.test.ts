import type { PayrollRow, PayrollRowCommission, PayrollRun } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { payrollRunChanges, SALES_COMMISSION_COUNTS_2026 } from '../src/index';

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
		expect(payrollRunChanges(run([row('a', kept)]), run([row('a', now)]))).toBeNull();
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
		expect(payrollRunChanges(run([row('a'), row('b')]), run([fresh, row('b')]))).toEqual([
			{ employeeId: 'a', name: 'a', netPaise: 30_050_00, netNowPaise: fresh.netPaise },
		]);
	});

	it('names someone on only one of the two, and no one when only the run’s own figures differ', () => {
		expect(payrollRunChanges(run([row('gone'), row('b')]), run([row('b'), row('new')]))).toEqual([
			{ employeeId: 'gone', name: 'gone', netPaise: 30_050_00, netNowPaise: null },
			{ employeeId: 'new', name: 'new', netPaise: null, netNowPaise: 30_050_00 },
		]);
		const kept = run([row('a')], { edliPaise: 75_00, statesMissing: [] });
		expect(payrollRunChanges(kept, run([row('a')], { edliPaise: 75_00 }))).toBeNull();
		expect(payrollRunChanges(kept, run([row('a')], { edliPaise: 90_00 }))).toEqual([]);
		expect(payrollRunChanges(kept, run([row('a')], { edliPaise: 75_00, paidBeyondEmployment: ['a'] }))).toEqual([]);
	});
});

describe('what never counts as a change', () => {
	it('is what the year’s tax was worked from, and an empty object beside none', () => {
		const tax = (input: object, over: object = {}) => ({ tax: { yearPaise: 1_200_00, input, ...over } }) as never;
		const kept = run([row('a', tax({ salary: 1 }))]);
		expect(payrollRunChanges(kept, run([row('a', tax({ salary: 2 }, { reliefs: {} }))]))).toBeNull();
		const more = run([row('a', { tax: { yearPaise: 1_300_00, input: { salary: 1 } } as never })]);
		expect(payrollRunChanges(kept, more)?.map((change) => change.employeeId)).toEqual(['a']);
	});
});

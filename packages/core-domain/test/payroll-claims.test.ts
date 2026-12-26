import type { ExpenseClaim } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { claimsForMonth } from '../src/payroll/claims';
import { advanceFromPay, advanceAskedElsewhere } from '../src/payroll/payroll-statutory';

/** What a month's payroll pays back and recovers, beside the runs that already hold some of it. */

const claim = (id: string, over: Partial<ExpenseClaim> = {}): ExpenseClaim =>
	({
		id,
		number: `EC/${id}`,
		employeeId: 'emp_1',
		headName: 'Travel',
		locationId: 'loc_1',
		amountPaise: 45_050,
		payrollMonth: '2026-11',
		payrollRunId: null,
		...over,
	}) as ExpenseClaim;

describe('staff claims a month’s run pays back', () => {
	const ids = (waiting: ExpenseClaim[], runs: Parameters<typeof claimsForMonth>[3] = []) =>
		claimsForMonth('emp_1', '2026-12', waiting, runs).map((one) => one.claimId);

	it('takes the person’s claims approved for that month or an earlier one, with the head and place that owe them', () => {
		expect(claimsForMonth('emp_1', '2026-12', [claim('c1')], [])).toEqual([
			{ claimId: 'c1', number: 'EC/c1', headName: 'Travel', locationId: 'loc_1', paise: 45_050 },
		]);
		expect(ids([claim('c1', { payrollMonth: '2026-12' }), claim('c2', { payrollMonth: '2027-01' })])).toEqual([
			'c1',
		]);
	});

	it('leaves another person’s, one paid outside payroll, and one a run has taken', () => {
		expect(
			ids([
				claim('c1', { employeeId: 'emp_2' }),
				claim('c2', { payrollMonth: null }),
				claim('c3', { payrollRunId: 'run_9' }),
			]),
		).toEqual([]);
	});

	it('leaves a claim an earlier month’s draft holds, and takes one held only by this month’s or a finished run', () => {
		const rows = (claimId: string) => [{ claims: [{ claimId }] }, {}];
		expect(
			ids(
				[claim('c1'), claim('c2'), claim('c3')],
				[
					{ month: '2026-11', status: 'draft', rows: rows('c1') },
					{ month: '2026-12', status: 'draft', rows: rows('c2') },
					{ month: '2026-10', status: 'paid', rows: rows('c3') },
				],
			),
		).toEqual(['c2', 'c3']);
	});
});

describe('what a payroll recovers of an advance', () => {
	it('is all that is due less the part to be repaid in cash, never less than nothing', () => {
		expect(advanceFromPay({ advanceDueINR: 5_000.5 })).toBe(500_050);
		expect(advanceFromPay({ advanceDueINR: 5_000, repayInCashINR: 2_000 })).toBe(300_000);
		expect(advanceFromPay({ advanceDueINR: 1_000, repayInCashINR: 2_000 })).toBe(0);
	});

	it('counts what other runs hold: approved ones, and earlier months’ drafts', () => {
		const rows = [
			{ employeeId: 'emp_1', advancePaise: 100 },
			{ employeeId: 'emp_2', advancePaise: 7 },
		];
		const runs = [
			{ month: '2026-12', status: 'approved' as const, rows },
			{ month: '2026-11', status: 'draft' as const, rows },
			{ month: '2027-01', status: 'draft' as const, rows },
			{ month: '2027-01', status: 'approved' as const, rows },
			{ month: '2026-10', status: 'paid' as const, rows },
		];
		expect(advanceAskedElsewhere('emp_1', '2026-12', runs)).toBe(200);
	});
});

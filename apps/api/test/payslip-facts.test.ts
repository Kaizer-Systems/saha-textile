import type { PayslipFacts } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { factsOf, factsOnPayslip, factsWhenPaid, salaryOfMonth, workplaceOf } from '../src/documents/payslip-facts';
import { person } from './payroll-desk';

/** What a payslip says of a person beside its figures: kept with the run, so an old payslip says what was paid. */

const heads = (basic: number) => ({ basic, da: 0, hra: 0, conveyance: 0, special: 0, other: 0 });
const RAISED = person('emp_meera', {
	designation: 'Store manager',
	department: 'Sarees',
	bankAccount: '5010-0012-3456-78',
	ifsc: 'HDFC0000123',
	leftOn: '2026-12-10',
	structure: heads(20_000),
	salaryHistory: [
		{ from: '2025-04-01', structure: heads(15_000.5) },
		{ from: '2026-12-01', structure: heads(20_000) },
	] as never,
});
const KEPT: PayslipFacts = {
	ratesPaise: heads(15_000_50),
	designation: 'Sales associate',
	department: 'Cotton',
	workplace: 'Barasat warehouse',
	leftOn: null,
};
/** What a run approved before the workplace's name and the leaving date were kept holds. */
const { workplace: _place, leftOn: _left, ...KEPT_BEFORE } = KEPT;
const PAID_TO = { account: 'XXXXXXXXXX5678', ifsc: 'HDFC0000123' };

describe('what a payslip says of the person', () => {
	it('is the salary of its own month, before and after a raise, or the only one there is', () => {
		expect(salaryOfMonth(RAISED, '2026-11').basic).toBe(15_000_50);
		expect(salaryOfMonth(RAISED, '2026-12').basic).toBe(20_000_00);
		expect(salaryOfMonth(person('emp_new', { structure: heads(9_000) }), '2026-11').basic).toBe(9_000_00);
	});

	it('is kept at the approval without an account, and at the payment with the last four digits of it', () => {
		const approved = factsOf(RAISED, '2026-11', 'Barasat');
		expect(approved).toEqual({
			ratesPaise: heads(15_000_50),
			designation: 'Store manager',
			department: 'Sarees',
			workplace: 'Barasat',
			// She leaves in December: that is not November's.
			leftOn: null,
		});
		expect(factsOf(RAISED, '2026-12', 'Barasat').leftOn).toBe('2026-12-10');
		expect(factsOf({ ...RAISED, leftOn: null }, '2026-12', 'Barasat').leftOn).toBeNull();
		// A new post between the approval and the payment: the approved month keeps the one it had.
		expect(factsWhenPaid({ onPayslip: KEPT }, RAISED, '2026-11', 'Barasat')).toEqual({ ...KEPT, paidTo: PAID_TO });
		// Approved before the last two were kept: they are kept from the payment on.
		expect(factsWhenPaid({ onPayslip: KEPT_BEFORE }, RAISED, '2026-11', 'Barasat')).toEqual({
			...KEPT,
			workplace: 'Barasat',
			paidTo: PAID_TO,
		});
		// Approved before anything was kept.
		expect(factsWhenPaid({}, RAISED, '2026-11', 'Barasat')).toEqual({ ...approved, paidTo: PAID_TO });
		const account = (bankAccount: string) =>
			factsWhenPaid({}, { ...RAISED, bankAccount }, '2026-11', 'Barasat').paidTo?.account;
		expect([account(''), account('123')]).toEqual([undefined, '123']);
	});

	it('is printed as the run kept it, and from the person’s record where it kept nothing', () => {
		const paid = { ...KEPT, paidTo: { account: 'XXXX4821', ifsc: 'SBIN0000001' } };
		const shown = (onPayslip: PayslipFacts | undefined, e: typeof RAISED | null) =>
			factsOnPayslip(onPayslip ? { onPayslip } : {}, e, '2026-11', 'New Barasat');
		expect([shown(paid, RAISED), shown(paid, null)]).toEqual([paid, paid]);
		expect(shown({ ...KEPT, paidTo: null }, RAISED).paidTo).toBeNull();
		// Approved and not paid yet: the account on the record is the one it will go to.
		expect(shown(KEPT, RAISED)).toEqual({ ...KEPT, paidTo: PAID_TO });
		// From before the place and the leaving date were kept, or anything at all: today's, as it printed then.
		const today = { workplace: 'New Barasat', leftOn: '2026-12-10', paidTo: PAID_TO };
		expect(shown(KEPT_BEFORE, RAISED)).toEqual({ ...KEPT, ...today });
		expect(shown(undefined, RAISED)).toEqual({ ...factsOf(RAISED, '2026-11', ''), ...today });
		expect(shown(undefined, null)).toEqual({
			ratesPaise: {},
			designation: '',
			department: '',
			workplace: 'New Barasat',
			leftOn: null,
			paidTo: null,
		});
	});

	it('names the workplace as it was called on the month’s last day, as known when the run is approved', () => {
		const at = { name: 'New Barasat', recordedBy: null, reason: null } as const;
		const row = (name: string, from: string | null, recordedAt: string, kind: 'first' | 'day' | 'slip') => ({
			...at,
			id: `row_${from}_${kind}`,
			name,
			from,
			recordedAt,
			kind,
		});
		const places = [
			row('Barasat', null, '2026-04-01T00:00:00.000Z', 'first'),
			row('New Barasat', '2026-12-01', '2026-11-20T00:00:00.000Z', 'day'),
			row('Barasat warehouse', null, '2026-12-05T00:00:00.000Z', 'slip'),
		] as never;
		const called = (month: string, now: string) =>
			workplaceOf({ name: 'New Barasat', places }, month, new Date(now));
		expect(called('2026-11', '2026-12-03T06:00:00.000Z')).toBe('Barasat');
		// A wrong spelling put right before the approval is right on the payslip.
		expect(called('2026-11', '2026-12-06T06:00:00.000Z')).toBe('Barasat warehouse');
		expect(called('2026-12', '2027-01-02T06:00:00.000Z')).toBe('New Barasat');
		expect(workplaceOf({ name: 'Gariahat' }, '2026-11', new Date())).toBe('Gariahat');
	});
});

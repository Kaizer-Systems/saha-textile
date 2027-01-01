import type { PayslipFacts } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { factsOf, factsOnPayslip, factsWhenPaid, salaryOfMonth } from '../src/documents/payslip-facts';
import { person } from './payroll-desk';

/** What a payslip says of a person beside its figures: kept with the run, so an old payslip says what was paid. */

const heads = (basic: number) => ({ basic, da: 0, hra: 0, conveyance: 0, special: 0, other: 0 });
const RAISED = person('emp_meera', {
	designation: 'Store manager',
	department: 'Sarees',
	bankAccount: '5010-0012-3456-78',
	ifsc: 'HDFC0000123',
	structure: heads(20_000),
	salaryHistory: [
		{ from: '2025-04-01', structure: heads(15_000.5) },
		{ from: '2026-12-01', structure: heads(20_000) },
	] as never,
});
const KEPT: PayslipFacts = { ratesPaise: heads(15_000_50), designation: 'Sales associate', department: 'Cotton' };
const PAID_TO = { account: 'XXXXXXXXXX5678', ifsc: 'HDFC0000123' };

describe('what a payslip says of the person', () => {
	it('is the salary of its own month, before and after a raise, or the only one there is', () => {
		expect(salaryOfMonth(RAISED, '2026-11').basic).toBe(15_000_50);
		expect(salaryOfMonth(RAISED, '2026-12').basic).toBe(20_000_00);
		expect(salaryOfMonth(person('emp_new', { structure: heads(9_000) }), '2026-11').basic).toBe(9_000_00);
	});

	it('is kept at the approval without an account, and at the payment with the last four digits of it', () => {
		const approved = factsOf(RAISED, '2026-11');
		expect(approved).toEqual({
			ratesPaise: heads(15_000_50),
			designation: 'Store manager',
			department: 'Sarees',
		});
		// A new post between the approval and the payment: the approved month keeps the one it had.
		expect(factsWhenPaid({ onPayslip: KEPT }, RAISED, '2026-11')).toEqual({ ...KEPT, paidTo: PAID_TO });
		// Approved before anything was kept.
		expect(factsWhenPaid({}, RAISED, '2026-11')).toEqual({ ...approved, paidTo: PAID_TO });
		expect(factsWhenPaid({}, { ...RAISED, bankAccount: '' }, '2026-11').paidTo).toBeNull();
		expect(factsWhenPaid({}, { ...RAISED, bankAccount: '123' }, '2026-11').paidTo?.account).toBe('123');
	});

	it('is printed as the run kept it, and from the person’s record where it kept nothing', () => {
		const paid = { ...KEPT, paidTo: { account: 'XXXX4821', ifsc: 'SBIN0000001' } };
		expect(factsOnPayslip({ onPayslip: paid }, RAISED, '2026-11')).toEqual(paid);
		expect(factsOnPayslip({ onPayslip: paid }, null, '2026-11')).toEqual(paid);
		expect(factsOnPayslip({ onPayslip: { ...KEPT, paidTo: null } }, RAISED, '2026-11').paidTo).toBeNull();
		// Approved and not paid yet: the account on the record is the one it will go to.
		expect(factsOnPayslip({ onPayslip: KEPT }, RAISED, '2026-11')).toEqual({ ...KEPT, paidTo: PAID_TO });
		expect(factsOnPayslip({}, RAISED, '2026-11')).toEqual({ ...factsOf(RAISED, '2026-11'), paidTo: PAID_TO });
		expect(factsOnPayslip({}, null, '2026-11')).toEqual({
			ratesPaise: {},
			designation: '',
			department: '',
			paidTo: null,
		});
	});
});

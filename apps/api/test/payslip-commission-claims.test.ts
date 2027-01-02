import type { PayrollRow, PayrollRun } from '@saha-textile/contracts';
import { SALES_COMMISSION_COUNTS_2026 } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';

/** What a payslip says of the month's Sales commission and of staff claims paid back with the salary. */

const COMMISSION = {
	earnedPaise: 1_200_00,
	duePaise: 1_500_00,
	takenBackPaise: 300_00,
	deductionPaise: 0,
	carriedPaise: 0,
	writtenOffPaise: 0,
	entries: [{ entryId: 'cme_1', paise: 1_500_00 }],
	takeBacks: [{ entryId: 'cme_9', paise: 300_00, deducted: false }],
	onHold: [{ month: '2026-12', paise: 900_00 }],
	finalSettlement: false,
	counts: SALES_COMMISSION_COUNTS_2026,
	pfWagesPaise: 0,
};
const row = (over: Partial<PayrollRow> = {}): PayrollRow => ({
	employeeId: 'emp_asha',
	name: 'Asha',
	locationId: 'loc_bar',
	paidDays: 30,
	grossPaise: 21_200_00,
	pfWagesPaise: 0,
	pfEmployeePaise: 0,
	pfEmployerPaise: 0,
	epsPaise: 0,
	esiEmployeePaise: 0,
	esiEmployerPaise: 0,
	ptPaise: 0,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 21_200_00,
	headsPaise: { basic: 20_000_00 },
	...over,
});
const SALES = {
	saleDays: ['2026-10-05'],
	waitDays: [30],
	takenBackPaise: 300_00,
	takenBackFor: { returns: 1, salesmanChanges: 0 },
};

function build(rows: PayrollRow[], commission: object | null) {
	const run = { month: '2026-11', status: 'posted', rows, rulesFrom: '2026-04-01' } as unknown as PayrollRun;
	return new PayrollReturnsService(
		{ list: async () => [run], get: async () => run } as never,
		{ list: async () => [] } as never,
		{} as never,
		{ get: async () => null } as never,
		{
			forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
			usedBy: async () => rulesOf(BUILT_IN_PAYROLL_RULES),
		} as never,
		{} as never,
		{ shownOf: async () => ({ legalName: 'K.R. Marketing', tradeName: 'Saha Textile' }) } as never,
		null,
		null,
		commission as never,
	);
}

describe('a payslip with Sales commission', () => {
	it('shows what was earned, what is held for later, the sales behind it and how the rules count it', async () => {
		const salesBehind = vi.fn(async () => SALES);
		const slip = await build([row({ commission: COMMISSION as never })], { salesBehind }).payslip(
			'2026-11',
			'emp_asha',
		);
		expect(slip.otherEarnings).toEqual([{ key: 'sales_commission', name: 'Sales commission', paise: 1_200_00 }]);
		expect(slip).toMatchObject({
			commissionOnHold: [{ month: '2026-12', paise: 900_00 }],
			commissionSales: SALES,
			commissionCounts: SALES_COMMISSION_COUNTS_2026,
		});
		expect(salesBehind).toHaveBeenCalledWith('emp_asha', COMMISSION);
	});

	it('says only what there is: nothing earned, held or sold, or no commission at all', async () => {
		const salesBehind = vi.fn(async () => SALES);
		const waiting = { ...COMMISSION, earnedPaise: 0, entries: [], onHold: [] };
		const quiet = await build([row({ commission: waiting as never })], { salesBehind }).payslip(
			'2026-11',
			'emp_asha',
		);
		expect(quiet.otherEarnings).toEqual([]);
		expect(quiet).not.toHaveProperty('commissionOnHold');
		expect(quiet).not.toHaveProperty('commissionSales');
		expect(quiet).toHaveProperty('commissionCounts');
		const plain = await build([row()], { salesBehind }).payslip('2026-11', 'emp_asha');
		expect(plain).not.toHaveProperty('commissionCounts');
		expect(salesBehind).not.toHaveBeenCalled();
	});
});

describe('a payslip with staff claims paid back', () => {
	it('names each by its head and number, beside the wages', async () => {
		const claims = [
			{ claimId: 'clm_1', number: 'EXP/26-27/000004', headName: 'Travel', locationId: 'loc_bar', paise: 450_00 },
			{ claimId: 'clm_2', number: 'EXP/26-27/000007', headName: 'Courier', locationId: 'loc_bar', paise: 80_00 },
		];
		const slip = await build([row({ claims, netPaise: 21_730_00 })], null).payslip('2026-11', 'emp_asha');
		expect(slip.reimbursements).toEqual([
			{ name: 'Travel · EXP/26-27/000004', paise: 450_00 },
			{ name: 'Courier · EXP/26-27/000007', paise: 80_00 },
		]);
		expect(slip.netPaise).toBe(21_730_00);
		expect(slip.grossPaise).toBe(21_200_00);
	});
});

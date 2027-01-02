import { Reflector } from '@nestjs/core';
import type { AdminUser, Employee, PayrollRow, PayrollRulesVersion } from '@saha-textile/contracts';
import { PayslipEditsInput } from '@saha-textile/contracts';
import { SALES_COMMISSION_COUNTS_2026 } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { EmployeeLoginsController, EmployeeLoginsService } from '../src/payroll/employee-logins';
import { cashPaymentsOf } from '../src/payroll/money-ledger';
import { BUILT_IN_PAYROLL_RULES, PayrollRulesService, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollController } from '../src/payroll/payroll.controller';
import { applyEdits, byRulesOf } from '../src/payroll/payslip-edits';
import { inSteps } from './steps';

/**
 * Payroll's smaller promises: which logins an employee can be linked to, cash refused where its checks are missing,
 * rule versions saved before Sales commission was an earning, professional tax on a payslip with commission, and the
 * way back from a posted month.
 */

describe('the logins an employee can be linked to', () => {
	const user = (id: string, over: Partial<AdminUser> = {}) =>
		({ id, displayName: `Person ${id}`, email: `${id}@shop.test`, status: 'active', ...over }) as AdminUser;
	const PAGES: AdminUser[][] = [
		[user('u_bina', { displayName: 'Bina Roy' }), user('u_anil', { displayName: 'Anil Das', status: 'disabled' })],
		[user('u_quiet', { displayName: undefined, email: null, username: null })],
	];
	const build = () => {
		const list = vi.fn(async ({ page }: { page: number; pageSize: number }) => ({
			items: PAGES[page - 1] ?? [],
			meta: { hasNext: page < PAGES.length },
		}));
		const holdersOf = vi.fn(async (_code: string) => [{ userId: 'u_bina' }]);
		const people = [
			{ id: 'emp_1', name: 'Bina Roy (shop)', userId: 'u_bina' },
			{ id: 'emp_2', name: 'Nobody’s login', userId: null },
		] as Employee[];
		return {
			list,
			holdersOf,
			service: new EmployeeLoginsService(
				{ list } as never,
				{ list: async () => people } as never,
				{ holdersOf } as never,
			),
		};
	};

	it('lists every account by name, page after page, with who marks attendance and whom each is linked to', async () => {
		const { service, list, holdersOf } = build();
		expect(await service.choices()).toEqual([
			{
				userId: 'u_anil',
				name: 'Anil Das',
				email: 'u_anil@shop.test',
				active: false,
				marksAttendance: false,
				employeeId: null,
				employeeName: null,
			},
			{
				userId: 'u_bina',
				name: 'Bina Roy',
				email: 'u_bina@shop.test',
				active: true,
				marksAttendance: true,
				employeeId: 'emp_1',
				employeeName: 'Bina Roy (shop)',
			},
			// An account with no name, email or username is named by its id.
			{
				userId: 'u_quiet',
				name: 'u_quiet',
				email: '',
				active: true,
				marksAttendance: false,
				employeeId: null,
				employeeName: null,
			},
		]);
		expect(list.mock.calls.map(([query]) => query.page)).toEqual([1, 2]);
		expect(holdersOf).toHaveBeenCalledWith('attendance.use');
	});

	it('is read by someone who may edit payroll', async () => {
		const { service } = build();
		expect(await new EmployeeLoginsController(service).choices()).toHaveLength(3);
		expect(new Reflector().get(PERMISSIONS_KEY, EmployeeLoginsController.prototype.choices)).toEqual([
			'payroll.edit',
		]);
	});
});

describe('money paid in cash', () => {
	it('is refused where the cash checks are not there, never paid unchecked', () => {
		const refused = (() => {
			try {
				return cashPaymentsOf(null);
			} catch (error) {
				return error as { status: number; response: { message: string } };
			}
		})();
		expect(refused).toMatchObject({ status: 400, response: { message: 'cash_payments_unavailable' } });
		const checks = { leaves: vi.fn() };
		expect(cashPaymentsOf(checks as never)).toBe(checks);
	});
});

describe('a rules version saved before Sales commission was an earning', () => {
	it('counts it by the built-in reading, and one that says how keeps its own', async () => {
		const { earnings: _earnings, ...older } = BUILT_IN_PAYROLL_RULES;
		expect(rulesOf(older as typeof BUILT_IN_PAYROLL_RULES).earnings).toEqual({
			salesCommission: SALES_COMMISSION_COUNTS_2026,
		});
		const own = { salesCommission: { ...SALES_COMMISSION_COUNTS_2026, bonusWages: true } };
		expect(rulesOf({ ...BUILT_IN_PAYROLL_RULES, earnings: own }).earnings).toEqual(own);
		const stored = [
			{ ...older, id: 'prs_old', from: '2026-10-01', builtIn: false },
			{ ...older, id: 'prs_own', from: '2026-11-01', builtIn: false, earnings: own },
		] as PayrollRulesVersion[];
		const service = new PayrollRulesService(
			{ list: async () => stored } as never,
			{ list: async () => [] } as never,
			{ append: async () => undefined } as never,
			inSteps,
			null,
			null,
			null,
			null,
			{ limitOn: async () => 2_500, ruleSetEntries: async () => [] } as never,
		);
		const listed = await service.list();
		expect(listed.map((v) => [v.id, v.earnings?.salesCommission.bonusWages])).toEqual([
			['prs_built_in', SALES_COMMISSION_COUNTS_2026.bonusWages],
			['prs_built_in_2026-09-17', SALES_COMMISSION_COUNTS_2026.bonusWages],
			['prs_old', SALES_COMMISSION_COUNTS_2026.bonusWages],
			['prs_own', true],
		]);
	});
});

describe('professional tax on an edited payslip with Sales commission', () => {
	const RULES = rulesOf(BUILT_IN_PAYROLL_RULES);
	const PERSON = { id: 'emp_1', ptState: '19', pfOn: false, esiOn: false, joinedOn: '2025-04-01' } as Employee;
	/** ₹20,000 of salary and ₹1,000 of commission; ₹77 is the tax the run kept, a figure no slab gives. */
	const row = (pt: boolean) =>
		({
			employeeId: 'emp_1',
			stateCode: '19',
			grossPaise: 21_000_00,
			pfWagesPaise: 0,
			pfEmployeePaise: 0,
			pfEmployerPaise: 0,
			epsPaise: 0,
			esiEmployeePaise: 0,
			esiEmployerPaise: 0,
			ptPaise: 77_00,
			tdsPaise: 0,
			advancePaise: 0,
			netPaise: 20_923_00,
			headsPaise: { basic: 20_000_00 },
			commission: {
				earnedPaise: 1_000_00,
				duePaise: 1_000_00,
				takenBackPaise: 0,
				deductionPaise: 0,
				counts: { ...SALES_COMMISSION_COUNTS_2026, pt },
			},
		}) as unknown as PayrollRow;
	const ctx = {
		e: PERSON,
		month: '2026-11',
		rules: RULES.pay,
		pfCeilings: [],
		stateRules: RULES.states[0] ?? null,
		off: new Set<never>(),
		incomeTax: RULES.incomeTax,
	};
	const edits = (over: Record<string, unknown>) => PayslipEditsInput.parse(over);

	it('stays the run’s while the salary is the rules’, whether the State’s tax counts the commission or not', () => {
		for (const pt of [true, false]) {
			const kept = applyEdits(
				row(pt),
				edits({ deductions: { advance: 100_00 }, reasons: { advance: 'x' } }),
				ctx,
			);
			expect([pt, kept.grossPaise, kept.ptPaise]).toEqual([pt, 21_000_00, 77_00]);
			expect(kept.byRules).toEqual(byRulesOf(row(pt)));
		}
	});

	it('is worked again from the State’s slabs once the salary changes', () => {
		const changed = applyEdits(row(false), edits({ heads: { basic: 9_000_00 }, reasons: { basic: 'x' } }), ctx);
		expect(changed.grossPaise).toBe(10_000_00);
		expect(changed.ptPaise).not.toBe(77_00);
	});
});

describe('the way back from a posted month', () => {
	it('is handed to the service with the person, behind Post payroll', () => {
		const undoPosting = vi.fn(() => 'approved again');
		const body = { reason: 'Wrong day', on: null, version: 4 } as never;
		const who = { userId: 'adm_owner' } as never;
		expect(new PayrollController({ undoPosting } as never).undoPosting('2026-11', body, who)).toBe(
			'approved again',
		);
		expect(undoPosting).toHaveBeenCalledWith('2026-11', body, who);
		expect(new Reflector().get(PERMISSIONS_KEY, PayrollController.prototype.undoPosting)).toEqual(['payroll.post']);
	});
});

import { describe, expect, it } from 'vitest';

import { monthLabel, monthShortLabel, payrollRefusal, periodLabel, splitReturns } from './payroll-format';

describe('why a payroll step was refused', () => {
	const said = (message: string, params?: Record<string, string | number>) =>
		payrollRefusal(
			{ status: 400, error: { error: { issues: [{ path: 'request', code: message, message, params }] } } },
			(key, values) => `${key} ${JSON.stringify(values)}`,
			'en',
		);

	it('names the person, the amounts in rupees and the month', () => {
		expect(said('payroll_advance_over', { name: 'Priya', askedINR: 1200.5, dueINR: 1000 })).toBe(
			'payroll_problem_payroll_advance_over {"name":"Priya","askedINR":"₹1,200.50","dueINR":"₹1,000"}',
		);
		expect(said('employee_advance_in_run', { month: '2026-10', askedINR: 400 })).toBe(
			'payroll_problem_employee_advance_in_run {"month":"October 2026","askedINR":"₹400"}',
		);
		expect(said('payroll_wrong_step')).toBe('payroll_problem_payroll_wrong_step {}');
	});

	it('keeps the books’ own words for cash that is not there', () => {
		expect(said('cash_box_below_zero', { box: 'Counter', day: '2026-12-01', shortINR: 50 })).toMatch(
			/^cash_problem_cash_box_below_zero_by /,
		);
	});
});

describe('payroll’s months and returns in words', () => {
	it('names a month with its year, in the reader’s language', () => {
		expect(monthLabel('2026-11', 'en')).toBe('November 2026');
		expect(monthLabel('2026-11', 'bn')).toMatch(/2026$/);
		expect(monthLabel('2026-11', 'bn')).not.toContain('November');
	});

	it('shortens a month for a toolbar short of room (K2 A)', () => {
		expect(monthShortLabel('2026-11', 'en')).toBe('Nov 2026');
		expect(monthShortLabel('2026-11', 'bn')).toMatch(/^\S+ 2026$/);
		expect(monthShortLabel('2026-11', 'bn')).not.toContain('Nov');
	});

	it('gives a monthly return its month and a quarterly one its three months', () => {
		expect(periodLabel({ period: '2026-11', periodTo: '2026-11' }, 'en')).toBe('November 2026');
		expect(periodLabel({ period: '2026-10', periodTo: '2026-12' }, 'en')).toBe('October 2026 – December 2026');
	});

	it('splits returns into those still due and those filed, keeping their order', () => {
		const rows = [
			{ kind: 'pf', status: 'ready' },
			{ kind: 'esi', status: 'filed' },
			{ kind: 'pt', status: 'later' },
		] as never[];
		const { due, filed } = splitReturns(rows);
		expect(due.map((r: { kind: string }) => r.kind)).toEqual(['pf', 'pt']);
		expect(filed.map((r: { kind: string }) => r.kind)).toEqual(['esi']);
		expect(splitReturns([])).toEqual({ due: [], filed: [] });
	});
});

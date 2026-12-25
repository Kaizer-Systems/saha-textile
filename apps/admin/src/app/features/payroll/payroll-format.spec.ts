import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { monthLabel, monthShortLabel, payrollRefusal, periodLabel, splitReturns } from './payroll-format';

describe('why a payroll step was refused', () => {
	const said = (message: string, params?: Record<string, string | number>) =>
		payrollRefusal(
			{ status: 400, error: { error: { issues: [{ path: 'request', code: message, message, params }] } } },
			{
				translate: ((key: string, values: object) => `${key} ${JSON.stringify(values)}`) as never,
				getActiveLang: () => 'en',
			},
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

describe('a refusal is never a key on the screen', () => {
	for (const [lang, failed, locked, staff] of [
		['en', "That didn't go through. Try again.", 'That month is locked.', 'That month is closed for staff.'],
		['bn', 'হলো না। আবার চেষ্টা করুন।', 'ওই মাস লক করা।', 'ওই মাস'],
	] as const)
		it(`in the sentences of ${lang}.json`, () => {
			const words = JSON.parse(readFileSync(resolve(`public/assets/i18n/${lang}.json`), 'utf8')) as Record<
				string,
				string
			>;
			const transloco = {
				translate: ((key: string, values: Record<string, string> = {}) =>
					(words[key] ?? key).replace(/{{(\w+)}}/g, (_, name: string) => values[name] ?? '')) as never,
				getActiveLang: () => lang,
			};
			const said = (message: string, code = message) =>
				payrollRefusal({ error: { error: { issues: [{ path: ['request'], code, message }] } } }, transloco);
			// The books' own refusals: recording money paid over posts an entry in a month that may be locked.
			expect(said('voucher_problem:period_locked')).toBe(locked);
			expect(said('voucher_problem:period_closed_for_staff')).toContain(staff);
			// No words for it: a newer server's code, a problem of the books not named yet, a field check's own sentence.
			expect([
				said('payroll_new_rule'),
				said('voucher_problem:new_problem'),
				said('Too big: expected number to be <=31', 'paidDays'),
				payrollRefusal(new Error('offline'), transloco),
				payrollRefusal('failed', transloco),
			]).toEqual([failed, failed, failed, failed, failed]);
			// The code one row of several was refused with, and the column a machine's report lacks.
			expect(payrollRefusal('employee_changed', transloco)).toBe(words['payroll_problem_employee_changed']);
			expect(said('biometric_column_missing:Out Time')).toContain('Out Time');
		});
});

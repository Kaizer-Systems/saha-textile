import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { refusedStep, said as shipped } from '@core/accounts/refused-screen.testing';
import { setDateLanguage } from '@core/i18n/date-language';

import { monthLabel, monthShortLabel, payrollRefusal, periodLabel, savedMonth, splitReturns } from './payroll-format';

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

	it('names the year’s cap of the rule in force, whatever it is', () => {
		const words = (lang: 'en' | 'bn', capINR: number) =>
			payrollRefusal(refusedStep('pt_over_year_cap', { capINR }, 'pt_over_year_cap'), {
				translate: ((key: string, values: Record<string, string>) => shipped(lang, key, values)) as never,
				getActiveLang: () => lang,
			});
		expect([words('en', 2500), words('bn', 2500), words('en', 3000)]).toEqual([
			"A State's professional tax comes to more than ₹2,500 a year. Check its slabs.",
			'কোনো রাজ্যের বৃত্তি কর বছরে ₹2,500-এর বেশি হচ্ছে। তার স্ল্যাবগুলো দেখুন।',
			"A State's professional tax comes to more than ₹3,000 a year. Check its slabs.",
		]);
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

	it('names a month there isn’t, saved before it was refused, by its number', () => {
		const transloco = {
			getActiveLang: () => 'en',
			translate: (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params)}`,
		} as never;
		expect(savedMonth('2026-11', transloco)).toBe('November 2026');
		expect(savedMonth('2026-13', transloco)).toBe('old_days_month {"month":13,"year":"2026"}');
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

/** The three sentences below, as a person reads them. */
const DAYS = {
	en: [
		'Paid on 30 Nov 2027 is after today. Choose a day from 1 Nov 2026 to today, 1 Dec 2026.',
		"Paid on 31 Oct 2026 is before the return's month begins (1 Nov 2026). Choose a day from 1 Nov 2026 to today, 1 Dec 2026.",
		'Given on 31 Oct 2026 is before the person joined (1 Nov 2026). Choose a day from 1 Nov 2026 to today, 1 Dec 2026.',
	],
	bn: [
		'দেওয়ার তারিখ 30 নভেঃ 2027, যা আজকের পরে। 1 নভেঃ 2026 থেকে আজ, 1 ডিসেঃ 2026-এর মধ্যে একটি দিন বেছে নিন।',
		'দেওয়ার তারিখ 31 অক্টোঃ 2026, কিন্তু রিটার্নের মাস শুরু 1 নভেঃ 2026-এ। 1 নভেঃ 2026 থেকে আজ, 1 ডিসেঃ 2026-এর মধ্যে একটি দিন বেছে নিন।',
		'দেওয়ার তারিখ 31 অক্টোঃ 2026, কিন্তু কর্মী যোগ দিয়েছেন 1 নভেঃ 2026-এ। 1 নভেঃ 2026 থেকে আজ, 1 ডিসেঃ 2026-এর মধ্যে একটি দিন বেছে নিন।',
	],
};

describe('a refusal is never a key on the screen', () => {
	afterEach(() => setDateLanguage('en'));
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
			// A day the date rules refuse: the day sent, why, and the days that would have worked.
			const refused = (code: string, params: object) =>
				payrollRefusal(
					{ error: { error: { issues: [{ path: 'paidOn', code, message: '', params }] } } },
					transloco,
				);
			setDateLanguage(lang);
			const works = { first: '2026-11-01', last: '2026-12-01', today: '2026-12-01' };
			expect([
				refused('paid_in_future', {
					field: 'payroll.paidOn',
					sent: '2027-11-30',
					boundary: '2026-12-01',
					why: 'after_today',
					...works,
				}),
				refused('statutory_paid_before_period', {
					field: 'payroll.statutoryPaidOn',
					sent: '2026-10-31',
					boundary: '2026-11-01',
					why: 'before_event',
					event: 'returnStart',
					...works,
				}),
				refused('date_before_event', {
					field: 'payroll.advanceGivenOn',
					sent: '2026-10-31',
					boundary: '2026-11-01',
					event: 'joining',
					...works,
				}),
			]).toEqual(DAYS[lang]);
			// The code one row of several was refused with, and the column a machine's report lacks.
			expect(payrollRefusal('employee_changed', transloco)).toBe(words['payroll_problem_employee_changed']);
			expect(said('biometric_column_missing:Out Time')).toContain('Out Time');
		});
});

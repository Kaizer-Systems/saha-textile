import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DAY_REFUSED_SAID, dayRefused } from '@core/date-rules/day-refused.testing';

import { CASH_CODES, CASH_NAMED, cashProblem, cashProblemKey, cashRefusalKey } from './cash-refusal';

import type { TranslocoService } from '@jsverse/transloco';

const words = (lang: 'en' | 'bn') =>
	JSON.parse(readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8')) as Record<
		string,
		string
	>;

/** Each word as its own key. */
const transloco = { translate: ((key: string) => key) as TranslocoService['translate'] };

/** A refused request as the API answers it. */
const refusal = (code: string, message = code, params?: Record<string, string | number>) => ({
	error: { error: { issues: [{ code, message, ...(params ? { params } : {}) }] } },
});

describe('the words of a cash refusal', () => {
	it.each(['en', 'bn'] as const)('has a sentence for every code, in %s', (lang) => {
		const said = words(lang);
		const keys = [...[...CASH_CODES].map((code) => `cash_problem_${code}`), ...Object.values(CASH_NAMED)];
		expect(keys.filter((key) => !said[key])).toEqual([]);
	});

	it('keeps no cash sentence that no refusal can show', () => {
		const written = Object.keys(words('en')).filter((key) => key.startsWith('cash_problem_'));
		const shown = new Set([
			...[...CASH_CODES].map((code) => `cash_problem_${code}`),
			'cash_problem_cash_box_short_asked',
			'cash_problem_cash_box_below_zero',
			'cash_problem_cash_box_below_zero_by',
			'cash_problem_role',
		]);
		expect(written.filter((key) => !shown.has(key))).toEqual([]);
	});

	it('words a page that finds no cash box here', () => {
		expect(cashRefusalKey('cash_box_none_here')).toEqual({ key: 'cash_problem_cash_box_none_here', params: {} });
		expect(cashRefusalKey('petty_same_payment')).toEqual({ key: 'petty_same_title', params: {} });
		expect(cashRefusalKey('product_no_price')).toBeNull();
	});

	it('says what the box holds, and what was asked of it when that is known', () => {
		expect(cashRefusalKey('cash_box_short_by', { holdsINR: 1200, askedINR: 1500 })).toEqual({
			key: 'cash_problem_cash_box_short_asked',
			params: { holds: '₹1,200', asked: '₹1,500' },
		});
		expect(cashRefusalKey('cash_box_short_by', { holdsINR: 1200 })?.key).toBe('cash_problem_cash_box_short_by');
		expect(cashRefusalKey('cash_box_short_by')?.params['holds']).toBe('₹0');
	});

	it('takes the books’ own words, and those of a supplier’s bill already in the books', () => {
		expect(cashProblemKey('voucher_problem:period_locked').key).toBe('accounts_problem_period_locked');
		expect(cashProblemKey('payment_needs_a_cash_ledger').key).toBe('books_payment_needs_a_cash_ledger');
		expect(cashProblemKey('bill_seen_before:paper:expenseBill:EB/26-27/000012')).toEqual({
			key: 'bill_seen_paper_expenseBill',
			params: { number: 'EB/26-27/000012' },
		});
	});

	it('says which days work when it was the day that was refused', () => {
		const said = words('en');
		const translate = ((key: string, params: Record<string, string> = {}) =>
			(said[key] ?? key).replace(
				/{{(\w+)}}/g,
				(_all, name: string) => params[name] ?? '',
			)) as TranslocoService['translate'];
		expect(cashProblem(dayRefused('petty.billDate'), { translate })).toEqual({
			key: 'date_refused_said',
			params: { why: `${said['date_field_petty_billDate']} ${DAY_REFUSED_SAID.en}` },
		});
	});

	it('says it as every page does when somebody else saved first', () => {
		const older = { code: 'stale_revision', message: 'Someone else saved this first', path: ['expectedUpdatedAt'] };
		expect(cashProblem({ error: { error: { issues: [older] } } }, transloco)).toEqual({
			key: 'ship_err_stale_revision',
			params: {},
		});
	});

	it('reads the request: its code, the code beside a sentence, else what the API said', () => {
		expect(
			cashProblem(refusal('cash_box_below_zero', undefined, { box: 'Till', shortINR: 300 }), transloco),
		).toMatchObject({
			key: 'cash_problem_cash_box_below_zero_by',
			params: { box: 'Till', short: '₹300' },
		});
		expect(cashProblem(refusal('gst_rate_not_in_force', '18% is not a GST rate in force'), transloco).key).toBe(
			'cash_problem_gst_rate_not_in_force',
		);
		expect(cashProblem(refusal('too_small', 'Type an amount'), transloco)).toEqual({
			key: 'cash_failed',
			params: { code: 'Type an amount' },
		});
		expect(cashProblem(new Error('down'), transloco).key).toBe('something_went_wrong_please_try_again');
	});
});

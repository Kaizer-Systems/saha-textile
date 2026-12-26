import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { COUNTER_CODES, COUNTER_NAMED, counterProblemKey, counterRefusalKey } from './counter-refusal';

describe('the words of a counter refusal', () => {
	it.each(['en', 'bn'])('has a sentence for every code, in %s', (lang) => {
		const words = JSON.parse(
			readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8'),
		) as Record<string, string>;
		expect([...COUNTER_CODES].filter((code) => !words[`counter_problem_${code}`])).toEqual([]);
		// A line that can't be sold names its piece, by the reason found.
		for (const [code, key] of Object.entries(COUNTER_NAMED)) {
			expect(counterProblemKey(`${code}:ST-KAT-0901`)).toEqual({ key, params: { sku: 'ST-KAT-0901' } });
			expect(words[key]).toContain('{{sku}}');
		}
	});

	it('names the limit on cash, and what the same buyer paid already', () => {
		expect(counterProblemKey('cash_receipt_over_limit', { limitINR: 200_000, takenINR: 150_000 })).toEqual({
			key: 'counter_problem_cash_receipt_over_limit_day',
			params: { limit: '₹2,00,000', taken: '₹1,50,000' },
		});
		expect(counterProblemKey('cash_receipt_over_limit', { limitINR: 200_000 })).toEqual({
			key: 'counter_problem_cash_receipt_over_limit',
			params: { limit: '₹2,00,000' },
		});
	});

	it('asks for the address by the limit in force, or for the GSTIN when there is none', () => {
		expect(counterProblemKey('counter_address_needed', { limitINR: 50_000 }).key).toBe(
			'counter_problem_counter_address_needed',
		);
		expect(counterProblemKey('counter_address_needed').key).toBe('counter_problem_counter_address_needed_gstin');
	});

	it('names a phone that can’t be read, as it was typed', () => {
		expect(counterProblemKey('counter_phone_unreadable', { phone: '98311 2233' })).toEqual({
			key: 'counter_problem_counter_phone_unreadable',
			params: { phone: '98311 2233' },
		});
	});

	it('names the bill an earlier press made', () => {
		expect(
			counterProblemKey('counter_sale_already_made', { number: 'ST-9', invoice: 'TI/26-27/000154' }).params,
		).toEqual({ number: 'ST-9', invoice: 'TI/26-27/000154' });
	});

	it('takes the returns screens’, the invoice’s and the cash screens’ words for theirs', () => {
		expect([
			counterProblemKey('return_too_many:TNT'),
			counterProblemKey('invoice_problem:no_lines'),
			counterProblemKey('cash_box_none_here'),
		]).toEqual([
			{ key: 'ret_problem_return_too_many', params: { sku: 'TNT' } },
			{ key: 'counter_problem_invoice_no_lines', params: { sku: '' } },
			{ key: 'cash_problem_cash_box_none_here', params: {} },
		]);
	});

	it('knows a refusal only the counter sends, for the error notice', () => {
		expect(counterRefusalKey('counter_salesman_needed')?.key).toBe('counter_problem_counter_salesman_needed');
		expect(counterRefusalKey('cash_handed_short')?.key).toBe('counter_problem_cash_handed_short');
		expect(counterRefusalKey('location_unknown')).toBeNull();
	});
});

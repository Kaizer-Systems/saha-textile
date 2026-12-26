import { describe, expect, it } from 'vitest';

import { booksRefusalKey, cashShortWords, refusalCode, refusalWords } from './books-refusal';

/** The refusals about cash (audit A-70, V-10): money taken above the limit, a box left short, and a payment above it. */

const refused = (code: string, params: Record<string, string | number> = {}) => ({
	error: { error: { message: code, issues: [{ path: ['refused'], code, message: code, params }] } },
});
/** A sentence as its key and the values it is given. */
const said = (key: string, params: Record<string, string> = {}) => `${key} ${JSON.stringify(params)}`;

describe('cash refused, in words', () => {
	it('says what the buyer paid in cash already and on which test, or only the limit when nothing was', () => {
		expect(booksRefusalKey('cash_receipt_over_limit', { limitINR: 1_000, takenINR: 400, test: 'day' })).toEqual({
			key: 'books_cash_over_limit_day',
			params: { limit: '₹1,000', taken: '₹400' },
		});
		expect(booksRefusalKey('cash_receipt_over_limit', { limitINR: 1_000, takenINR: 400, test: 'order' })?.key).toBe(
			'books_cash_over_limit_order',
		);
		expect(booksRefusalKey('cash_receipt_over_limit', { limitINR: 1_000 })).toEqual({
			key: 'books_cash_over_limit',
			params: { limit: '₹1,000', taken: '₹0' },
		});
		expect(booksRefusalKey('cash_receipt_over_limit')?.params['limit']).toBe('₹0');
	});

	it('names the cash that would hold less than nothing, the first day and by how much, unless it is counted blind', () => {
		const short = { box: 'Shop till', day: '2026-04-05', shortINR: 250 };
		expect(booksRefusalKey('cash_box_below_zero', short)).toEqual({
			key: 'cash_problem_cash_box_below_zero_by',
			params: { box: 'Shop till', day: '5 Apr 2026', short: '₹250' },
		});
		expect(booksRefusalKey('cash_box_below_zero', { box: 'Shop till', day: '2026-04-05' })?.key).toBe(
			'cash_problem_cash_box_below_zero',
		);
		expect(booksRefusalKey('cash_box_below_zero')?.params).toMatchObject({ box: '', day: '—' });
		// The screens with refusal words of their own ask for this one alone.
		expect(cashShortWords(refused('cash_box_below_zero', short), said)).toBe(
			said('cash_problem_cash_box_below_zero_by', { box: 'Shop till', day: '5 Apr 2026', short: '₹250' }),
		);
		expect(cashShortWords(refused('refund_not_due'), said)).toBeNull();
	});

	it('asks again for a payment above the day’s limit, for one person or for several paid with one press', () => {
		const over = { payee: 'Bose Properties', day: '2026-04-05', totalINR: 1_500, limitINR: 1_000 };
		expect(booksRefusalKey('cash_payment_over_limit', over)).toEqual({
			key: 'books_cash_payment_over_limit',
			params: { payee: 'Bose Properties', day: '5 Apr 2026', total: '₹1,500', limit: '₹1,000' },
		});
		expect(booksRefusalKey('cash_payment_over_limit', { ...over, people: 3 })?.key).toBe(
			'books_cash_payment_over_limit_many',
		);
		expect(booksRefusalKey('cash_payment_over_limit')?.params).toEqual({
			payee: '',
			day: '—',
			total: '₹0',
			limit: '₹0',
		});
	});

	it('says that late cash does not fit the closed sheet, and names who may go on, never how much is short', () => {
		const shut = { day: '2026-04-05', way: 'out' };
		expect(booksRefusalKey('cash_sheet_shut_ask', { ...shut, names: 'Meera Pal, Anil Dey' })).toEqual({
			key: 'books_cash_sheet_shut_ask_out_names',
			params: { day: '5 Apr 2026', names: 'Meera Pal, Anil Dey' },
		});
		expect(booksRefusalKey('cash_sheet_shut_ask', { ...shut, way: 'in' })).toEqual({
			key: 'books_cash_sheet_shut_ask_in',
			params: { day: '5 Apr 2026', names: '' },
		});
		// Someone who may manage cash and closed the window that asks for a reason.
		const closed = { ...shut, amountINR: 500, beforeINR: -300, afterINR: 200 };
		expect(booksRefusalKey('cash_sheet_shut', closed)?.key).toBe('books_cash_sheet_shut_out');
		expect(booksRefusalKey('cash_sheet_shut', { ...closed, way: 'in' })?.key).toBe('books_cash_sheet_shut_in');
		expect(booksRefusalKey('cash_sheet_shut_ask')?.params).toEqual({ day: '—', names: '' });
	});

	it('refuses an exception that day’s list does not hold, and cash from a ledger that is not cash', () => {
		expect(booksRefusalKey('cash_exception_not_offered')).toEqual({
			key: 'books_cash_exception_not_offered',
			params: {},
		});
		expect(booksRefusalKey('payment_needs_a_cash_ledger')?.key).toBe('books_payment_needs_a_cash_ledger');
	});
});

describe('a refusal in general', () => {
	it('is known by its code when its message is a sentence', () => {
		const issues = [{ path: ['refused'], code: 'stock_short', message: 'Only 3 pieces are left.' }];
		expect(refusalCode({ error: { error: { message: 'Refused', issues } } })).toBe('stock_short');
	});

	it('is said by the screen’s own words, a length of fabric in metres', () => {
		const words = (key: string, params?: Record<string, string>) => (params ? said(key, params) : `said ${key}`);
		const { key, params } = refusalWords(refused('stock_short', { leftQty: 125, soldBy: 'metre' }), 'stk_', words);
		expect(key).toBe('stk_stock_short');
		expect(params['left']).toContain('12.5');
	});
});

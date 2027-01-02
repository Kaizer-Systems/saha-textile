import { describe, expect, it } from 'vitest';

import { dayRefused } from '@core/date-rules/day-refused.testing';

import {
	booksRefusalKey,
	booksWords,
	ledgerRefusal,
	refusalCode,
	refusalSentence,
	refusalWords,
} from './books-refusal';

describe('a books refusal in words (AP2)', () => {
	it('names the missing bank account, location or ledger, and reuses the voucher form’s words', () => {
		expect(booksRefusalKey('money_lands_not_set:received_by_bank')).toEqual({
			key: 'books_no_bank_received_by_bank',
			params: {},
		});
		expect(booksRefusalKey('money_lands_not_set:paid_by_bank')?.key).toBe('books_no_bank_paid_by_bank');
		expect(booksRefusalKey('books_need_a_location')?.key).toBe('books_need_a_location');
		expect(booksRefusalKey('voucher_problem:role_not_mapped:cod_receivable')).toEqual({
			key: 'books_role_not_mapped',
			params: { role: 'cod_receivable' },
		});
		expect(booksRefusalKey('voucher_problem:role_ambiguous:cash')?.key).toBe('books_role_ambiguous');
		expect(booksRefusalKey('voucher_problem:period_locked')?.key).toBe('accounts_problem_period_locked');
		for (const code of ['payment_choose_bank_ledger', 'payment_needs_a_bank_ledger', 'payment_needs_a_cash_ledger'])
			expect(booksRefusalKey(code)).toEqual({ key: `books_${code}`, params: {} });
		expect(booksRefusalKey('money_lands_not_set:elsewhere')).toBeNull();
		// Revisions 9 and 11: Settings › Payment methods' own words.
		expect(booksRefusalKey('payment_place_not_yours')).toEqual({
			key: 'pm_refused_payment_place_not_yours',
			params: {},
		});
		expect(booksRefusalKey('payment_instrument_gone')?.key).toBe('pm_refused_payment_instrument_gone');
		expect(booksRefusalKey('payment_method_off')?.key).toBe('pm_refused_payment_method_off');
		expect(booksRefusalKey('payment_other_thing:x')).toBeNull();
		expect(booksRefusalKey('Network down')).toBeNull();
	});

	it('names the document number already taken, or the day no GST year covers', () => {
		expect(booksRefusalKey('number_already_issued', { number: 'TI/26-27/000014' })).toEqual({
			key: 'doc_numbering_err_number_already_issued',
			params: { number: 'TI/26-27/000014' },
		});
		expect(booksRefusalKey('number_year_unknown', { day: '2031-04-01' })).toEqual({
			key: 'doc_numbering_err_number_year_unknown',
			params: { day: '1 Apr 2031' },
		});
		expect(booksRefusalKey('series_full')).toEqual({ key: 'doc_numbering_err_series_full', params: {} });
	});

	it('says that the opening balances are final, on whatever page enters one', () => {
		expect(booksRefusalKey('opening_year_closed')).toEqual({ key: 'po_problem_opening_year_closed', params: {} });
	});

	it('says that a form was saved already, with its number, or could not be told apart', () => {
		expect(booksRefusalKey('once_saved_already', { number: 'PO-0012' })).toEqual({
			key: 'refused_once_saved_already',
			params: { number: 'PO-0012' },
		});
		expect(booksRefusalKey('once_saved_already')).toEqual({
			key: 'refused_once_saved_already_unnumbered',
			params: {},
		});
		expect(booksRefusalKey('once_still_saving')).toEqual({ key: 'refused_once_still_saving', params: {} });
	});

	it('says that a document could not be drawn, on whatever page prints it', () => {
		for (const code of ['documents_unavailable', 'document_format_missing'])
			expect(booksRefusalKey(code)).toEqual({ key: `docf_problem_${code}`, params: {} });
	});

	it('translates a books refusal and leaves any other message as it came', () => {
		const translate = (key: string, params: Record<string, string>) => `${key}${params['role'] ?? ''}`;
		expect(booksWords('voucher_problem:role_not_mapped:cash', translate)).toBe('books_role_not_mappedcash');
		expect(booksWords('Network down', translate)).toBe('Network down');
	});
});

/** A refusal as the API sends it: `codedRefusal` with a code, a request check (zod) with its code as the message. */
const refused = (code: string, params: Record<string, string | number> = {}) => ({
	error: { error: { issues: [{ path: ['refused'], code, message: code, params }] } },
});
const checked = (message: string) => ({ error: { error: { issues: [{ path: ['locationId'], message }] } } });
const WORDS: Record<string, string> = {
	stl_problem_settlement_empty: 'Payout {{payoutReference}} has no money in it.',
	tds_problem_tds_challan_over_due: 'No more than {{owed}} is owed.',
	accounts_draft_changed: 'Someone else saved this draft.',
	accounts_refused_group_unknown: 'That group no longer exists.',
	date_refused_after_today: '{{field}} {{sent}} is after today.',
	date_instead_up_to: 'Choose a day up to {{last}}.',
	date_today_on: 'today, {{day}}',
};
/** The words as Transloco gives them: a key with none comes back as itself. */
const translate = (key: string, params: Record<string, string> = {}) =>
	(WORDS[key] ?? key).replace(/{{(\w+)}}/g, (_all, name: string) => params[name] ?? '');

describe('a refused step in words (R2-12)', () => {
	it('says which days work when it was the day that was refused, whatever words the screen has for its code', () => {
		const error = dayRefused('tdsChallan.paidOn', 'paid_in_future');
		const why = 'date_field_tdsChallan_paidOn 26 Dec 2027 is after today. Choose a day up to today, 26 Dec 2026.';
		expect(refusalWords(error, 'tds_problem_', translate)).toEqual({ key: 'date_refused_said', params: { why } });
	});

	it('reads the code of a refusal and of a request check, and says failed for anything else', () => {
		expect(refusalCode(refused('settlement_empty'))).toBe('settlement_empty');
		expect(refusalCode(checked('settlement_store_needed'))).toBe('settlement_store_needed');
		expect(refusalCode({ error: { error: { message: 'Something went wrong.', issues: [] } } })).toBe('failed');
		expect(refusalCode(new Error('down'))).toBe('failed');
	});

	it("uses the screen's words with the refusal's values, then the books', then the general ones", () => {
		const words = (error: unknown, options = {}) => refusalWords(error, 'stl_problem_', translate, options);
		expect(words(refused('settlement_empty', { payoutReference: 'UTR9' }))).toEqual({
			key: 'stl_problem_settlement_empty',
			params: { payoutReference: 'UTR9' },
		});
		expect(words(refused('voucher_problem:period_locked')).key).toBe('accounts_problem_period_locked');
		expect(words(refused('no_such_code')).key).toBe('stl_problem_failed');
		expect(words(new Error('down')).key).toBe('stl_problem_failed');
		expect(words(new Error('down'), { failed: 'ord_action_failed' }).key).toBe('ord_action_failed');
		expect(words(refused('draft_changed'), { named: { draft_changed: 'accounts_draft_changed' } }).key).toBe(
			'accounts_draft_changed',
		);
	});

	it('writes the figure a TDS refusal carries as rupees, on its own page and where a bill is paid', () => {
		const over = refused('tds_challan_over_due', { owedINR: 1250 });
		const { key, params } = refusalWords(over, 'tds_problem_', translate);
		expect(translate(key, params)).toBe(`No more than ${String(params['owed'])} is owed.`);
		expect(params['owed']).toContain('1,250');
		expect(booksRefusalKey('tds_challan_over_due', { owedINR: 1250 })).toEqual({ key, params });
		expect(booksRefusalKey('tds_section_unknown')).toEqual({ key: 'tds_problem_tds_section_unknown', params: {} });
	});

	it('says a page’s own refusal in one sentence, with its values', () => {
		const say = (error: unknown) => refusalSentence(error, 'tds_problem_', { translate } as never);
		expect(say(refused('tds_challan_over_due', { owedINR: 1250 }))).toContain('1,250');
		expect(say(refused('no_such_code'))).toBe('tds_problem_failed');
	});

	it('says a refusal of the ledger in one sentence', () => {
		expect(ledgerRefusal(refused('draft_changed'), translate, 'x_failed')).toBe('Someone else saved this draft.');
		expect(ledgerRefusal(refused('group_unknown'), translate, 'x_failed')).toBe('That group no longer exists.');
		expect(ledgerRefusal(new Error('down'), translate, 'x_failed')).toBe('x_failed');
	});
});

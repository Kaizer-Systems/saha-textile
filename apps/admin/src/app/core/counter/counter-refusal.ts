import { type RefusalWords, lostWords, refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { PAPER_BOOKS_NAMED } from '@core/accounts/page-refusals';
import { cashProblemKey } from '@core/cash/cash-refusal';
import { dateSaid } from '@core/date-rules/date-refusal';
import { dateText } from '@core/date-rules/date-text';
import { apiIssueParams, apiIssues, apiProblem } from '@core/purchasing/purchasing-format';

import type { Say } from '@core/date-rules/date-words';
import type { TranslocoService } from '@jsverse/transloco';

/** Refusals the counter words itself; the rest are the cash screens' own. */
export const COUNTER_CODES: ReadonlySet<string> = new Set([
	'counter_price_changed',
	'counter_sale_already_made',
	'counter_exchange_already_made',
	'counter_exchange_refund_in_cash',
	'counter_payments_dont_add_up',
	'counter_address_needed',
	'counter_phone_unreadable',
	'counter_code_unknown',
	'counter_sale_not_found',
	'counter_salesman_needed',
	'counter_salesman_not_here',
	'counter_exchange_money_back_not_allowed',
	'counter_paper_business_buyer',
	'counter_paper_day_moved',
	'cash_receipt_over_limit',
	'cash_handed_short',
	'location_unknown',
	'tax_invoices_off',
]);

/** A line that can't be sold, by the reason the counter's own check found. */
export const COUNTER_NAMED: Readonly<Record<string, string>> = {
	'counter_line_problem:noZonePrice': 'counter_problem_line_noZonePrice',
	'counter_line_problem:out_of_stock': 'counter_problem_line_out_of_stock',
	'counter_line_problem:unavailable': 'counter_problem_line_unavailable',
};

/** A whole-rupee figure as the counter's words show it: `₹50,000`. */
const rupeeWords = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;

/**
 * The words for a counter refusal: a line that can't be sold names its SKU, a missing ledger its role. A refusal about
 * a limit takes the figure the API sent with it (`values.limitINR`, the rule data's limit in force), so no limit is
 * spelt in the words; the address refusal with no limit in force is the GSTIN's own sentence.
 */
export function counterProblemKey(
	message: string,
	values: Readonly<Record<string, string | number>> = {},
): { key: string; params: Record<string, string> } {
	const limit = values['limitINR'];
	const taken = values['takenINR'];
	// The same buyer has paid cash today already: the refusal says how much, so the till knows what is left.
	if (message === 'cash_receipt_over_limit' && typeof limit === 'number' && typeof taken === 'number' && taken > 0)
		return {
			key: 'counter_problem_cash_receipt_over_limit_day',
			params: { limit: rupeeWords(limit), taken: rupeeWords(taken) },
		};
	if (message === 'counter_address_needed' && typeof limit !== 'number')
		return { key: 'counter_problem_counter_address_needed_gstin', params: {} };
	if (COUNTER_CODES.has(message))
		return {
			key: `counter_problem_${message}`,
			params: {
				...(typeof limit === 'number' ? { limit: rupeeWords(limit) } : {}),
				// A bill or an exchange an earlier press made: its numbers, so the person can look it up.
				...(values['number'] ? { number: String(values['number']) } : {}),
				...(values['invoice'] ? { invoice: String(values['invoice']) } : {}),
				// A phone that can't be read, as it was typed.
				...(values['phone'] ? { phone: String(values['phone']) } : {}),
				// The day the books take a leaf now, when it is another than the screen said.
				...(values['day'] ? { day: dateText(String(values['day'])) } : {}),
			},
		};
	const [code, what = '', sku = ''] = message.split(':');
	const line = COUNTER_NAMED[`${code}:${what}`];
	if (line) return { key: line, params: { sku } };
	// A return refused (an exchange's "coming back" half) says so in the returns screens' own words.
	if (code.startsWith('return_')) return { key: `ret_problem_${code}`, params: { sku: what } };
	if (code === 'invoice_problem') return { key: `counter_problem_invoice_${what}`, params: { sku } };
	// The till's box, its day's sheet and the books: the cash screens' own words, with their figures.
	return cashProblemKey(message, values);
}

/** A refused leaf of a paper book, as the book's own page says it; null for any other refusal. */
export const leafProblem = (error: unknown, say: Say): RefusalWords | null =>
	/^(leaf|paper_book)_/.test(refusalCode(error))
		? refusalWords(error, 'pbk_problem_', say, { named: PAPER_BOOKS_NAMED })
		: null;

/**
 * The till's words for a refusal as it came back: that no answer came, a leaf of a paper book in its page's words, a day
 * that may not be used with the days that work, and any other by its code.
 */
export const counterProblem = (error: unknown, say: Say): RefusalWords =>
	lostWords(error) ??
	leafProblem(error, say) ??
	dateSaid(error, say) ??
	counterProblemKey(apiProblem(error, 'cash_failed'), apiIssueParams(error));

/**
 * Why a bill has no price, in the till's words; null when the API gave no reason (no answer, a server fault): the page then
 * offers to ask again.
 */
export const unpricedReason = (error: unknown, transloco: Pick<TranslocoService, 'translate'>): RefusalWords | null =>
	apiIssues(error).length ? counterProblem(error, (key, params) => transloco.translate(key, params)) : null;

/** The words of a refusal only the counter sends (`counter_…`, less cash handed over than the bill's cash part), else null. */
export function counterRefusalKey(
	message: string,
	values: Readonly<Record<string, string | number>> = {},
): { key: string; params: Record<string, string> } | null {
	return message.startsWith('counter_') || message === 'cash_handed_short'
		? counterProblemKey(message, values)
		: null;
}

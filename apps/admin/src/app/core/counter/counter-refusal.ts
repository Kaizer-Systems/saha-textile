import { cashProblemKey } from '@core/cash/cash-refusal';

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

/** The words of a refusal only the counter sends (`counter_…`, less cash handed over than the bill's cash part), else null. */
export function counterRefusalKey(
	message: string,
	values: Readonly<Record<string, string | number>> = {},
): { key: string; params: Record<string, string> } | null {
	return message.startsWith('counter_') || message === 'cash_handed_short'
		? counterProblemKey(message, values)
		: null;
}

import { apiIssueParams, apiProblem, rupees, shortDate } from '@core/purchasing/purchasing-format';

/**
 * A step refused because the books can't take its posting (Postings and Convert brief AP2): the code the API sends,
 * as a translation key and its values. Null for any other message, which is shown as it came.
 *
 * - `money_lands_not_set:received_by_bank` / `…:paid_by_bank` → no bank account in "Where money lands";
 * - `books_need_a_location` → no stock location to post against;
 * - `voucher_problem:role_not_mapped:<role>` / `…:role_ambiguous:<role>` → the chart lacks (or doubles) a ledger;
 * - `voucher_problem:<problem>` → the same words the voucher form uses (a locked month, a filed GST month…);
 * - `payment_method_…`, `payment_instrument_…`, `payment_place_…` → Settings › Payment methods' own words (revisions 9
 *   and 11: a machine no longer there, a store that isn't yours);
 * - `cash_receipt_over_limit` → the income-tax limit on cash from one person, with the limit, what they paid already and
 *   on which test (a day, one order), from the figures the API sent with it (`values`, `apiIssueParams`);
 * - `cash_box_below_zero` → a cash box or another cash ledger that would hold less than nothing: which, the first day,
 *   and by how much (left out for a box still to be counted blind);
 * - `cash_payment_over_limit` → a payment in cash above the day's income-tax limit for one person, still to be answered
 *   (an exception, or paid anyway); `cash_exception_not_offered` → an answer that day's list does not hold;
 * - `payment_needs_a_cash_ledger` → a payment in cash from a ledger that is not cash.
 */
export function booksRefusalKey(
	message: string,
	values: Readonly<Record<string, string | number>> = {},
): { key: string; params: Record<string, string> } | null {
	if (message === 'cash_receipt_over_limit') {
		const taken = Number(values['takenINR'] ?? 0);
		return {
			key: taken
				? `books_cash_over_limit_${values['test'] === 'order' ? 'order' : 'day'}`
				: 'books_cash_over_limit',
			params: { limit: rupees(Number(values['limitINR'] ?? 0)), taken: rupees(taken) },
		};
	}
	if (message === 'cash_box_below_zero') {
		const short = Number(values['shortINR'] ?? 0);
		return {
			key: short ? 'cash_problem_cash_box_below_zero_by' : 'cash_problem_cash_box_below_zero',
			params: {
				box: String(values['box'] ?? ''),
				day: shortDate(String(values['day'] ?? '')),
				short: rupees(short),
			},
		};
	}
	if (message === 'cash_payment_over_limit')
		return {
			key: 'books_cash_payment_over_limit',
			params: {
				payee: String(values['payee'] ?? ''),
				day: shortDate(String(values['day'] ?? '')),
				total: rupees(Number(values['totalINR'] ?? 0)),
				limit: rupees(Number(values['limitINR'] ?? 0)),
			},
		};
	if (message === 'cash_exception_not_offered' || message === 'payment_needs_a_cash_ledger')
		return { key: `books_${message}`, params: {} };
	const role = /^voucher_problem:role_(not_mapped|ambiguous):(.+)$/.exec(message);
	if (role) return { key: `books_role_${String(role[1])}`, params: { role: String(role[2]) } };
	const problem = /^voucher_problem:([a-z_]+)$/.exec(message);
	if (problem) return { key: `accounts_problem_${String(problem[1])}`, params: {} };
	const landing = /^money_lands_not_set:(received_by_bank|paid_by_bank)$/.exec(message);
	if (landing) return { key: `books_no_bank_${String(landing[1])}`, params: {} };
	if (message === 'books_need_a_location') return { key: message, params: {} };
	if (/^payment_(method|instrument|place)_[a-z_]+$/.test(message))
		return { key: `pm_refused_${message}`, params: {} };
	return null;
}

/**
 * A payment refused because the cash it takes is not there (V-10), in words: for the screens whose other refusals have
 * words of their own. Null for any other refusal.
 */
export function cashShortWords(
	error: unknown,
	translate: (key: string, params: Record<string, string>) => string,
): string | null {
	const message = apiProblem(error, '');
	return message === 'cash_box_below_zero' ? booksWords(message, translate, apiIssueParams(error)) : null;
}

/** The message in words when it is a books refusal; any other message unchanged. */
export function booksWords(
	message: string,
	translate: (key: string, params: Record<string, string>) => string,
	values: Readonly<Record<string, string | number>> = {},
): string {
	const refusal = booksRefusalKey(message, values);
	return refusal ? translate(refusal.key, refusal.params) : message;
}

import { lostCodeOf } from '@saha-textile/http-transport';

import { dateSaid } from '@core/date-rules/date-refusal';
import {
	apiIssueParams,
	apiIssues,
	apiProblem,
	refusalValues,
	rupees,
	shortDate,
} from '@core/purchasing/purchasing-format';
import { placedRecordKey } from '@shared/util/place-refusal';

import type { TranslocoService } from '@jsverse/transloco';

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
 * - `cash_payment_over_limit` → a payment in cash above the day's income-tax limit for one person, or for several paid
 *   with one press, still to be answered (an exception, or paid anyway); `cash_exception_not_offered` → an answer that day's list does not hold;
 * - `cash_sheet_shut` → cash of a day whose cash sheet is closed, that doesn't fit it, when the person closed the window
 *   that asks for a reason (`CashSheetReasonInterceptor`); `cash_sheet_shut_ask` → the same for someone who may not manage
 *   cash: who may, when there is someone, and never how much is short or over;
 * - `payment_needs_a_cash_ledger`, `payment_needs_a_bank_ledger` → a payment from a ledger that is not cash, or not a
 *   bank; `payment_choose_bank_ledger` → the books have several banks and none was named;
 * - `tds_…`, `income_tax_year_not_installed` → the TDS deducted from a payment, wherever it is paid (a supplier's bill, an
 *   expense bill, a self-invoice): the words of Accounts › TDS payable;
 * - `number_…`, `series_full` → a document that could not be given its number, whatever it is: the words of Settings ›
 *   Document numbering;
 * - `opening_year_closed` → opening balances, however they are entered, once the first year of the books is closed: the
 *   words of a business's opening balances;
 * - `documents_unavailable`, `document_format_missing` → a document that could not be drawn, whatever it is: the words of
 *   Settings › Document formats;
 * - `once_…` → a form that was saved already (with the number it was given), is still being saved, or sent no once-only key.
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
			key:
				Number(values['people'] ?? 1) > 1
					? 'books_cash_payment_over_limit_many'
					: 'books_cash_payment_over_limit',
			params: {
				payee: String(values['payee'] ?? ''),
				day: shortDate(String(values['day'] ?? '')),
				total: rupees(Number(values['totalINR'] ?? 0)),
				limit: rupees(Number(values['limitINR'] ?? 0)),
			},
		};
	if (message === 'cash_sheet_shut' || message === 'cash_sheet_shut_ask') {
		const names = String(values['names'] ?? '');
		return {
			key: `books_${message}_${values['way'] === 'in' ? 'in' : 'out'}${names ? '_names' : ''}`,
			params: { day: shortDate(String(values['day'] ?? '')), names },
		};
	}
	if (/^(cash_exception_not_offered|payment_needs_a_(cash|bank)_ledger|payment_choose_bank_ledger)$/.test(message))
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
	if (/^tds_[a-z_]+$/.test(message) || message === 'income_tax_year_not_installed')
		return { key: `tds_problem_${message}`, params: tdsValues(values) };
	if (/^(number_already_issued|number_year_unknown|numbering_settings_unreadable|series_full)$/.test(message))
		return { key: `doc_numbering_err_${message}`, params: numberValues(values) };
	if (message === 'opening_year_closed') return { key: 'po_problem_opening_year_closed', params: {} };
	if (/^(documents_unavailable|document_format_missing)$/.test(message))
		return { key: `docf_problem_${message}`, params: {} };
	if (/^once_[a-z_]+$/.test(message)) {
		const { number } = values;
		// A caller that hands on the code alone has no number to name.
		if (message === 'once_saved_already' && number === undefined)
			return { key: 'refused_once_saved_already_unnumbered', params: {} };
		return { key: `refused_${message}`, params: number === undefined ? {} : { number: String(number) } };
	}
	return null;
}

/** What a challan's month and section still owe, as the refusal of a larger one names it; nothing for any other. */
function tdsValues(values: Readonly<Record<string, string | number>>): Record<string, string> {
	return typeof values['owedINR'] === 'number' ? { owed: rupees(values['owedINR']) } : {};
}

/** The number already taken, or the day no GST year covers, as the numbering refusals name them. */
function numberValues({ number, day }: Readonly<Record<string, string | number>>): Record<string, string> {
	return {
		...(number === undefined ? {} : { number: String(number) }),
		...(day === undefined ? {} : { day: shortDate(String(day)) }),
	};
}

/** A refusal as a word key and its values. */
export interface RefusalWords {
	key: string;
	params: Record<string, string>;
}

/** That no answer came, and what to do, for a page that keeps what it says as a word key; null when there was an answer. */
export function lostWords(error: unknown): RefusalWords | null {
	const key = lostCodeOf(error);
	return key && { key, params: {} };
}

/** A code as the services write them (`bank_account_off`, `voucher_problem:period_locked`), never a sentence. */
const CODE = /^[a-z0-9]+(_[a-z0-9]+)+(:|$)/;

/**
 * A refused step's code: the message of its first issue when that is a code (a request check sends its code there, with
 * no other: `settlement_store_needed`), else the issue's own code (its message is then a sentence); `failed` when the
 * answer carries no refusal.
 */
export function refusalCode(error: unknown): string {
	const issue = apiIssues(error)[0];
	if (!issue) return 'failed';
	return CODE.test(issue.message) ? issue.message : issue.code;
}

/**
 * The API's own sentence for a refusal this admin has no words for: the English beside the code (a server newer than the
 * page). `failed` when it sent none, or only the code: a code is never shown.
 */
export function apiSentence(error: unknown, failed: string): string {
	const message = apiProblem(error, failed);
	return CODE.test(message) ? failed : message;
}

/**
 * A failed step in the reader's words: that no answer came, and what to do; a day that may not be used, with the days that
 * work; else the screen's own (`<prefix><code>`, or the key `named` gives the code), else the books' (a locked month, no
 * ledger for a role, cash that is not there), else a record that isn't there or is at a location the reader doesn't have,
 * else `failed` (left empty by a caller that has other words to try). The values a refusal carries are written as the screens write theirs
 * (`refusalValues`). A code is never shown: `pnpm check:refusal-words` keeps the words of every code the accounts
 * services can send.
 */
export function refusalWords(
	error: unknown,
	prefix: string,
	translate: (key: string, params?: Record<string, string>) => string,
	{ named = {}, failed = `${prefix}failed` }: { named?: Readonly<Record<string, string>>; failed?: string } = {},
): RefusalWords {
	const first = lostWords(error) ?? dateSaid(error, translate);
	if (first) return first;
	const full = refusalCode(error);
	if (full === 'failed') return { key: failed, params: {} };
	const values = apiIssueParams(error);
	// What follows a colon is a value: the words name it by the refusal's own values, or not at all.
	const code = String(full.split(':')[0]);
	const key = named[code] ?? `${prefix}${code}`;
	if (translate(key) !== key)
		return { key, params: refusalValues(values, (word, params) => translate(word, params)) };
	const books = booksRefusalKey(full, values);
	return books ?? { key: (failed && placedRecordKey(error)) || failed, params: {} };
}

/** `refusalWords` as the sentence itself, for a page that shows the refusal and nothing else. */
export function refusalSentence(
	error: unknown,
	prefix: string,
	transloco: Pick<TranslocoService, 'translate'>,
): string {
	const say = (key: string, params?: Record<string, string>): string => transloco.translate(key, params);
	const { key, params } = refusalWords(error, prefix, say);
	return say(key, params);
}

/** The ledger's refusals whose words are kept under another name (`ledgerRefusal`). */
export const LEDGER_REFUSALS: Readonly<Record<string, string>> = {
	voucher_changed: 'accounts_voucher_changed',
	voucher_not_editable: 'accounts_voucher_not_editable',
	voucher_posted_by_document: 'accounts_refused_posted_by_document',
	cash_sheet_closed: 'accounts_cash_sheet_closed',
	location_out_of_scope: 'accounts_location_out_of_scope',
	reverse_super_admin_only: 'accounts_reverse_super_admin',
	// B-21: a draft someone else posted first is named by the number it became.
	draft_already_posted: 'accounts_draft_already_posted',
	draft_not_found: 'accounts_draft_not_found',
	draft_changed: 'accounts_draft_changed',
	ledger_changed: 'accounts_ledger_changed',
	books_not_set_up: 'cu_books_not_set_up',
};

/** A refusal of the ledger (a voucher, a draft, the chart of accounts, a document's lock) in words; else `failed`. */
export function ledgerRefusal(
	error: unknown,
	translate: (key: string, params?: Record<string, string>) => string,
	failed: string,
): string {
	const { key, params } = refusalWords(error, 'accounts_refused_', translate, { named: LEDGER_REFUSALS, failed });
	return translate(key, params);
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

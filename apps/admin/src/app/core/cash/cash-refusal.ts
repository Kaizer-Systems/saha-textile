import { booksRefusalKey, lostWords, refusalCode } from '@core/accounts/books-refusal';
import { dateSaid } from '@core/date-rules/date-refusal';
import { billSeenKey } from '@core/purchasing/bill-seen';
import { apiIssueParams, apiProblem, rupees } from '@core/purchasing/purchasing-format';
import { saidRefusalKey } from '@shared/util/said-refusals';

import type { TranslocoService } from '@jsverse/transloco';

/** A refusal as a word key and the values its words name. */
interface CashWords {
	key: string;
	params: Record<string, string>;
}

/**
 * The codes the cash services refuse a step with whose words are `cash_problem_<code>` (accounts brief O).
 * `pnpm check:refusal-words` reads the services and keeps this list and both languages whole.
 */
export const CASH_CODES: ReadonlySet<string> = new Set([
	'bank_required',
	'bill_not_found',
	'bill_photo_required',
	'cash_bank_not_linked_here',
	'cash_box_has_open_sheet',
	'cash_box_none_here',
	'cash_box_not_found',
	'cash_box_short',
	'cash_box_short_by',
	'cash_box_switched_off',
	'cash_close_another',
	'cash_count_matches',
	'cash_count_twice_first',
	'cash_difference_unsettled',
	'cash_limit_exceeded',
	'cash_move_approver_junior',
	'cash_move_changed',
	'cash_move_more_than_sent',
	'cash_move_needs_approval',
	'cash_move_needs_bank',
	'cash_move_needs_manager',
	'cash_move_not_found',
	'cash_move_not_on_its_way',
	'cash_move_not_waiting',
	'cash_move_reason_needed',
	'cash_move_same_box',
	'cash_move_self_approval',
	'cash_no_bank_linked',
	'cash_no_denomination_on',
	'cash_nothing_to_settle',
	'cash_owner_settles',
	'cash_sheet_changed',
	'cash_sheet_exists',
	'cash_sheet_not_found',
	'cash_sheet_not_open',
	'cash_sheet_still_open',
	'claim_filed_approval',
	'claim_for_another',
	'claim_late_reason_required',
	'claim_needs_a_box',
	'claim_own_approval',
	'claim_staff_has_left',
	'claim_staff_has_no_employee',
	'consent_required',
	'count_repeats_a_denomination',
	'count_unknown_denomination',
	'deposit_date_required',
	'employee_changed',
	'expense_claim_changed',
	'expense_claim_decided',
	'expense_claim_not_found',
	'gst_rate_not_in_force',
	'ledger_required',
	'location_out_of_scope',
	'location_unknown',
	'not_a_fixed_float',
	'not_a_petty_head',
	'nothing_to_settle',
	'petty_claim_needs_our_gstin_on_bill',
	'petty_claim_needs_reason',
	'petty_gst_needs_our_gstin',
	'petty_reverse_charge_needs_bill',
	'police_report_required',
	'recount_doesnt_match',
	'recount_required',
	'repay_by_required',
	'settlement_wrong_direction',
	'staff_has_left',
	'staff_has_no_employee',
	'staff_required',
	'staff_unknown',
]);

/** The cash refusals whose words are kept under another name: asked again with a reason, or a check that can't be made now. */
export const CASH_NAMED: Readonly<Record<string, string>> = {
	petty_same_payment: 'petty_same_title',
	bill_register_unavailable: 'something_went_wrong_please_try_again',
	cash_limit_unavailable: 'something_went_wrong_please_try_again',
	cash_payments_unavailable: 'something_went_wrong_please_try_again',
};

/**
 * The words of a cash refusal, or null for a message that is no cash code. `values`: the plain figures the API sent with
 * it (`apiIssueParams`): what the box should hold, for a manager only.
 */
export function cashRefusalKey(
	message: string,
	values: Readonly<Record<string, string | number>> = {},
): CashWords | null {
	if (message === 'cash_box_short_by') {
		const asked = Number(values['askedINR'] ?? 0);
		return {
			key: asked ? 'cash_problem_cash_box_short_asked' : 'cash_problem_cash_box_short_by',
			params: { holds: rupees(Number(values['holdsINR'] ?? 0)), asked: rupees(asked) },
		};
	}
	const key = CASH_CODES.has(message) ? `cash_problem_${message}` : CASH_NAMED[message];
	return key ? { key, params: {} } : null;
}

/**
 * What a cash screen says for a refused step: the cash words, the document that already holds the supplier's bill or its
 * photo, the books' own words (a locked month, a limit on cash, a box that would end below zero and by how much), else
 * that it failed, with the code. A failure that carries no refusal (no network, a server fault) says to try again.
 */
export function cashProblemKey(message: string, values: Readonly<Record<string, string | number>> = {}): CashWords {
	const own = cashRefusalKey(message, values) ?? billSeenKey(message);
	if (own) return own;
	if (message.startsWith('voucher_problem:role_not_mapped:'))
		return { key: 'cash_problem_role', params: { role: message.slice('voucher_problem:role_not_mapped:'.length) } };
	if (message === 'cash_failed') return { key: 'something_went_wrong_please_try_again', params: {} };
	return booksRefusalKey(message, values) ?? { key: 'cash_failed', params: { code: message } };
}

/**
 * The words for a failed cash request as it came back: that no answer came; a day that may not be used says which days work. Any other
 * refusal says its code in its message; one whose message is a sentence (a GST rate not in force) is found by the code
 * beside it. What every page says the same way is said so here too: somebody else saved the page first.
 */
export function cashProblem(error: unknown, transloco: Pick<TranslocoService, 'translate'>): CashWords {
	const first = lostWords(error) ?? dateSaid(error, (key, params) => transloco.translate(key, params));
	if (first) return first;
	const code = refusalCode(error);
	const said = CASH_CODES.has(code) ? null : saidRefusalKey(error);
	if (said) return { key: said, params: {} };
	return cashProblemKey(CASH_CODES.has(code) ? code : apiProblem(error, 'cash_failed'), apiIssueParams(error));
}

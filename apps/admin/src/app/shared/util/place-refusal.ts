import { apiIssues } from '@core/purchasing/purchasing-format';

/**
 * The place guard's refusals, each with its words: a change at a location the person can only look at (403), and a
 * new record that names no location (400). Any screen's refusal reader asks this first, and the admin's one toast
 * for a failed call asks it too (`ErrorService`), so no screen shows the server's English sentence for them.
 */
const PLACE_REFUSAL_WORDS: Readonly<Record<string, string>> = {
	location_out_of_scope: 'location_problem_location_out_of_scope',
	location_needed: 'location_problem_location_needed',
};

/**
 * What the place guard answers when a record is not there, or belongs to a location the person doesn't have (404; it
 * never says which): said like this on a screen that has no words of its own for the code.
 */
const PLACED_RECORD_WORDS: Readonly<Record<string, string>> = {
	bank_account_not_found: 'location_problem_not_found',
	cash_box_not_found: 'location_problem_not_found',
	cash_move_not_found: 'location_problem_not_found',
	cash_sheet_not_found: 'location_problem_not_found',
	credit_note_not_found: 'location_problem_not_found',
	debit_note_not_found: 'location_problem_not_found',
	employee_not_found: 'location_problem_not_found',
	ewb_not_found: 'location_problem_not_found',
	expense_bill_not_found: 'location_problem_not_found',
	expense_claim_not_found: 'location_problem_not_found',
	fixed_asset_not_found: 'location_problem_not_found',
	gov_correction_not_found: 'location_problem_not_found',
	import_not_found: 'location_problem_not_found',
	invoice_not_found: 'location_problem_not_found',
	order_missing: 'location_problem_not_found',
	paper_book_not_found: 'location_problem_not_found',
	payment_dispute_not_found: 'location_problem_not_found',
	payment_voucher_not_found: 'location_problem_not_found',
	refund_voucher_not_found: 'location_problem_not_found',
	return_not_found: 'location_problem_not_found',
	self_invoice_not_found: 'location_problem_not_found',
	settlement_not_found: 'location_problem_not_found',
	stock_out_note_not_found: 'location_problem_not_found',
	transfer_not_found: 'location_problem_not_found',
	voucher_not_found: 'location_problem_not_found',
};

/** A figure of the whole company, refused to someone without every location: the same code, marked `every`. */
const EVERY_LOCATION_WORDS = 'location_problem_every_location_needed';

/**
 * The cash box of a location the person doesn't work at, paid out of or into: the same code, marked `cashBox`. It is the
 * box that is out of reach, not the record, so the words ask for another one (audit R4-18).
 */
export function cashBoxRefusalKey(error: unknown): string | null {
	const issue = apiIssues(error)[0];
	return issue?.code === 'location_out_of_scope' && issue.params?.['cashBox']
		? 'payroll_problem_location_out_of_scope'
		: null;
}

/** The word key of a failed call the place guard refused, by the code of its first issue; null for anything else. */
export function placeRefusalKey(error: unknown): string | null {
	const issue = apiIssues(error)[0];
	if (issue?.code === 'location_out_of_scope' && issue.params?.['every']) return EVERY_LOCATION_WORDS;
	const box = cashBoxRefusalKey(error);
	if (box) return box;
	return PLACE_REFUSAL_WORDS[issue?.code ?? ''] ?? null;
}

/** The word key of a record that isn't there or is out of the person's reach, for a screen with no words of its own. */
export function placedRecordKey(error: unknown): string | null {
	return PLACED_RECORD_WORDS[apiIssues(error)[0]?.code ?? ''] ?? null;
}

import { apiSentence, refusalWords } from '@core/accounts/books-refusal';
import { placeRefusalKey } from '@shared/util/place-refusal';

import { billSeenKey } from './bill-seen';
import { type ApiIssue, apiIssues, apiProblem } from './purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';

/** Purchases and stock refusals whose words are not under `pur_problem_<code>`. */
export const PURCHASE_NAMED: Readonly<Record<string, string>> = {
	fixed_asset_not_found: 'assets_problem_fixed_asset_not_found',
	differs_needs_reason: 'purchase_problem_differs_needs_reason',
	expense_bill_changed: 'eb_problem_expense_bill_changed',
	expense_bill_not_found: 'eb_problem_expense_bill_not_found',
	location_needed: 'location_problem_location_needed',
	location_out_of_scope: 'location_problem_location_out_of_scope',
	void_wrong_status: 'pur_problem_void_posted_only',
	// An order emailed to its supplier goes out through a Gmail mailbox, which refuses in the Inbox's words.
	attachments_too_large: 'mbx_problem_attachments_too_large',
	from_not_allowed: 'inbox_from_rejected',
	gmail_busy: 'mbx_problem_gmail_busy',
	gmail_not_answering: 'inbox_gmail_unavailable',
	gmail_refused: 'mbx_problem_gmail_refused',
	mailbox_needs_reconnect: 'inbox_needs_reconnect',
	mailbox_not_found: 'mbx_problem_mailbox_not_found',
	mailbox_right_missing_send: 'mbx_problem_mailbox_right_missing_send',
	// A part of the server a service was started without: one sentence for all of them.
	bill_register_unavailable: 'pur_problem_part_not_set_up',
	cash_limit_unavailable: 'pur_problem_part_not_set_up',
	mailbox_unavailable: 'pur_problem_part_not_set_up',
	payment_vouchers_unavailable: 'pur_problem_part_not_set_up',
	supplier_dues_unavailable: 'pur_problem_part_not_set_up',
	supplier_store_unavailable: 'pur_problem_part_not_set_up',
	tds_unavailable: 'pur_problem_part_not_set_up',
};

/** Where an expense bill's own words are kept (its page, its payment, a supplier's advance and prepaid recharge). */
export const EXPENSE_BILL = 'eb_problem_';
/** And those of a self-invoice and the payment vouchers of every payment to a supplier. */
export const SELF_INVOICE = 'si_problem_';

type Words = Pick<TranslocoService, 'translate'>;

/**
 * Why a purchases or stock step was refused, in the reader's language, or null when the answer has no words here: the
 * place guard's refusals, a supplier's paper already in the books, the screen's own words (`own`, a page whose steps
 * are said its own way), the ones every purchases page shares, then the books'. `pnpm check:refusal-words` keeps the
 * words of every code these services send.
 */
export function purchaseWords(error: unknown, transloco: Words, own: string | null = null): string | null {
	const say = (key: string, params?: Record<string, string>): string => transloco.translate(key, params);
	const place = placeRefusalKey(error);
	if (place) return say(place);
	const seen = billSeenKey(apiProblem(error, ''));
	if (seen) return say(seen.key, seen.params);
	for (const prefix of own ? [own, 'pur_problem_'] : ['pur_problem_']) {
		const { key, params } = refusalWords(error, prefix, say, { named: PURCHASE_NAMED, failed: '' });
		if (key) return say(key, params);
	}
	return null;
}

/** `purchaseWords`, else the API's own sentence for a code this admin doesn't know, else "that didn't work". */
export function purchaseRefusal(error: unknown, transloco: Words, own: string | null = null): string {
	return purchaseWords(error, transloco, own) ?? apiSentence(error, transloco.translate('purchasing_action_failed'));
}

/** The addresses whose refusals are these: elsewhere the same code can be about another thing (`already_reversed`). */
const PURCHASE_CALLS =
	/\/admin\/(purchases|purchase-orders|purchase-returns|suppliers|stock|stock-counts|stock-reports|opening-stock|settings\/(inventory|shop-details))(\/|\?|$)/;

/** An expense bill's, and those of what a supplier was paid in advance. */
const EXPENSE_BILL_CALLS = /\/admin\/(expense-bills|suppliers\/[^/]+\/(prepayments|advances|prepaid-use))(\/|\?|$)/;

const SELF_INVOICE_CALLS = /\/admin\/accounts\/(self-invoices|payment-vouchers)(\/|\?|$)/;

/** `purchaseWords` for the admin's one toast (`ErrorService`): null for a call that is not to purchases or stock. */
export function purchaseCallWords(error: unknown, transloco: Words): string | null {
	const { url } = (error ?? {}) as { url?: unknown };
	const own = EXPENSE_BILL_CALLS.test(String(url))
		? EXPENSE_BILL
		: SELF_INVOICE_CALLS.test(String(url))
			? SELF_INVOICE
			: null;
	return own || PURCHASE_CALLS.test(String(url)) ? purchaseWords(error, transloco, own) : null;
}

/** One issue of an answer that names several lines or fields, for the words beside each of them. */
export const issueRefusal = (issue: ApiIssue, transloco: Words): string =>
	purchaseRefusal({ error: { issues: [{ ...issue, path: [issue.code] }] } }, transloco);

/** The words beside each field or line of a form, by the name the API gave it (its code when it named none). */
export function fieldRefusals(error: unknown, transloco: Words): Record<string, string> {
	return Object.fromEntries(
		apiIssues(error).map((issue) => [issue.target ?? issue.code, issueRefusal(issue, transloco)]),
	);
}

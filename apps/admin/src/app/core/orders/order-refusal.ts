import { apiSentence, refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { invoiceProblemKey } from '@core/accounts/invoices.gateway';
import { refundProblemKey } from '@core/accounts/refund-vouchers.gateway';
import { returnProblemKey } from '@core/accounts/returns.gateway';
import { apiIssueParams, apiIssues } from '@core/purchasing/purchasing-format';
import { addressRefusalWords } from '@shared/util/address-refusal';
import { countryName } from '@shared/util/country-names';
import { placeRefusalKey } from '@shared/util/place-refusal';
import { saidRefusal } from '@shared/util/said-refusals';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * A refusal of an order step as the API sends it (`{ error: { issues: [{ code, params }] } }`): its code, which is
 * what the screens' words are found by, and the plain values the server put beside it (a SKU, a permission).
 * A network failure, or a body with no issue, gives an empty code.
 */
export interface OrderRefusal {
	code: string;
	params: Readonly<Record<string, string | number>>;
}

export function orderRefusal(error: unknown): OrderRefusal {
	return { code: apiIssues(error)[0]?.code ?? '', params: apiIssueParams(error) };
}

/** Order refusals whose words are not under `ord_problem_<code>`: a screen said the same thing before. */
export const ORDER_NAMED: Readonly<Record<string, string>> = {
	country_not_offered: 'country_not_offered',
	gateway_not_configured: 'ord_request_problem_gateway_not_configured',
	invoice_address_after_invoice: 'ord_invoice_address_locked',
	location_out_of_scope: 'location_problem_location_out_of_scope',
	location_unknown: 'counter_problem_location_unknown',
	money_left_none: 'gb_none',
	order_changed: 'ord_problem_stale_revision',
	order_not_found: 'sn_problem_order_not_found',
	payment_dispute_payment_open: 'ret_problem_payment_dispute_payment_open',
	payment_missing: 'undo_problem_payment_not_found',
	payment_not_found: 'undo_problem_payment_not_found',
	product_variant_missing: 'setup_problem_product_variant_missing',
	receipt_card_needs_machine: 'ret_problem_payment_dispute_card_needs_machine',
	refund_cancel_needs_cancel_and_refund: 'rf_problem_refund_cancel_needs_cancel_and_refund',
	refund_cancel_needs_credit_note: 'rf_problem_refund_cancel_needs_credit_note',
	refund_customer_account_business_only: 'ret_problem_refund_customer_account_business_only',
	request_being_made: 'ord_request_problem_being_made',
	stock_out_swap_no_spare: 'sn_problem_stock_out_swap_no_spare',
	tax_invoices_off: 'sn_invoices_off',
};

/** Refusals that name a reason beside the code: the words of each reason, which the code's sentence holds as `{{why}}`. */
export const ORDER_REASONS: Readonly<Record<string, string>> = {
	credit_refused: 'ord_credit_refusal_',
	delivery_not_allowed: 'ord_delivery_refused_',
	message_unavailable: 'ord_send_unavailable_',
	method_off: 'ord_method_off_',
	status_blocked: 'ord_block_',
};

type Words = Pick<TranslocoService, 'translate' | 'getActiveLang'>;

/** What an order's sentences name besides figures: the reason, a status and a country, each as the screens call it. */
function namesIn(error: unknown, transloco: Words): Record<string, string> {
	const { code, params } = orderRefusal(error);
	const reasons = ORDER_REASONS[code];
	const { reason, status, countryCode } = params;
	return {
		...(reasons && reason ? { why: transloco.translate(`${reasons}${reason}`) } : {}),
		...(status ? { status: transloco.translate(`ord_status_${status}`) } : {}),
		...(countryCode ? { country: countryName(String(countryCode), transloco.getActiveLang()) } : {}),
	};
}

/** A disputed payment, a refund PayPal made by itself, or a refund voucher, refused: the key of its words. */
function moneyBackKey(code: string): { key: string; params: Record<string, string> } | null {
	const key = /^(payment_dispute|paypal_refund)_/.test(code) ? `ret_problem_${code}` : refundProblemKey(code);
	return key ? { key, params: {} } : null;
}

/**
 * Why a step on an order was refused, in the reader's language, or null when the answer has no words here: the place
 * guard's refusals, the screen's own words (`own`), the ones every order page shares, the books' (a locked month, cash
 * that is not there), an address's (which of its boxes is wrong), then those of the order's papers (its tax invoice,
 * returns, credit notes and refunds). The words of every code the order services send are kept by
 * `pnpm check:refusal-words`.
 */
export function orderWords(error: unknown, transloco: Words, own: string | null = null): string | null {
	const say = (key: string, params?: Record<string, string>): string => transloco.translate(key, params);
	const place = placeRefusalKey(error);
	if (place) return say(place);
	for (const prefix of own ? [own, 'ord_problem_'] : ['ord_problem_']) {
		const { key, params } = refusalWords(error, prefix, say, { named: ORDER_NAMED, failed: '' });
		if (key) return say(key, { ...params, ...namesIn(error, transloco) });
	}
	const address = addressRefusalWords(error, transloco);
	if (address) return address;
	const code = refusalCode(error);
	const paper = invoiceProblemKey(code) ?? returnProblemKey(code) ?? moneyBackKey(code);
	const words = paper && say(paper.key, paper.params);
	return words && words !== paper.key ? words : null;
}

/**
 * `orderWords`, else the words every page has for the code (an address we can't use), else the API's own sentence for a
 * code this admin doesn't know, else "that didn't work" (`failed`).
 */
export function orderProblem(
	error: unknown,
	transloco: Words,
	own: string | null = null,
	failed = 'ord_action_failed',
): string {
	const said = orderWords(error, transloco, own) ?? saidRefusal(error, transloco);
	return said ?? apiSentence(error, transloco.translate(failed));
}

/** A refusal already in words, for the reason pop-up, which shows the sentence it is handed. */
export const refusedAs = (words: string): Error => Object.assign(new Error(words), { error: { message: words } });

/** A step the reason pop-up runs: a refusal reaches it as its sentence (`orderProblem`), never as a code. */
export async function inOrderWords<T>(transloco: Words, step: () => Promise<T>): Promise<T> {
	try {
		return await step();
	} catch (error) {
		throw refusedAs(orderProblem(error, transloco));
	}
}

/** An order's own addresses, and those of its papers: elsewhere the same code can be about another thing. */
const ORDER_CALLS =
	/\/admin\/(orders|returns|disputes|accounts\/(invoices|(credit|debit)-notes|refund-vouchers))(\/|\?|$)/;

/** `orderWords` for the admin's one toast (`ErrorService`): null for a call that is not to an order or its papers. */
export function orderCallWords(error: unknown, transloco: Words): string | null {
	const { url } = (error ?? {}) as { url?: unknown };
	return ORDER_CALLS.test(String(url)) ? orderWords(error, transloco) : null;
}

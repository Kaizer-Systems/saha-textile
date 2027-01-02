import { shippedWords } from '@core/accounts/shipped-words.testing';

const KEYS =
	/^((ord|ord_request|ord_close|ord_rupees|undo|counter|sn|ret|rf|inv|accounts|location)_problem_|ord_(block|status|method_off|credit_refusal|send_unavailable|delivery_refused)_|ord_(action|quote)_failed$|ord_request_not_sent$|ord_invoice_address_locked$|setup_problem_product_variant_missing$|addr_|refused_|ord_pin_unknown$|gb_|books_|country_not_offered$|sn_invoices_off$|cn_undo_(problem_|failed$))/;

/** For specs only: the refusals of an order's steps, its papers' and the books', in the sentences the admin ships. */
export const ORDER_REFUSALS = { en: shippedWords('en', KEYS), bn: shippedWords('bn', KEYS) };

/** For specs only: a refused step as the order services answer it, its English sentence beside the code. */
export const refusedOrder = (code: string, params: Record<string, string | number> = {}, message = 'In English') => ({
	error: { error: { issues: [{ path: 'id', code, message, params }] } },
});

type Say = (key: string, params?: Record<string, unknown>) => string;

/**
 * For specs only: `translate` of a stand-in that says each refusal as the admin ships it in English. Every other word is
 * left to the spec's own `other` (its key, when it gives none).
 */
export const saysRefusals =
	(other: Say = (key) => key): Say =>
	(key, params = {}) => {
		const words = /_problem_|^books_|_locked$|^sn_invoices_off$/.test(key) ? ORDER_REFUSALS.en[key] : undefined;
		return (
			words?.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => String(params[name] ?? '')) ??
			other(key, params)
		);
	};

import { shippedWords } from '@core/accounts/shipped-words.testing';

const KEYS =
	/^((pur|purchase|pr|sa|count|location|accounts|mbx)_problem_|books_|bill_seen_|void_moved_|unit_metres$|purchasing_action_failed$|inbox_(from_rejected|gmail_unavailable|needs_reconnect)$)/;

/** For specs only: the refusals of purchases and stock, and the books', in the sentences the admin ships. */
export const PURCHASE_REFUSALS = { en: shippedWords('en', KEYS), bn: shippedWords('bn', KEYS) };

/** For specs only: a refused step as the purchases services answer it, its English sentence beside the code. */
export const refusedPurchase = (
	code: string,
	params: Record<string, string | number> = {},
	target: string | null = null,
	message = 'In English',
) => ({
	error: { error: { issues: [{ path: target ? [code, target] : [code], code, message, params }] } },
});

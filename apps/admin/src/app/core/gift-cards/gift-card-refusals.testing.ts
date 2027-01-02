import { shippedWords } from '@core/accounts/shipped-words.testing';

const KEYS = /^((gc_refusal|gd_refused|accounts_problem|books|ord_problem_gift_card)_|ship_err_stale_revision$)/;

/** For specs only: the gift card refusals, and the books', in the sentences the admin ships. */
export const GIFT_CARD_REFUSALS = { en: shippedWords('en', KEYS), bn: shippedWords('bn', KEYS) };

/** For specs only: a refused step as the API answers it, its English text beside the code. */
export const refusedGiftCard = (
	code: string,
	params: Record<string, string | number> = {},
	message = 'In English',
) => ({
	error: { error: { issues: [{ code, message, params }] } },
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const words = (lang: 'en' | 'bn'): Record<string, string> =>
	Object.fromEntries(
		Object.entries(
			JSON.parse(readFileSync(resolve(`public/assets/i18n/${lang}.json`), 'utf8')) as Record<string, string>,
		).filter(([key]) => /^(gc_refusal|gd_refused|accounts_problem|books|ord_problem_gift_card)_/.test(key)),
	);

/** For specs only: the gift card refusals, and the books', in the sentences the admin ships. Any other word stays its key. */
export const GIFT_CARD_REFUSALS = { en: words('en'), bn: words('bn') };

/** For specs only: a refused step as the API answers it, its English text beside the code. */
export const refusedGiftCard = (
	code: string,
	params: Record<string, string | number> = {},
	message = 'In English',
) => ({
	error: { error: { issues: [{ code, message, params }] } },
});

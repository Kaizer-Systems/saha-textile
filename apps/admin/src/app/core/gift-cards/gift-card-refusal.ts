import { refusalWords } from '@core/accounts/books-refusal';
import { apiIssueParams } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';

/** Refusals of the gift card pages whose words are not under `gc_refusal_<code>`. */
export const GIFT_CARD_NAMED: Readonly<Record<string, string>> = {
	gift_card_kept_on_cancel: 'ord_problem_gift_card_kept_on_cancel',
	stale_revision: 'ship_err_stale_revision',
};

/** What a design's picture is refused for. The answer names the size it must have; other areas use these codes too. */
export const PICTURE_NAMED: Readonly<Record<string, string>> = {
	not_png_or_jpg: 'gd_refused_kind',
	too_large: 'gd_refused_large',
	wrong_shape: 'gd_refused_shape',
	too_small: 'gd_refused_shape',
};

/**
 * Why a gift card step was refused, in the reader's language: a card, an occasion, a design or its picture, the
 * settings, or the books of a refund to the buyer. Null when the answer has no words here, for the page to say its own
 * "that didn't work": the API's English sentence and a bare code are never shown.
 */
export function giftCardRefusal(error: unknown, transloco: Pick<TranslocoService, 'translate'>): string | null {
	const named = 'needWidth' in apiIssueParams(error) ? { ...GIFT_CARD_NAMED, ...PICTURE_NAMED } : GIFT_CARD_NAMED;
	const say = (word: string, values?: Record<string, string>): string => transloco.translate(word, values);
	const { key, params } = refusalWords(error, 'gc_refusal_', say, { named, failed: '' });
	return key ? say(key, params) : null;
}

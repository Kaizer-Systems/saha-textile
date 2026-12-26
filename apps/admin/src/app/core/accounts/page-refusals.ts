import { purchaseWords } from '@core/purchasing/purchase-refusal';
import { placeRefusalKey } from '@shared/util/place-refusal';

import { apiSentence, refusalWords } from './books-refusal';

import type { TranslocoService } from '@jsverse/transloco';

/** Refusals of businesses, price zones, coupons and order settings whose words are not under `setup_problem_<code>`. */
export const SETUP_NAMED: Readonly<Record<string, string>> = {
	country_not_offered: 'country_not_offered',
	offers_not_for_businesses: 'cpn_problem_offers_not_for_businesses',
	product_missing: 'ord_problem_product_missing',
	product_tag_missing: 'prod_problem_product_tag_missing',
	setoff_switched_off: 'biz_setoff_switched_off',
	stale_revision: 'ship_err_stale_revision',
	supplier_side_unavailable: 'pur_problem_part_not_set_up',
	welcome_coupon_taken: 'cpn_problem_welcome_coupon_taken',
};

type Words = Pick<TranslocoService, 'translate'>;

/** One group of pages and how a step refused there is said. */
export interface RefusingPages {
	/** A code's word key is this and the code. */
	prefix: string;
	/** The codes whose key is another. */
	named: Readonly<Record<string, string>>;
	/** The addresses its services answer. */
	calls: RegExp;
	/** Said when nothing else is known. */
	failed: string;
	/** Asked last, for a step that another group's services check too. */
	also?: (error: unknown, transloco: Words) => string | null;
}

/**
 * Businesses, price zones, coupons and order settings (a business's own orders, receipts and addresses are an order's).
 * A business that also sells to us is checked as a supplier is (its GSTIN, its papers), in the purchases' words.
 */
export const SETUP_PAGES: RefusingPages = {
	prefix: 'setup_problem_',
	named: SETUP_NAMED,
	calls: /\/admin\/((coupons|zones|order-settings)(\/|\?|$)|businesses(\/[^/?]+(\/(standing|zone|ledger|documents\/.+|set-off-setting|balances))?)?(\?|$))/,
	failed: 'ord_action_failed',
	also: purchaseWords,
};

/** Every group, for a call's address (`pageCallWords`). */
const PAGES: readonly RefusingPages[] = [SETUP_PAGES];

/**
 * Why a step on one of these pages was refused, in the reader's language, or null when the answer has no words here:
 * the place guard's, the pages' own, then the books' (a locked month, cash that is not there). `pnpm check:refusal-words`
 * keeps the words of every code their services send.
 */
export function pageWords(error: unknown, transloco: Words, pages: RefusingPages): string | null {
	const say = (key: string, params?: Record<string, string>): string => transloco.translate(key, params);
	const place = placeRefusalKey(error);
	if (place) return say(place);
	const { key, params } = refusalWords(error, pages.prefix, say, { named: pages.named, failed: '' });
	return key ? say(key, params) : (pages.also?.(error, transloco) ?? null);
}

/** `pageWords`, else the API's own sentence for a code this admin doesn't know, else that the step `failed`. */
export function pageProblem(error: unknown, transloco: Words, pages: RefusingPages, failed = pages.failed): string {
	return pageWords(error, transloco, pages) ?? apiSentence(error, transloco.translate(failed));
}

/** `pageWords` for the admin's one toast (`ErrorService`), by the address that refused; null for any other call. */
export function pageCallWords(error: unknown, transloco: Words): string | null {
	const { url } = (error ?? {}) as { url?: unknown };
	const pages = PAGES.find(({ calls }) => calls.test(String(url)));
	return pages ? pageWords(error, transloco, pages) : null;
}

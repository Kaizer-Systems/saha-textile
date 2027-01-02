import { lostCodeOf } from '@saha-textile/http-transport';

import { lengthText } from '@core/catalog/metre-length';

import { apiIssue } from './api-issue';
import { refusedCountry } from './country-rows';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * Refusals said the same way on every page of the shop, each by its own words `refused_<code>`: something that was
 * deleted or taken out meanwhile, in another tab or by the shop, a PDF that couldn't be made, a form that was saved
 * already (`once_…`, which the form itself says), a piece the bag can't take, or an address we can't use. The one notice
 * for a failed call says the others (`ErrorService`). `pnpm check:refusal-words` reads this list and the one below.
 * The admin has such a file too, `said-refusals.ts`, whose functions answer differently: the component book checks the types
 * of both apps together and finds a shared file by its name, so the two names differ.
 */
export const SAID_REFUSALS: ReadonlySet<string> = new Set([
	'address_not_found',
	'alt_mobile_invalid',
	'bundle_incomplete',
	'cart_line_not_found',
	'customer_not_found',
	'document_too_large',
	'document_too_slow',
	'free_choice_needed',
	'gift_card_one_per_line',
	'measurement_out_of_range',
	'measurements_required',
	'mobile_invalid',
	'no_price',
	'once_key_missing',
	'once_saved_already',
	'once_saved_already_unnumbered',
	'once_saved_removed',
	'once_still_saving',
	'pin_state_mismatch',
	'postal_code_required',
	'postal_code_shape',
	'product_not_found',
	'review_not_found',
	'size_needed',
	'state_not_in_country',
	'state_required',
	'too_many_pieces',
	'unknown_country',
	'unknown_option',
	'variant_not_found',
]);

/** The refusals whose sentence stands under another key. */
export const SAID_NAMED: Readonly<Record<string, string>> = {
	address_missing: 'chk_saved_address_removed',
	below_shortest_cut: 'length_below_cut',
	bundle_not_on_sale: 'bundle_not_on_sale',
	country_not_offered: 'country_not_offered',
	currency_unknown: 'chk_pay_off_noGateway',
	mobile_india_ten_digits: 'gc_refusal_gift_card_recipient_mobile_india',
	// The note under the PIN code's box says the same.
	pin_unknown: 'ord_pin_unknown',
	saved_address_incomplete: 'chk_saved_address_incomplete',
	stock_limit: 'cart_stock_limit',
	unknown_variant: 'refused_unknown_option',
};

/**
 * The refusals about one product of a bag that may hold several: `refused_<code>_named` says which one, when the refusal
 * gives its name.
 */
export const PRODUCT_REFUSALS: ReadonlySet<string> = new Set([
	'bundle_incomplete',
	'free_choice_needed',
	'measurement_out_of_range',
	'measurements_required',
	'no_price',
	'size_needed',
	'unknown_option',
	'unknown_variant',
]);

/** The figure a sentence can't do without, by the name the refusal sends it under. */
const FIGURES: Readonly<Record<string, string>> = { below_shortest_cut: 'cutTenths', too_many_pieces: 'most' };

/** A refusal in the reader's words: the word key, and the values its sentence names. */
export interface SaidRefusal {
	key: string;
	params: Readonly<Record<string, string | number>>;
}

/**
 * What a refusal is called in the shop's words, by the code of its first issue: the one place that turns a code into its
 * sentence. The figures (the most pieces, the shortest cut) and the names come with the refusal. A call that got no answer
 * has its words here too (`LostAnswerInterceptor`). Null for a code without words and for any other failure: the page
 * then says its own general sentence, never the code.
 */
export function saidRefusal(
	error: unknown,
	transloco: Pick<TranslocoService, 'translate' | 'getActiveLang'>,
): SaidRefusal | null {
	const lost = lostCodeOf(error);
	if (lost) return { key: lost, params: {} };
	const { code, params } = apiIssue(error);
	const key = SAID_NAMED[code] ?? (SAID_REFUSALS.has(code) ? `refused_${code}` : null);
	const figure = FIGURES[code];
	if (!key || (figure && params[figure] === undefined)) return null;
	if (code === 'country_not_offered') {
		const { country } = refusedCountry(error, transloco.getActiveLang());
		return country ? { key, params: { country } } : null;
	}
	if (code === 'below_shortest_cut')
		return { key, params: { cut: lengthText(Number(params['cutTenths']), transloco.translate('unit_m')) } };
	return { key: params['name'] && PRODUCT_REFUSALS.has(code) ? `${key}_named` : key, params };
}

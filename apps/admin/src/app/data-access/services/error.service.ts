import { isPlatformBrowser } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { type ApiErrorCode, lostCodeOf, readApiErrorCode, readApiErrorMessage } from '@saha-textile/http-transport';

import { booksWords } from '@core/accounts/books-refusal';
import { pageCallWords } from '@core/accounts/page-refusals';
import { cashRefusalKey } from '@core/cash/cash-refusal';
import { categoryUses } from '@core/catalog/category-in-use';
import { setRefusalKey } from '@core/catalog/set-refusal';
import { counterRefusalKey, leafProblem } from '@core/counter/counter-refusal';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { orderCallWords } from '@core/orders/order-refusal';
import { billSeenKey } from '@core/purchasing/bill-seen';
import { purchaseCallWords } from '@core/purchasing/purchase-refusal';
import { apiIssueParams, apiIssues } from '@core/purchasing/purchasing-format';
import { addressRefusalWords } from '@shared/util/address-refusal';
import { countryName } from '@shared/util/country-names';
import { placedRecordKey, placeRefusalKey } from '@shared/util/place-refusal';
import { saidRefusalKey } from '@shared/util/said-refusals';

/**
 * Refusals every screen words the same way, by the code of the API's first issue: the product save's two field
 * rules (a price changed without Change prices; a product put live, taken off the shop or hidden without its
 * permission) and its checks that a live product can still be sold and invoiced (no selling price; a code with no GST rate,
 * or none), a category that is gone, or can't be deleted while categories or products are still in it or anything
 * still names it, a product tag that has a name already taken, was changed by someone else first, or is gone, a saved
 * order setting that cannot be read, so what needs it waits, and a form that was saved already, is still being saved,
 * or sent no once-only key. The place guard's refusals are found by `placeRefusalKey`.
 */
const CODED_WORDS: Readonly<Record<string, string>> = {
	product_price_not_allowed: 'prod_problem_product_price_not_allowed',
	product_publish_not_allowed: 'prod_problem_product_publish_not_allowed',
	product_hsn_no_rate: 'prod_problem_product_hsn_no_rate',
	product_hsn_missing: 'prod_problem_product_hsn_missing',
	product_no_price: 'prod_problem_product_no_price',
	addon_template_in_use: 'prod_problem_addon_template_in_use',
	addon_template_missing: 'prod_problem_addon_template_missing',
	product_category_missing: 'prod_problem_product_category_missing',
	category_has_children: 'prod_problem_category_has_children',
	category_is_second_parent: 'prod_problem_category_is_second_parent',
	category_has_products: 'prod_problem_category_has_products',
	category_in_use: 'prod_problem_category_in_use',
	product_tag_not_found: 'prod_problem_product_tag_not_found',
	product_tag_name_taken: 'prod_problem_product_tag_name_taken',
	product_tag_changed: 'prod_problem_product_tag_changed',
	product_tag_missing: 'prod_problem_product_tag_missing',
	// Settings, Countries we don't offer: an address, account, supplier or gift card names a country on that list.
	country_not_offered: 'country_not_offered',
	order_settings_unreadable: 'order_settings_unreadable',
	once_key_missing: 'refused_once_key_missing',
	once_still_saving: 'refused_once_still_saving',
	once_saved_already: 'refused_once_saved_already',
	once_saved_already_unnumbered: 'refused_once_saved_already_unnumbered',
	once_saved_removed: 'refused_once_saved_removed',
};

/**
 * What a failure says that carries no reason, by its kind. The API says no more than that about a right that is missing,
 * a try too many, an address typed wrongly and a fault of its own.
 */
const GENERAL_WORDS: Readonly<Partial<Record<ApiErrorCode, string>>> = {
	bad_request: 'answer_bad_request',
	conflict: 'answer_conflict',
	forbidden: 'answer_forbidden',
	internal: 'something_went_wrong_please_try_again',
	not_found: 'answer_not_found',
	payload_too_large: 'answer_payload_too_large',
	rate_limited: 'too_many_tries_wait',
	unsupported_media_type: 'answer_unsupported_media_type',
};

/** The words that come before those of an area: that no answer came, the place guard's, and the ones in `CODED_WORDS`. */
const firstWordsKey = (error: unknown): string | null =>
	lostCodeOf(error) ?? placeRefusalKey(error) ?? CODED_WORDS[apiIssues(error)[0]?.code ?? ''] ?? null;

/** The word key of a failure that has the same words on every screen; null for any other. */
export function codedRefusalKey(error: unknown): string | null {
	return firstWordsKey(error) ?? saidRefusalKey(error);
}

/**
 * What a refusal's words need. A country it names, and what still names a category (`uses`), are said in the page's
 * language.
 */
function refusalWords(error: unknown, transloco: TranslocoService): Record<string, string | number> {
	const params = apiIssueParams(error);
	const code = params['countryCode'];
	if (typeof code === 'string') return { ...params, country: countryName(code, transloco.getActiveLang()) };
	if (apiIssues(error)[0]?.code !== 'category_in_use') return params;
	return { uses: categoryUses(error, (key, values) => transloco.translate(key, values)) };
}

/**
 * Turns a failed request into a sentence worth showing someone.
 *
 * The parsing itself lives in `@saha-textile/http-transport`, beside the envelope it reads.
 * This file used to hold its own copy, and so did the other app — the two drifted into two
 * different bugs (one returned `''` and toasted an empty box; the other read the wrong nesting
 * and only ever said "Something Went Wrong"). One implementation, imported twice, is what stops
 * that recurring.
 */
@Injectable({
	providedIn: 'root',
})
export class ErrorService {
	private readonly platformId = inject<Object>(PLATFORM_ID);
	private readonly transloco = inject(TranslocoService, { optional: true });

	/** The reason of a failed call in the reader's language; `failed` names the words of one that gave no reason at all. */
	getClientErrorMessage(error: unknown, failed = 'something_went_wrong_please_try_again'): string {
		const transloco = this.transloco;
		// A form says what to do with what was typed; to a page that only reads, the lost connection is the whole story.
		const ofForm = (lostCodeOf(error) ?? 'no_answer_again') !== 'no_answer_again';
		// `navigator` does not exist during SSR, so it is reached only in a browser.
		if (isPlatformBrowser(this.platformId) && navigator.onLine === false && !ofForm) {
			return transloco?.translate('no_internet_connection') ?? 'No internet connection.';
		}

		// A day that may not be used says why, and which days work.
		const day = transloco && dateRefusal(error, (key, params) => transloco.translate(key, params));
		if (day) return day;
		// A refusal with one set of words for every screen (a location the person can only look at, a figure that
		// needs every location, a product price or live state they may not change) is shown in the reader's language.
		const coded = firstWordsKey(error);
		if (transloco && coded) return transloco.translate(coded, refusalWords(error, transloco));
		// An address says which of its boxes is wrong, and why.
		const address = transloco && addressRefusalWords(error, transloco);
		if (address) return address;
		const message = readApiErrorMessage(error);
		if (!message) return transloco?.translate(failed) ?? 'Something went wrong. Please try again.';
		if (!transloco) return message;
		const values = apiIssueParams(error);
		// A leaf of a paper book, the cash pages, the counter, a supplier's bill that is already in the books and a set's
		// save send codes with words of their own.
		const own =
			leafProblem(error, (key, params) => transloco.translate(key, params)) ??
			cashRefusalKey(message, values) ??
			counterRefusalKey(message, values) ??
			billSeenKey(message) ??
			setRefusalKey(message);
		if (own) return transloco.translate(own.key, own.params);
		// Gift card codes are found on any page. For one with shared words, only the gift card screens keep their own: they
		// ask to choose another customer, which means nothing on the customer's own page.
		const shared = saidRefusalKey(error);
		const itsPages =
			(shared ? null : giftCardRefusal(error, transloco)) ??
			purchaseCallWords(error, transloco) ??
			orderCallWords(error, transloco) ??
			pageCallWords(error, transloco);
		if (itsPages) return itsPages;
		// A step the books refused carries a code, shown in words (Postings and Convert brief AP2): with a sentence beside
		// it, it was found above by its code.
		const placed = placedRecordKey(error) ?? shared;
		if (placed) return transloco.translate(placed, values);
		const kind = readApiErrorCode(error);
		const general = kind && GENERAL_WORDS[kind];
		if (general) {
			const words = transloco.translate(general);
			// Before the language file has come, Transloco answers with the key: the API's own sentence is better.
			return words === general ? message : words;
		}
		return booksWords(message, (key, params) => transloco.translate(key, params), values);
	}

	getServerErrorMessage(error: HttpErrorResponse): string {
		return readApiErrorMessage(error) ?? error.message;
	}
}

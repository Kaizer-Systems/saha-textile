import { isPlatformBrowser } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { readApiErrorMessage } from '@saha-textile/http-transport';

import { booksWords } from '@core/accounts/books-refusal';
import { pageCallWords } from '@core/accounts/page-refusals';
import { cashRefusalKey } from '@core/cash/cash-refusal';
import { setRefusalKey } from '@core/catalog/set-refusal';
import { counterRefusalKey, leafProblem } from '@core/counter/counter-refusal';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { giftCardRefusal } from '@core/gift-cards/gift-card-refusal';
import { orderCallWords } from '@core/orders/order-refusal';
import { billSeenKey } from '@core/purchasing/bill-seen';
import { purchaseCallWords } from '@core/purchasing/purchase-refusal';
import { apiIssueParams, apiIssues } from '@core/purchasing/purchasing-format';
import { countryName } from '@shared/util/country-names';
import { placedRecordKey, placeRefusalKey } from '@shared/util/place-refusal';

/**
 * Refusals every screen words the same way, by the code of the API's first issue: the product save's two field
 * rules (a price changed without Change prices; a product put live, taken off the shop or hidden without its
 * permission) and its checks that a live product can still be sold and invoiced (no selling price; a code with no GST rate,
 * or none), a category that is gone, or can't be deleted while categories or products are still in it, a product tag that has a name
 * already taken, was changed by someone else first, or is gone, and a saved order setting that cannot be read, so what
 * needs it waits. The place guard's refusals are found by `placeRefusalKey`.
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
	product_tag_not_found: 'prod_problem_product_tag_not_found',
	product_tag_name_taken: 'prod_problem_product_tag_name_taken',
	product_tag_changed: 'prod_problem_product_tag_changed',
	product_tag_missing: 'prod_problem_product_tag_missing',
	// Settings, Countries we don't offer: an address, account, supplier or gift card names a country on that list.
	country_not_offered: 'country_not_offered',
	order_settings_unreadable: 'order_settings_unreadable',
};

/** The word key of a refusal that has the same words on every screen; null for any other failure. */
export function codedRefusalKey(error: unknown): string | null {
	return placeRefusalKey(error) ?? CODED_WORDS[apiIssues(error)[0]?.code ?? ''] ?? null;
}

/** What a refusal's words need; a country it names is said in the page's language. */
function refusalWords(error: unknown, lang: string): Record<string, string | number> {
	const params = apiIssueParams(error);
	const code = params['countryCode'];
	return typeof code === 'string' ? { ...params, country: countryName(code, lang) } : params;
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

	getClientErrorMessage(error: unknown): string {
		const transloco = this.transloco;
		// `navigator` does not exist during SSR, so it is reached only in a browser.
		if (isPlatformBrowser(this.platformId) && navigator.onLine === false) {
			return transloco?.translate('no_internet_connection') ?? 'No internet connection.';
		}

		// A day that may not be used says why, and which days work.
		const day = transloco && dateRefusal(error, (key, params) => transloco.translate(key, params));
		if (day) return day;
		// A refusal with one set of words for every screen (a location the person can only look at, a figure that
		// needs every location, a product price or live state they may not change) is shown in the reader's language.
		const coded = codedRefusalKey(error);
		if (transloco && coded) return transloco.translate(coded, refusalWords(error, transloco.getActiveLang()));
		const message = readApiErrorMessage(error);
		if (!message)
			return (
				transloco?.translate('something_went_wrong_please_try_again') ??
				'Something went wrong. Please try again.'
			);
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
		const itsPages =
			giftCardRefusal(error, transloco) ??
			purchaseCallWords(error, transloco) ??
			orderCallWords(error, transloco) ??
			pageCallWords(error, transloco);
		if (itsPages) return itsPages;
		// A step the books refused carries a code, shown in words (Postings and Convert brief AP2): with a sentence beside
		// it, it was found above by its code.
		const placed = placedRecordKey(error);
		if (placed) return transloco.translate(placed);
		return booksWords(message, (key, params) => transloco.translate(key, params), values);
	}

	getServerErrorMessage(error: HttpErrorResponse): string {
		return readApiErrorMessage(error) ?? error.message;
	}
}

import { isPlatformBrowser } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { type ApiErrorCode, lostCodeOf, readApiErrorCode, readApiErrorMessage } from '@saha-textile/http-transport';

import { saidRefusal, type SaidRefusal } from '@shared/util/shop-refusals';

/** The kinds of failure the shop's words are keyed by. A sign-in that ran out belongs to the auth interceptor. */
const GENERAL_WORDS: ReadonlySet<ApiErrorCode> = new Set([
	'bad_request',
	'conflict',
	'forbidden',
	'internal',
	'not_found',
	'payload_too_large',
	'rate_limited',
	'unsupported_media_type',
]);

/** A code by itself, which a request check sends as its message: it says nothing to a shopper. */
const BARE_CODE = /^[a-z0-9]+(_[a-z0-9]+)+$/;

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
		const lost = lostCodeOf(error);
		// A form says what to do with what was typed; to a page that only reads, the lost connection is the whole story.
		const ofForm = (lost ?? 'no_answer_again') !== 'no_answer_again';
		// `navigator` does not exist during SSR, so it is reached only in a browser.
		if (isPlatformBrowser(this.platformId) && navigator.onLine === false && !ofForm) {
			return this.words('no_internet_connection', 'No internet connection.');
		}
		if (lost) return this.words(lost, 'No answer came. Try again.');

		const message = readApiErrorMessage(error);
		if (message === null) return this.words(failed, 'Something went wrong. Please try again.');
		const kind = readApiErrorCode(error);
		const general = kind && GENERAL_WORDS.has(kind) ? kind : BARE_CODE.test(message) ? 'bad_request' : null;
		const said = this.transloco && saidRefusal(error, this.transloco);
		const key = said?.key ?? general;
		return key ? this.words(key, message, said?.params) : message;
	}

	/** The words of a key; `otherwise` before the language file has come, when Transloco answers with the key itself. */
	private words(key: string, otherwise: string, params: SaidRefusal['params'] = {}): string {
		const words = this.transloco?.translate(key, params);
		return !words || words === key ? otherwise : words;
	}

	getServerErrorMessage(error: HttpErrorResponse): string {
		return readApiErrorMessage(error) ?? error.message;
	}
}

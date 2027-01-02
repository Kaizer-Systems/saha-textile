import { HttpErrorResponse } from '@angular/common/http';
import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';

import { LOST_SENTENCES, noAnswer } from '@shared/util/lost-calls.testing';
import { spoken } from '@shared/util/shop-refusals.testing';

import { ErrorService } from './error.service';
import bn from '../../../../public/assets/i18n/bn.json';

/**
 * Every wrong answer here is a STRING, which is why the bug survived so long: a blank toast and
 * a generic toast both look like "the app said something". These assert the specific sentence.
 */

function service(platform: 'browser' | 'server' = 'browser'): ErrorService {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [ErrorService, { provide: PLATFORM_ID, useValue: platform }],
	});
	return TestBed.inject(ErrorService);
}

/** Exactly what Angular hands a subscriber for one of our error responses. */
const httpError = (payload: Record<string, unknown>, status = 400) =>
	new HttpErrorResponse({ status, error: { error: payload } });

describe('ErrorService', () => {
	/**
	 * The payload sits two levels down — `httpError.error.error.message`. Reading one level, the
	 * obvious-looking path, is `undefined` for every response this API sends.
	 */
	it('reads the message through both layers of the envelope', () => {
		const message = service().getClientErrorMessage(
			httpError({ code: 'bad_request', message: 'That is the only way left to sign in.', issues: [] }),
		);

		expect(message).toBe('That is the only way left to sign in.');
	});

	/** For a rejected field the envelope says "Request validation failed."; the issue says why. */
	it('prefers a validation issue over the envelope message', () => {
		const message = service().getClientErrorMessage(
			httpError({
				code: 'validation_failed',
				message: 'Request validation failed.',
				issues: [{ path: ['password'], message: 'Use at least 12 characters.' }],
			}),
		);

		expect(message).toBe('Use at least 12 characters.');
	});

	/** The whole point: never the empty string that rendered as a blank outlined box. */
	it('never returns an empty message', () => {
		for (const input of [null, undefined, {}, new Error(''), httpError({}), httpError({ issues: [] })]) {
			expect(service().getClientErrorMessage(input).trim().length).toBeGreaterThan(0);
		}
	});

	/**
	 * Angular's own text reads "Http failure response for https://…: 500 Internal Server Error".
	 * That belongs in a log, not on screen.
	 */
	it('does not surface Angular transport text', () => {
		const raw = new HttpErrorResponse({ status: 500, url: 'https://localhost:4000/thing' });

		const message = service().getClientErrorMessage(raw);

		expect(message).not.toContain('Http failure');
		expect(message).toBe('Something went wrong. Please try again.');
	});

	/**
	 * A dropped connection gives Angular an error whose `message` is the browser's own
	 * "Failed to fetch". It has a `.message` but is not our envelope, so it must not be shown.
	 */
	it('does not surface browser transport text either', () => {
		const dropped = new HttpErrorResponse({ status: 0, error: new TypeError('Failed to fetch') });

		expect(service().getClientErrorMessage(dropped)).toBe('Something went wrong. Please try again.');
	});

	/**
	 * `navigator` does not exist during SSR. The previous implementation read it bare, so this
	 * would have thrown on the server the moment the empty early-return was removed.
	 */
	it('does not touch navigator on the server', () => {
		// `code` is present because the real envelope always carries one — it is what marks the
		// payload as ours rather than the browser's.
		const refusal = httpError({ code: 'bad_request', message: 'Nope.' });

		expect(() => service('server').getClientErrorMessage(refusal)).not.toThrow();
		expect(service('server').getClientErrorMessage(refusal)).toBe('Nope.');
	});
});

describe('ErrorService, in the reader’s language', () => {
	const words = bn as Record<string, string>;
	const inBengali = (translate: (key: string) => string = (key) => words[key] ?? key): ErrorService => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [ErrorService, { provide: TranslocoService, useValue: { translate } }],
		});
		return TestBed.inject(ErrorService);
	};
	const gone = httpError(
		{
			code: 'validation_failed',
			message: 'Request validation failed.',
			issues: [{ path: ['address'], code: 'address_not_found', message: 'Address not found' }],
		},
		404,
	);

	it('says what is not there any more by its own words', () => {
		expect(inBengali().getClientErrorMessage(gone)).toBe(words['refused_address_not_found']);
	});

	it('puts the values a refusal carries into its sentence', () => {
		const issues = [{ path: ['quantity'], code: 'too_many_pieces', message: 'm', params: { most: 99 } }];
		const error = httpError({ code: 'bad_request', message: 'x', issues });
		const { translate } = spoken('bn');
		expect(inBengali(translate).getClientErrorMessage(error)).toBe(
			'একটি জিনিস কার্টে সর্বোচ্চ 99টি রাখা যায়। সংখ্যা কমান।',
		);
	});

	it.each(['bad_request', 'conflict', 'forbidden', 'internal', 'not_found', 'rate_limited'])(
		'says a failure of the kind %s that gives no reason',
		(code) => {
			const error = httpError({ code, message: 'The request could not be processed.', issues: [] });
			expect(inBengali().getClientErrorMessage(error)).toBe(words[code]);
		},
	);

	it('keeps the API’s sentence for a problem it has no words for, and for a kind it leaves to others', () => {
		const field = { path: ['phone'], code: 'custom', message: 'Type ten digits.' };
		const problem = httpError({ code: 'validation_failed', message: 'x', issues: [field] });
		expect(inBengali().getClientErrorMessage(problem)).toBe('Type ten digits.');
		const signIn = httpError({ code: 'unauthorized', message: 'Authentication is required.', issues: [] }, 401);
		expect(inBengali().getClientErrorMessage(signIn)).toBe('Authentication is required.');
	});

	it('says a request check’s bare code in general words', () => {
		const issues = [{ path: ['slug'], message: 'web_address_shape' }];
		const error = httpError({ code: 'validation_failed', message: 'x', issues });
		expect(inBengali().getClientErrorMessage(error)).toBe(words['bad_request']);
	});

	it('says a failure with no reason by the caller’s words, or the general ones', () => {
		expect(inBengali().getClientErrorMessage(new Error('x'))).toBe(words['something_went_wrong_please_try_again']);
		expect(inBengali().getClientErrorMessage(new Error('x'), 'review_photo_processing_failed')).toBe(
			words['review_photo_processing_failed'],
		);
	});

	it('says the browser is offline', () => {
		vi.stubGlobal('navigator', { onLine: false });
		expect(inBengali().getClientErrorMessage(gone)).toBe(words['no_internet_connection']);
		vi.unstubAllGlobals();
	});

	it.each(['en', 'bn'] as const)('says what to do when no answer came, in %s', (lang) => {
		const errors = inBengali(spoken(lang).translate);
		for (const [code, sentence] of Object.entries(LOST_SENTENCES))
			expect(errors.getClientErrorMessage(noAnswer(code as keyof typeof LOST_SENTENCES))).toBe(sentence[lang]);
		// Offline, a form still says what became of what was typed; a list says the connection is gone.
		vi.stubGlobal('navigator', { onLine: false });
		expect(errors.getClientErrorMessage(noAnswer('no_answer_once'))).toBe(LOST_SENTENCES.no_answer_once[lang]);
		expect(errors.getClientErrorMessage(noAnswer())).toBe(spoken(lang).translate('no_internet_connection'));
		vi.unstubAllGlobals();
	});

	it('keeps the English sentence until the language file has come', () => {
		expect(inBengali((key) => key).getClientErrorMessage(noAnswer('no_answer_save'))).toBe(
			'No answer came. Try again.',
		);
		expect(inBengali((key) => key).getClientErrorMessage(gone)).toBe('Address not found');
	});
});

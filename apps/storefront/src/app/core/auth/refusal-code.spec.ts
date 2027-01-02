import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpErrorResponse } from '@angular/common/http';

import { ApiErrorCode } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { noAnswer } from '@shared/util/lost-calls.testing';

import { refusalCode } from './refusal-code';

/**
 * The bug this guards against is a silent one.
 *
 * Every wrong reading here still returns a STRING — the fallback — so the screen shows a
 * plausible generic message and nothing looks broken. The only way to notice is to assert on
 * the specific code, which is what these do.
 */

/** Exactly what Angular hands a subscriber for a 400 from this API. */
const httpError = (payload: Record<string, unknown>) =>
	new HttpErrorResponse({ status: 400, error: { error: payload } });

describe('refusalCode', () => {
	/**
	 * `HttpErrorResponse.error` is the BODY and the body is `{ error: … }`, so the payload sits
	 * two levels down. Reading one level — the obvious-looking `httpError.error.code` — is
	 * `undefined` and falls through to the fallback without any error.
	 */
	it('reads the domain code through both layers of nesting', () => {
		const error = httpError({
			code: 'validation_failed',
			message: 'Request validation failed.',
			issues: [{ path: ['request'], message: 'That is the only way left to sign in', code: 'last_credential' }],
		});

		expect(refusalCode(error)).toBe('last_credential');
	});

	/**
	 * The issue code wins over the envelope code. The envelope's is the transport outcome the
	 * server's filter stamped on by status; preferring it would mean every domain refusal reads
	 * as `validation_failed`.
	 */
	it('prefers the issue code over the transport code', () => {
		const error = httpError({
			code: 'validation_failed',
			issues: [{ code: 'step_up_required' }],
		});

		expect(refusalCode(error)).toBe('step_up_required');
	});

	it('falls back to the transport code when there is no issue', () => {
		expect(refusalCode(httpError({ code: 'rate_limited', issues: [] }))).toBe('rate_limited');
	});

	it('accepts a body that some other layer already unwrapped', () => {
		expect(refusalCode({ error: { issues: [{ code: 'signup_identifier_taken' }] } })).toBe(
			'signup_identifier_taken',
		);
	});

	it('uses the caller fallback when the shape is nothing it recognises', () => {
		expect(refusalCode(new Error('network down'), 'registration_failed')).toBe('registration_failed');
		expect(refusalCode(null, 'social_failed')).toBe('social_failed');
		expect(refusalCode({ error: {} }, 'social_failed')).toBe('social_failed');
	});

	it('says that no answer came where there is no reason to read, and keeps a reason that is there', () => {
		expect(refusalCode(noAnswer('no_answer_save'), 'registration_failed')).toBe('no_answer_save');
		const again = Object.assign(httpError({ code: 'conflict', issues: [{ code: 'stale_revision' }] }), {
			lostCode: 'changed_after_no_answer',
		});
		expect(refusalCode(again)).toBe('stale_revision');
	});

	/** An issue without a code must not shadow a usable envelope code. */
	it('skips issues that carry no code', () => {
		const error = httpError({ code: 'rate_limited', issues: [{ message: 'no code here' }] });

		expect(refusalCode(error)).toBe('rate_limited');
	});
});

/** The screens show the code through the word files, so a code without words is printed as it is. */
describe('the general codes of an API answer', () => {
	it.each(['en', 'bn'])('all have words in %s', (language) => {
		const words = JSON.parse(
			readFileSync(join(__dirname, `../../../../public/assets/i18n/${language}.json`), 'utf8'),
		) as Record<string, string>;

		expect(ApiErrorCode.options.filter((code) => !words[code])).toEqual([]);
	});
});

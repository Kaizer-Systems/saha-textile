import { describe, expect, it } from 'vitest';

import {
	CRITICAL_CSS_MAX_SAMPLES,
	CriticalCssAnswer,
	CriticalCssAnswerId,
	CriticalCssResultAnswer,
	CriticalCssResultRequest,
	CriticalCssSampleRequest,
	CriticalCssSampleResult,
} from '../src';

const id = 'a'.repeat(64);
const run = { token: 't1', from: 2, samples: ['H4sIAAAA', 'H4sIAAAB'] };

describe('critical CSS contracts', () => {
	it('take an answer id of 64 hex digits only', () => {
		expect(CriticalCssAnswerId.parse(id)).toBe(id);
		expect(CriticalCssAnswerId.safeParse('A'.repeat(64)).success).toBe(false);
		expect(CriticalCssAnswerId.safeParse('../x').success).toBe(false);
	});

	it('read an answer, a sample, a run and a result', () => {
		expect(CriticalCssAnswer.parse({ css: 'a{}', shape: ['a', '.b'], samples: 3, full: false }).samples).toBe(3);
		expect(
			CriticalCssSampleRequest.parse({
				key: 'product:en|/a.css|fixed',
				shape: ['div'],
				body: 'H4sI',
				holder: 'h:1:x',
			}).holder,
		).toBe('h:1:x');
		expect(CriticalCssSampleResult.parse({ added: true, run }).run?.from).toBe(2);
		expect(CriticalCssSampleResult.parse({ added: false, run: null }).run).toBeNull();
		expect(CriticalCssResultRequest.parse({ token: 't1', holder: 'h', css: 'a{}', shape: [], from: 2 }).css).toBe(
			'a{}',
		);
		expect(CriticalCssResultAnswer.parse({ stored: true, next: null }).stored).toBe(true);
	});

	it('refuse a body that is not base64, an empty run and more samples than an answer takes', () => {
		expect(
			CriticalCssSampleRequest.safeParse({ key: 'k', shape: [], body: 'not base64!', holder: 'h' }).success,
		).toBe(false);
		expect(CriticalCssSampleResult.safeParse({ added: true, run: { ...run, samples: [] } }).success).toBe(false);
		const many = Array.from({ length: CRITICAL_CSS_MAX_SAMPLES + 1 }, () => 'H4sI');
		expect(CriticalCssSampleResult.safeParse({ added: true, run: { ...run, samples: many } }).success).toBe(false);
		expect(
			CriticalCssResultRequest.safeParse({ token: 't', holder: 'h', css: '', shape: [], from: 17 }).success,
		).toBe(false);
	});
});

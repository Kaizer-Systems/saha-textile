import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KeptAnswers } from './kept-answers.js';

describe('answers kept for a while', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T09:00:00Z') });
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	const after = (ms: number) => vi.setSystemTime(Date.now() + ms);

	it('gives an answer while it is young enough, for this reader or any', () => {
		const kept = new KeptAnswers<string>(10, 20_000);
		kept.set('a', 'one');
		after(6_000);
		expect([kept.get('a'), kept.get('a', 5_000), kept.get('b')]).toEqual(['one', undefined, undefined]);
		after(14_000);
		expect(kept.get('a')).toBeUndefined();
	});

	it('lets go of every answer past its time when a new one comes, however many looks there were', () => {
		const kept = new KeptAnswers<number>(1_000, 20_000);
		// An evening with a server's screen open: seven curves every ten seconds, each address with its own second.
		for (let look = 0; look < 2_000; look += 1) {
			for (let curve = 0; curve < 7; curve += 1) kept.set(`curve ${curve} until ${look}`, look);
			after(10_000);
		}
		expect(kept.size).toBe(14);
	});

	it('keeps at most so many, the newest ones, and an answer read again counts as new', () => {
		const kept = new KeptAnswers<string>(2);
		kept.set('a', 'one');
		kept.set('b', 'two');
		kept.set('a', 'one again');
		kept.set('c', 'three');
		after(365 * 86_400_000);
		expect([kept.size, kept.get('a'), kept.get('b'), kept.get('c')]).toEqual([2, 'one again', undefined, 'three']);
	});

	it('drops one answer only while it is still that one, and forgets by the beginning of the name or all', () => {
		const kept = new KeptAnswers<string>(10);
		kept.set('k1 x', 'old');
		kept.set('k1 x', 'new');
		kept.drop('k1 x', 'old');
		expect(kept.get('k1 x')).toBe('new');
		kept.drop('k1 x', 'new');
		expect(kept.size).toBe(0);
		kept.set('k1 x', '1');
		kept.set('k2 x', '2');
		kept.forget('k1');
		expect([kept.get('k1 x'), kept.get('k2 x')]).toEqual([undefined, '2']);
		kept.forget();
		expect(kept.size).toBe(0);
	});
});

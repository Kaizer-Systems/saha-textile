import { describe, expect, it } from 'vitest';

import { picksAfter, samePicks } from './picks-after';

/** What stays chosen after a person used a picker: only a press takes a pick out. */
describe('what is chosen after a pick', () => {
	it('puts a new one at the end and leaves the others in their places', () => {
		expect(picksAfter(['b', 'a'], ['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual(['b', 'a', 'c']);
	});

	it('takes out the one a person took out', () => {
		expect(picksAfter(['b', 'a'], ['a', 'b', 'c'], ['a'])).toEqual(['a']);
		expect(picksAfter(['a'], ['a'], [])).toEqual([]);
	});

	it('keeps a pick the picker had no row for: it can’t have been taken out there', () => {
		expect(picksAfter(['gone', 'a'], ['a', 'c'], ['a', 'c'])).toEqual(['gone', 'a', 'c']);
		expect(picksAfter(['gone'], [], null)).toEqual(['gone']);
	});

	it('reads ids of another type as the text they are kept as', () => {
		expect(picksAfter(['1'], ['1', '2'], [1, 2])).toEqual(['1', '2']);
	});
});

describe('two lists of picks', () => {
	it('are the same only with the same picks in the same order', () => {
		expect(samePicks(['a', 'b'], ['a', 'b'])).toBe(true);
		expect(samePicks(['a', 'b'], ['b', 'a'])).toBe(false);
		expect(samePicks(['a'], ['a', 'b'])).toBe(false);
	});
});

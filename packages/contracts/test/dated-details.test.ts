import { describe, expect, it } from 'vitest';

import { DetailChange } from '../src/index';

describe('what the person answers when a detail has changed', () => {
	it('is a day with its day, or a typing mistake without one', () => {
		expect(DetailChange.parse({ kind: 'day', on: '2026-12-01' })).toEqual({
			kind: 'day',
			on: '2026-12-01',
			reason: '',
			take: [],
			leave: [],
			putRight: [],
			sendAgain: [],
		});
		expect(DetailChange.safeParse({ kind: 'slip', putRight: ['ti_1'] }).success).toBe(true);
		const why = (body: unknown) => DetailChange.safeParse(body).error?.issues.map((issue) => issue.message);
		expect(why({ kind: 'day' })).toEqual(['detail_day_needed']);
		expect(why({ kind: 'slip', on: '2026-12-01' })).toEqual(['detail_day_needed']);
		// Papers from before a change on a day were right when they were issued: there is nothing to put right.
		expect(why({ kind: 'day', on: '2026-12-01', putRight: ['ti_1'] })).toEqual(['detail_put_right_slip_only']);
	});
});

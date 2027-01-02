import { afterEach, describe, expect, it } from 'vitest';

import { claimNotifyIntent, forgetNotifyIntent, readNotifyIntents, rememberNotifyIntent } from './notify-intent';

const KEY = 'st_notify_intent';
const MINUTE = 60_000;
const kept = () => readNotifyIntents(sessionStorage).map(({ slug, variant, by }) => [slug, variant, by]);

afterEach(() => sessionStorage.clear());

describe('a "tell me when it is back" kept in the tab', () => {
	it('keeps a slug and a variant for 30 minutes, and nothing of the person', () => {
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1', 1_000);
		const one = { slug: 'red', variant: 'SKU-1', at: 1_000, by: null };
		expect(readNotifyIntents(sessionStorage, 1_000 + 30 * MINUTE)).toEqual([one]);
		expect(readNotifyIntents(sessionStorage, 1_001 + 30 * MINUTE)).toEqual([]);
		expect(JSON.parse(sessionStorage.getItem(KEY) as string)).toEqual([one]);
	});

	it('keeps several beside each other, and one asked again once', () => {
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-2');
		rememberNotifyIntent(sessionStorage, 'blue', 'SKU-1');
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		expect(kept()).toEqual([
			['red', 'SKU-2', null],
			['blue', 'SKU-1', null],
			['red', 'SKU-1', null],
		]);
	});

	it('knows whom it was sent for, and is forgotten alone', () => {
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1', Date.now() - MINUTE);
		rememberNotifyIntent(sessionStorage, 'blue', 'SKU-3');
		const [red, blue] = readNotifyIntents(sessionStorage) as [never, never];
		const claimed = claimNotifyIntent(sessionStorage, red, 'cus_1');
		expect(kept()).toEqual([
			['blue', 'SKU-3', null],
			['red', 'SKU-1', 'cus_1'],
		]);
		// Asked again while the first was on its way: that answer is not this one's.
		rememberNotifyIntent(sessionStorage, 'red', 'SKU-1');
		forgetNotifyIntent(sessionStorage, claimed);
		expect(kept()).toEqual([
			['blue', 'SKU-3', null],
			['red', 'SKU-1', null],
		]);
		forgetNotifyIntent(sessionStorage, readNotifyIntents(sessionStorage)[1] as never);
		forgetNotifyIntent(sessionStorage, blue);
		expect(sessionStorage.getItem(KEY)).toBeNull();
	});

	it.each([
		'{broken',
		'"text"',
		'{"slug":"red","variant":"SKU-1","at":1}',
		'[null]',
		'["text"]',
		'[{"slug":1,"variant":"a","at":1,"by":null}]',
		'[{"slug":"red","variant":1,"at":1,"by":null}]',
		'[{"slug":"red","variant":"a","at":"1","by":null}]',
		'[{"slug":"red","variant":"a","at":1,"by":2}]',
	])('refuses a malformed record: %s', (text) => {
		sessionStorage.setItem(KEY, text);
		expect(readNotifyIntents(sessionStorage, 2)).toEqual([]);
	});
});

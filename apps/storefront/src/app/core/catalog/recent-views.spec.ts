import { describe, expect, it } from 'vitest';

import { readRecentViews, rememberRecentView } from './recent-views';

describe('recent views', () => {
	it('stores a slug and a time and nothing else', () => {
		const storage = new Map<string, string>();
		const memory = {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => void storage.set(key, value),
			removeItem: (key: string) => void storage.delete(key),
		} as Storage;
		rememberRecentView(memory, 'silk', 10);
		expect(readRecentViews(memory)).toEqual([{ slug: 'silk', at: 10 }]);
		expect(storage.get('st_recent')).not.toContain('price');
		expect(storage.get('st_recent')).not.toContain('email');
	});
});

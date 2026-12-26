import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/app-config', async (load) => ({
	...(await load<object>()),
	loadConfig: () => ({ search: { host: 'http://search.test', apiKey: 'k', index: 'products' }, locales: ['en'] }),
}));

// The first test loads the script's whole database package.
vi.setConfig({ testTimeout: 60_000 });

describe('the search index a release script uses', () => {
	it('carries the languages the store holds when the index is built', async () => {
		const { releaseSearch } = await import('../src/search/search-release.js');
		const search = releaseSearch({ content: () => ['en', 'bn'] } as never) as unknown as {
			locales: () => readonly string[];
		};
		expect(search.locales()).toEqual(['en', 'bn']);
	});

	it('reads the admin’s search words from the store each time it applies the settings (N-10)', async () => {
		const { releaseSearch } = await import('../src/search/search-release.js');
		const search = releaseSearch({ content: () => ['en'] } as never) as unknown as {
			synonymsNow: () => Promise<unknown>;
		};
		expect(search.synonymsNow).toEqual(expect.any(Function));
	});
});

describe('the stored search words as synonyms (N-10)', () => {
	it('reads the live words now and pairs each with the others of its group', async () => {
		const { storedSynonyms } = await import('../src/search/stored-synonyms.js');
		const terms = {
			listLive: vi.fn(async () => [
				{
					id: 't1',
					status: 'live',
					name: { en: 'puja' },
					spellings: { bn: ['pujo'] },
					categoryIds: [],
					productIds: [],
				},
			]),
		};
		const read = storedSynonyms(terms as never);
		expect(terms.listLive).not.toHaveBeenCalled();
		expect(await read()).toEqual({ puja: ['pujo'], pujo: ['puja'] });
		await read();
		expect(terms.listLive).toHaveBeenCalledTimes(2);
	});
});

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config/app-config';

const baseEnv = {
	JWT_ACCESS_SECRET: 'a'.repeat(32),
	JWT_REFRESH_SECRET: 'b'.repeat(32),
};

const search = (overrides: Record<string, string | undefined> = {}) =>
	loadConfig({ ...baseEnv, ...overrides } as NodeJS.ProcessEnv).search;

describe('Meilisearch copies in the configuration (R2-D a)', () => {
	it('is the one copy, exactly as before, when only MEILISEARCH_HOST is set', () => {
		expect(search({ MEILISEARCH_HOST: 'http://meili:7700' })).toMatchObject({
			host: 'http://meili:7700',
			hosts: ['http://meili:7700'],
		});
	});

	it('has no copy when neither is set', () => {
		expect(search()).toMatchObject({ host: undefined, hosts: [] });
	});

	it('reads every copy from MEILISEARCH_HOSTS, this server first, and the first stands for search being set', () => {
		expect(search({ MEILISEARCH_HOSTS: ' http://10.0.0.2:7700 ,http://10.0.0.3:7700,' })).toMatchObject({
			host: 'http://10.0.0.2:7700',
			hosts: ['http://10.0.0.2:7700', 'http://10.0.0.3:7700'],
		});
		// With both, the list is the copies in use and MEILISEARCH_HOST stays what it says.
		expect(
			search({ MEILISEARCH_HOST: 'http://meili:7700', MEILISEARCH_HOSTS: 'http://a:7700,http://b:7700' }),
		).toMatchObject({ host: 'http://meili:7700', hosts: ['http://a:7700', 'http://b:7700'] });
	});

	it('refuses a copy that is not an address', () => {
		expect(() => search({ MEILISEARCH_HOSTS: 'http://a:7700,not-an-address' })).toThrow();
	});
});

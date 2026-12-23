import { afterEach, describe, expect, it, vi } from 'vitest';

import { doWrites } from './do-writes.js';

const API = 'https://api.digitalocean.com/v2';

afterEach(() => vi.unstubAllGlobals());

describe('DigitalOcean reads for the console’s own server', () => {
	it('finds volumes and droplets by name, reading only', async () => {
		const seen: Array<[string, string]> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				seen.push([init?.method ?? 'GET', url.slice(API.length)]);
				const body = url.includes('/volumes')
					? { volumes: [{ id: 'vol-1', region: { slug: 'blr1' }, droplet_ids: [51] }] }
					: { droplets: [{ id: 51 }, { id: 52 }] };
				return new Response(JSON.stringify(body), { status: 200 });
			}),
		);
		expect(await doWrites.volumesNamed('example-key', 'saha-textile-release-console-data')).toEqual([
			{ id: 'vol-1', region: 'blr1', dropletIds: [51] },
		]);
		expect(await doWrites.dropletsNamed('example-key', 'saha-textile-tools')).toEqual([51, 52]);
		expect(seen).toEqual([
			['GET', '/volumes?name=saha-textile-release-console-data&per_page=200'],
			['GET', '/droplets?name=saha-textile-tools&per_page=200'],
		]);
	});
});

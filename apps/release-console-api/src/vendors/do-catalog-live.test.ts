import { afterEach, describe, expect, it, vi } from 'vitest';

import { digitalOceanAdapter } from './digitalocean.adapter.js';

const API = 'https://api.digitalocean.com/v2';

/**
 * DigitalOcean's answers for the plan picker (DO plans brief, approved 7 Dec 2026): made up for the test, shaped
 * as `/v2/sizes` and `/v2/regions` answer; no real account or key. Every call is recorded with its method.
 */
function answer(routes: Record<string, unknown>) {
	const calls: Array<{ method: string; path: string }> = [];
	const fetch = vi.fn(async (url: string, init?: RequestInit) => {
		const path = url.slice(API.length);
		calls.push({ method: init?.method ?? 'GET', path });
		const body = routes[path] ?? (path.startsWith('/images') ? { images: [] } : {});
		return new Response(JSON.stringify(body), { status: 200 });
	});
	return { fetch, calls };
}

afterEach(() => vi.unstubAllGlobals());

describe('DigitalOcean plans, read live for the plan picker', () => {
	it('passes every size and region list on as DigitalOcean answers, a family it adds later included', async () => {
		const { fetch, calls } = answer({
			'/sizes?per_page=200': {
				sizes: [
					{
						slug: 's-2vcpu-4gb',
						description: 'Basic',
						memory: 4096,
						vcpus: 2,
						disk: 80,
						transfer: 4,
						price_monthly: 24,
						price_hourly: 0.03571,
						regions: ['sgp1', 'blr1'],
						available: true,
					},
					// A family the console has never seen: it arrives whole, with its own name and prices.
					{
						slug: 'do-2vcpu-8gb',
						description: 'Disk-Optimized',
						memory: 8192,
						vcpus: 2,
						disk: 400,
						transfer: 4,
						price_monthly: 70.5,
						price_hourly: 0.10491,
						regions: ['sgp1'],
						available: true,
					},
				],
			},
			// The region lists name the sizes above this account's limit too (absent from /v2/sizes).
			'/regions?per_page=200': {
				regions: [
					{
						slug: 'sgp1',
						name: 'Singapore 1',
						available: true,
						sizes: ['s-2vcpu-4gb', 'do-2vcpu-8gb', 'so-2vcpu-16gb'],
					},
					{ slug: 'mum1', name: 'Mumbai 1', available: true, sizes: ['c-48'] },
				],
			},
			// The console's own server attaches its volume by name (tools brief).
			'/volumes?per_page=200': {
				volumes: [
					{
						id: 'vol-1',
						name: 'saha-textile-release-console-data',
						region: { slug: 'blr1' },
						size_gigabytes: 10,
						droplet_ids: [],
					},
				],
			},
		});
		vi.stubGlobal('fetch', fetch);
		const c = await digitalOceanAdapter.catalog('example-key');
		expect(c.sizes.map((s) => [s.slug, s.description, s.priceMonthly, s.priceHourly, s.family])).toEqual([
			['s-2vcpu-4gb', 'Basic', 24, 0.03571, 'regular'],
			['do-2vcpu-8gb', 'Disk-Optimized', 70.5, 0.10491, 'other'],
		]);
		expect(c.regions).toEqual([
			{
				slug: 'sgp1',
				name: 'Singapore 1',
				available: true,
				sizes: ['s-2vcpu-4gb', 'do-2vcpu-8gb', 'so-2vcpu-16gb'],
				features: [],
			},
			{ slug: 'mum1', name: 'Mumbai 1', available: true, sizes: ['c-48'], features: [] },
		]);
		expect(c.volumes).toEqual([
			{ id: 'vol-1', name: 'saha-textile-release-console-data', region: 'blr1', sizeGb: 10, dropletIds: [] },
		]);
		// Reads only: the plan picker never writes to DigitalOcean.
		expect(calls.every((x) => x.method === 'GET')).toBe(true);
		expect(calls.map((x) => x.path)).toEqual(
			expect.arrayContaining(['/sizes?per_page=200', '/regions?per_page=200']),
		);
	});
});

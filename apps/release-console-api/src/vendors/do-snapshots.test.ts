import { afterEach, describe, expect, it, vi } from 'vitest';

import { doWrites } from './do-writes.js';

const API = 'https://api.digitalocean.com/v2';

afterEach(() => vi.unstubAllGlobals());

describe('DigitalOcean volume snapshots (the console’s daily copy of its volume)', () => {
	it('lists a volume’s snapshots, takes one, and deletes one, against a stubbed DigitalOcean', async () => {
		const seen: Array<[string, string, unknown]> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				seen.push([method, url.slice(API.length), init?.body ? JSON.parse(String(init.body)) : null]);
				if (method === 'DELETE') return new Response(null, { status: 204 });
				const body =
					method === 'POST'
						? { snapshot: { id: 'snap-9', name: 'x' } }
						: {
								snapshots: [
									{
										id: 'snap-1',
										name: 'a',
										created_at: '2026-12-06T04:00:00Z',
										tags: ['saha-textile-release-console'],
									},
									{},
								],
							};
				return new Response(JSON.stringify(body), { status: method === 'POST' ? 201 : 200 });
			}),
		);
		expect(await doWrites.volumeSnapshots('example-key', 'vol-1')).toEqual([
			{ id: 'snap-1', name: 'a', createdAt: '2026-12-06T04:00:00Z', tags: ['saha-textile-release-console'] },
			{ id: '', name: '', createdAt: '', tags: [] },
		]);
		expect(
			await doWrites.snapshotVolume('example-key', 'vol-1', 'saha-textile-release-console-data-1', ['t']),
		).toBe('snap-9');
		await doWrites.deleteSnapshot('example-key', 'snap-1');
		expect(seen).toEqual([
			['GET', '/volumes/vol-1/snapshots?per_page=200', null],
			['POST', '/volumes/vol-1/snapshots', { name: 'saha-textile-release-console-data-1', tags: ['t'] }],
			['DELETE', '/snapshots/snap-1', null],
		]);
	});
});

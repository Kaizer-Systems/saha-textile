import { afterEach, describe, expect, it, vi } from 'vitest';

import { FLEET_REMOTE_PATHS, FleetRemote } from './fleet-remote.js';
import { readServerEnv } from './server-env.js';

/** The Mac's reads of Fleet from the server console, with the network stubbed: nothing leaves this computer. */

const on = () =>
	readServerEnv({
		CONSOLE_FLEET_URL: 'https://console.example.test/',
		CONSOLE_FLEET_ACCESS_ID: 'example-access-id.access',
		CONSOLE_FLEET_ACCESS_SECRET: 'example-access-secret',
	});

function answer(make: () => Response | Promise<Response>) {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => make());
	vi.stubGlobal('fetch', fetch);
	return fetch;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('Fleet read from the server console', () => {
	it('is off on the Mac by default and says so without calling anything', async () => {
		const fetch = answer(() => Response.json({}));
		const fleet = new FleetRemote(readServerEnv({}));
		expect(fleet.enabled()).toBe(false);
		await expect(fleet.get('/api/agents', {})).rejects.toMatchObject({ status: 409 });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('reads the agents through Access with the service token’s two headers', async () => {
		const fetch = answer(() => Response.json({ agents: [] }));
		const fleet = new FleetRemote(on());
		expect(fleet.enabled()).toBe(true);
		expect(await fleet.get('/api/agents', {})).toEqual({ agents: [] });
		await fleet.get('/api/agents/history', { environment: 'staging', server: 'web-1', minutes: '60' });
		await fleet.get('/api/agents/history/containers', { environment: 'staging', server: 'web 1' });
		expect(fetch.mock.calls.map(([url]) => url)).toEqual([
			'https://console.example.test/api/agents',
			'https://console.example.test/api/agents/history?environment=staging&server=web-1&minutes=60',
			'https://console.example.test/api/agents/history/containers?environment=staging&server=web+1',
		]);
		expect(fetch.mock.calls[0]?.[1]).toMatchObject({
			headers: {
				accept: 'application/json',
				'CF-Access-Client-Id': 'example-access-id.access',
				'CF-Access-Client-Secret': 'example-access-secret',
			},
			redirect: 'manual',
		});
		expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
		expect(FLEET_REMOTE_PATHS).toHaveLength(4);
	});

	it('refuses any other address, so the token never changes anything there', async () => {
		const fetch = answer(() => Response.json({}));
		const fleet = new FleetRemote(on());
		for (const path of ['/api/agents/revoke', '/api/agents?x=1', '/api/lock', 'https://elsewhere.test/api/agents'])
			await expect(fleet.get(path, {})).rejects.toMatchObject({ status: 400 });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('turns every trouble there into 502 with plain words, never this console’s own refusal', async () => {
		const fleet = new FleetRemote(on());
		answer(() => {
			throw new TypeError('fetch failed');
		});
		await expect(fleet.get('/api/agents', {})).rejects.toMatchObject({
			status: 502,
			message: 'The server console is not answering.',
		});
		answer(() => new Response(null, { status: 302, headers: { location: 'https://example.test/login' } }));
		await expect(fleet.get('/api/agents', {})).rejects.toMatchObject({
			status: 502,
			message: expect.stringContaining('Cloudflare Access did not let this computer in'),
		});
		answer(() => Response.json({ statusCode: 401, message: 'The console is locked.' }, { status: 401 }));
		await expect(fleet.get('/api/agents', {})).rejects.toMatchObject({
			status: 502,
			message: 'The server console answered 401: The console is locked.',
		});
		answer(() => new Response('Bad gateway', { status: 503 }));
		await expect(fleet.get('/api/agents', {})).rejects.toMatchObject({
			status: 502,
			message: 'The server console answered 503.',
		});
		answer(() => new Response('<html>', { status: 200 }));
		await expect(fleet.get('/api/agents', {})).rejects.toMatchObject({
			status: 502,
			message: 'The server console answered without JSON.',
		});
	});
});

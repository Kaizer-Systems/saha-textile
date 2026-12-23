import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetRemote } from './fleet-remote.js';
import { readServerEnv } from './server-env.js';

/** Round 7 Dec, Q10 A: the Mac offers an agent key's public half to the server console, and reads where it stands. */

const on = () =>
	readServerEnv({
		CONSOLE_FLEET_URL: 'https://console.example.test',
		CONSOLE_FLEET_ACCESS_ID: 'example-access-id.access',
		CONSOLE_FLEET_ACCESS_SECRET: 'example-access-secret',
	});
const ID = 'a'.repeat(48);
const offer = {
	projectId: 'saha-textile',
	repositoryId: 'saha-textile',
	environment: 'staging',
	server: 'saha-textile-staging',
	publicKey: 'MCowBQYDK2VwAyEA' + 'B'.repeat(43) + '=',
	madeOn: 'MacBook Pro',
	savedIn: '/servers/saha-textile-staging/AGENT_KEY',
};

afterEach(() => vi.unstubAllGlobals());

describe('an agent key offered to the server console', () => {
	it('posts the public half only, through Access, and reads the offer’s state', async () => {
		const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ id: ID }));
		vi.stubGlobal('fetch', fetch);
		const fleet = new FleetRemote(on());
		expect(await fleet.offerPin(offer)).toEqual({ id: ID });
		await fleet.offerState(ID);
		expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
			['https://console.example.test/api/agents/pin-offers', 'POST'],
			[`https://console.example.test/api/agents/pin-offers/${ID}/state`, 'GET'],
		]);
		expect(fetch.mock.calls[0]?.[1]).toMatchObject({
			headers: {
				'content-type': 'application/json',
				'CF-Access-Client-Id': 'example-access-id.access',
				'CF-Access-Client-Secret': 'example-access-secret',
			},
			body: JSON.stringify(offer),
		});
		expect(fetch.mock.calls[1]?.[1]).not.toHaveProperty('body');
	});

	it('asks for no state but a real offer’s, and nothing without a server console', async () => {
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		await expect(new FleetRemote(on()).offerState('../agents')).rejects.toMatchObject({ status: 400 });
		await expect(new FleetRemote(readServerEnv({})).offerPin(offer)).rejects.toMatchObject({ status: 409 });
		expect(fetch).not.toHaveBeenCalled();
	});
});

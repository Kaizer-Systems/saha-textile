import { HttpException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InfisicalError, InfisicalIdentity } from './infisical-identity.js';
import { readServerEnv } from './server-env.js';

/** The console's machine identity against a stubbed Infisical: every request is answered here, offline. */

const SITE = 'https://infisical.example.test';
/** The project a server's secret is saved in (its environment's own). */
const HERE = { projectId: 'example-project', environment: 'prod' };
const settings = (extra: Record<string, string> = {}) =>
	readServerEnv({
		CONSOLE_INFISICAL_CLIENT_ID: 'example-client-id',
		CONSOLE_INFISICAL_CLIENT_SECRET: 'example-client-secret',
		CONSOLE_INFISICAL_PROJECT_ID: 'example-project',
		CONSOLE_INFISICAL_ENV: 'prod',
		CONSOLE_INFISICAL_SITE: SITE,
		...extra,
	});

interface Seen {
	method: string;
	url: URL;
	headers: Record<string, string>;
	body: unknown;
}

/** A stand-in Infisical: answers by "METHOD /path", in order when a route is given several answers. */
function infisical(routes: Record<string, Array<() => Response> | (() => Response)>) {
	const seen: Seen[] = [];
	const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
		const url = new URL(input);
		const method = init.method ?? 'GET';
		seen.push({
			method,
			url,
			headers: init.headers as Record<string, string>,
			body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
		});
		const route = routes[`${method} ${url.pathname}`];
		const answer = Array.isArray(route) ? (route.length > 1 ? route.shift() : route[0]) : route;
		if (!answer) throw new Error(`no answer for ${method} ${url.pathname}`);
		return answer();
	});
	vi.stubGlobal('fetch', fetch);
	return { fetch, seen };
}
const json =
	(body: unknown, status = 200) =>
	() =>
		Response.json(body, { status });
const login = json({
	accessToken: 'example-access-token',
	expiresIn: 7200,
	accessTokenMaxTTL: 7200,
	tokenType: 'Bearer',
});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('the console’s Infisical machine identity', () => {
	it('is not there on the Mac, and says so instead of calling Infisical', async () => {
		const { fetch } = infisical({});
		const identity = new InfisicalIdentity(readServerEnv({}));
		expect(identity.available()).toBe(false);
		expect(identity.writesServers()).toBe(false);
		await expect(identity.readKeys()).rejects.toMatchObject({ status: 409 });
		await expect(identity.writeServerSecret(HERE, 'web-1', 'AGENT_KEY', 'v')).rejects.toBeInstanceOf(
			InfisicalError,
		);
		expect(() => identity.where()).toThrow('no Infisical machine identity');
		expect(fetch).not.toHaveBeenCalled();
	});

	it('signs in once with Universal Auth and reads the console’s keys from its folder, leaving hidden values out', async () => {
		const { seen } = infisical({
			'POST /api/v1/auth/universal-auth/login': login,
			'GET /api/v4/secrets': json({
				secrets: [
					{ secretKey: 'CONSOLE_GITHUB_TOKEN', secretValue: 'example-github-token' },
					{
						secretKey: 'CONSOLE_DO_READ_TOKEN',
						secretValue: '<hidden-by-infisical>',
						secretValueHidden: true,
					},
					{ secretKey: 'CONSOLE_CF_READ_TOKEN', secretValue: 'example-cf-token', secretValueHidden: false },
				],
			}),
		});
		const identity = new InfisicalIdentity(settings());
		expect(identity.available()).toBe(true);
		expect(identity.where()).toBe("Infisical · prod · /release-console (the console's machine identity)");
		expect(await identity.readKeys()).toEqual({
			CONSOLE_GITHUB_TOKEN: 'example-github-token',
			CONSOLE_CF_READ_TOKEN: 'example-cf-token',
		});
		await identity.readKeys();
		expect(seen.map((s) => `${s.method} ${s.url.pathname}`)).toEqual([
			'POST /api/v1/auth/universal-auth/login',
			'GET /api/v4/secrets',
			'GET /api/v4/secrets',
		]);
		expect(seen[0]?.url.origin).toBe(SITE);
		expect(seen[0]?.body).toEqual({ clientId: 'example-client-id', clientSecret: 'example-client-secret' });
		expect(seen[0]?.headers).toEqual({ accept: 'application/json', 'content-type': 'application/json' });
		expect(seen[1]?.headers).toEqual({ accept: 'application/json', authorization: 'Bearer example-access-token' });
		expect(Object.fromEntries(seen[1]?.url.searchParams ?? [])).toEqual({
			projectId: 'example-project',
			environment: 'prod',
			secretPath: '/release-console',
			viewSecretValue: 'true',
			expandSecretReferences: 'true',
			includeImports: 'false',
			recursive: 'false',
		});
	});

	it('signs in again when the token is about to end, or when Infisical stops taking it', async () => {
		const { seen } = infisical({
			'POST /api/v1/auth/universal-auth/login': [
				json({ accessToken: 'first-token', expiresIn: 30 }),
				json({ accessToken: 'second-token', expiresIn: 7200 }),
				json({ accessToken: 'third-token', expiresIn: 7200 }),
			],
			'GET /api/v4/secrets': [
				json({ secrets: [] }),
				json({ secrets: [] }),
				json({ message: 'Token expired' }, 401),
				json({ secrets: [] }),
			],
		});
		const identity = new InfisicalIdentity(settings());
		await identity.readKeys();
		// A token of 30 s is renewed at once: it is used only until a minute before it ends.
		await identity.readKeys();
		await expect(identity.readKeys()).rejects.toThrow('Infisical answered 401 to read the console’s keys.');
		await identity.readKeys();
		expect(seen.filter((s) => s.method === 'POST').length).toBe(3);
		expect(seen.filter((s) => s.method === 'GET').map((s) => s.headers['authorization'])).toEqual([
			'Bearer first-token',
			'Bearer second-token',
			'Bearer second-token',
			'Bearer third-token',
		]);
	});

	it('says plainly when Infisical cannot be reached, refuses, or answers in an unknown shape', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new TypeError('fetch failed');
			}),
		);
		await expect(new InfisicalIdentity(settings()).readKeys()).rejects.toThrow(
			'Infisical could not be reached to sign in.',
		);
		infisical({ 'POST /api/v1/auth/universal-auth/login': json({ message: 'Invalid credentials' }, 401) });
		const refused = new InfisicalIdentity(settings()).readKeys();
		await expect(refused).rejects.toThrow('Infisical answered 401 to sign in.');
		await expect(refused).rejects.toMatchObject({ status: 502 });
		infisical({ 'POST /api/v1/auth/universal-auth/login': () => new Response('<html>', { status: 200 }) });
		await expect(new InfisicalIdentity(settings()).readKeys()).rejects.toThrow(
			'Infisical answered “sign in” in a shape the console does not know.',
		);
	});

	it('saves a server’s secret, making /servers and /servers/<server> first when they are missing', async () => {
		const { seen } = infisical({
			'POST /api/v1/auth/universal-auth/login': login,
			'GET /api/v2/folders': [json({ folders: [{ name: 'console' }] }), json({ folders: [] })],
			'POST /api/v2/folders': [json({ folder: { name: 'servers' } }), json({ folder: { name: 'web-1' } })],
			'GET /api/v4/secrets': json({ secrets: [{ secretKey: 'OTHER_KEY' }] }),
			'POST /api/v4/secrets/AGENT_KEY': json({ secret: { secretKey: 'AGENT_KEY' } }),
		});
		const identity = new InfisicalIdentity(settings());
		expect(await identity.writeServerSecret(HERE, 'web-1', 'AGENT_KEY', 'example-agent-key')).toEqual({
			folder: '/servers/web-1',
		});
		expect(seen.map((s) => `${s.method} ${s.url.pathname}${s.url.search}`)).toEqual([
			'POST /api/v1/auth/universal-auth/login',
			'GET /api/v2/folders?projectId=example-project&environment=prod&path=%2F',
			'POST /api/v2/folders',
			'GET /api/v2/folders?projectId=example-project&environment=prod&path=%2Fservers',
			'POST /api/v2/folders',
			'GET /api/v4/secrets?projectId=example-project&environment=prod&secretPath=%2Fservers%2Fweb-1&viewSecretValue=false&expandSecretReferences=false&includeImports=false&recursive=false',
			'POST /api/v4/secrets/AGENT_KEY',
		]);
		expect(seen[2]?.body).toEqual({
			projectId: 'example-project',
			environment: 'prod',
			name: 'servers',
			path: '/',
		});
		expect(seen[4]?.body).toEqual({
			projectId: 'example-project',
			environment: 'prod',
			name: 'web-1',
			path: '/servers',
		});
		expect(seen[6]?.body).toEqual({
			projectId: 'example-project',
			environment: 'prod',
			secretPath: '/servers/web-1',
			secretValue: 'example-agent-key',
			type: 'shared',
		});
	});

	it('may write /servers only when told it may (Infisical Free makes it Viewer only)', () => {
		expect(new InfisicalIdentity(settings()).writesServers()).toBe(false);
		expect(new InfisicalIdentity(settings({ CONSOLE_INFISICAL_WRITES: 'servers' })).writesServers()).toBe(true);
	});

	it('changes the secret when the folders and the secret are already there', async () => {
		const { seen } = infisical({
			'POST /api/v1/auth/universal-auth/login': login,
			'GET /api/v2/folders': [json({ folders: [{ name: 'servers' }] }), json({ folders: [{ name: 'web-1' }] })],
			'GET /api/v4/secrets': json({ secrets: [{ secretKey: 'AGENT_KEY' }] }),
			'PATCH /api/v4/secrets/AGENT_KEY': json({ secret: { secretKey: 'AGENT_KEY' } }),
		});
		const staging = { projectId: 'example-staging', environment: 'staging' };
		await new InfisicalIdentity(settings()).writeServerSecret(staging, 'web-1', 'AGENT_KEY', 'example-new-key');
		expect(seen.map((s) => s.method)).toEqual(['POST', 'GET', 'GET', 'GET', 'PATCH']);
		// The environment's own project, not the console's.
		expect(seen[4]?.body).toMatchObject({
			...staging,
			secretPath: '/servers/web-1',
			secretValue: 'example-new-key',
		});
	});

	it('says when Infisical holds the change for approval, and refuses a bad server, name or blank value', async () => {
		infisical({
			'POST /api/v1/auth/universal-auth/login': login,
			'GET /api/v2/folders': [json({ folders: [{ name: 'servers' }] }), json({ folders: [{ name: 'web-1' }] })],
			'GET /api/v4/secrets': json({ secrets: [] }),
			'POST /api/v4/secrets/AGENT_KEY': json({ approval: { id: 'example-approval', policyId: 'p' } }),
		});
		const identity = new InfisicalIdentity(settings());
		await expect(identity.writeServerSecret(HERE, 'web-1', 'AGENT_KEY', 'example-agent-key')).rejects.toMatchObject(
			{
				status: 409,
				message: expect.stringContaining('holds the change to AGENT_KEY in /servers/web-1 for approval'),
			},
		);
		for (const [server, name, value] of [
			['../web-1', 'AGENT_KEY', 'v'],
			['web-1', 'agent key', 'v'],
			['web-1', 'AGENT_KEY', ''],
		] as const) {
			const refusal = identity.writeServerSecret(HERE, server, name, value);
			await expect(refusal).rejects.toBeInstanceOf(HttpException);
			await expect(refusal).rejects.toMatchObject({ status: 400 });
		}
	});
});

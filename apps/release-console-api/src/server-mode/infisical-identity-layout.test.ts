import { afterEach, describe, expect, it, vi } from 'vitest';

import { InfisicalIdentity } from './infisical-identity.js';
import { readServerEnv } from './server-env.js';

/**
 * Run › Layout with the console on its server: a layout server's /servers folders read and its names written in the
 * environment's own Infisical project, with the console's machine identity, against a stubbed Infisical.
 */

const identity = () =>
	new InfisicalIdentity(
		readServerEnv({
			CONSOLE_INFISICAL_CLIENT_ID: 'example-client-id',
			CONSOLE_INFISICAL_CLIENT_SECRET: 'example-client-secret',
			CONSOLE_INFISICAL_PROJECT_ID: 'tools-project',
			CONSOLE_INFISICAL_ENV: 'prod',
			CONSOLE_INFISICAL_SITE: 'https://infisical.example.test',
		}),
	);

/** A stand-in Infisical answering by "METHOD /path", in order when a route has several answers. */
function infisical(routes: Record<string, Array<() => Response>>) {
	const seen: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const url = new URL(input);
			const method = init.method ?? 'GET';
			seen.push(`${method} ${url.pathname}${url.search}`);
			const route = routes[`${method} ${url.pathname}`] ?? [];
			const answer = route.length > 1 ? route.shift() : route[0];
			if (!answer) throw new Error(`no answer for ${method} ${url.pathname}`);
			return answer();
		}),
	);
	return seen;
}
const json =
	(body: unknown, status = 200) =>
	() =>
		Response.json(body, { status });
const login = json({ accessToken: 'example-access-token', expiresIn: 7200 });

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('the machine identity’s layout names', () => {
	it('lists the environment’s /servers folders and the names each holds, never a value', async () => {
		const seen = infisical({
			'POST /api/v1/auth/universal-auth/login': [login],
			'GET /api/v2/folders': [json({ folders: [{ name: 'web-1' }, { name: 'Not A Server' }, { name: 'db-1' }] })],
			'GET /api/v4/secrets': [
				json({ secrets: [{ secretKey: 'PRIVATE_IP' }, { secretKey: 'SSH_HOST' }] }),
				json({ secrets: [] }),
			],
		});
		expect(await identity().serverFolders('production-project', 'prod')).toEqual({
			folders: [
				{
					folder: 'servers/web-1',
					rows: [
						{ name: 'PRIVATE_IP', state: 'set' },
						{ name: 'SSH_HOST', state: 'set' },
					],
				},
				{ folder: 'servers/db-1', rows: [] },
			],
			errors: [],
		});
		expect(seen.slice(1)).toEqual([
			'GET /api/v2/folders?projectId=production-project&environment=prod&path=%2Fservers',
			'GET /api/v4/secrets?projectId=production-project&environment=prod&secretPath=%2Fservers%2Fweb-1&viewSecretValue=false&expandSecretReferences=false&includeImports=false&recursive=false',
			'GET /api/v4/secrets?projectId=production-project&environment=prod&secretPath=%2Fservers%2Fdb-1&viewSecretValue=false&expandSecretReferences=false&includeImports=false&recursive=false',
		]);
	});

	it('says it could not look when Infisical refuses the folder list', async () => {
		infisical({
			'POST /api/v1/auth/universal-auth/login': [login],
			'GET /api/v2/folders': [json({ message: 'no' }, 403)],
		});
		expect(await identity().serverFolders('production-project', 'prod')).toEqual({
			folders: [],
			errors: [{ folder: 'servers' }],
		});
	});

	it('writes a layout server’s name in the environment’s project, not the console’s own', async () => {
		const seen = infisical({
			'POST /api/v1/auth/universal-auth/login': [login],
			'GET /api/v2/folders': [json({ folders: [{ name: 'servers' }] }), json({ folders: [{ name: 'db-3' }] })],
			'GET /api/v4/secrets': [json({ secrets: [] })],
			'POST /api/v4/secrets/SSH_HOST': [json({ secret: { secretKey: 'SSH_HOST' } })],
		});
		expect(
			await identity().writeLayoutName(
				'production-project',
				'prod',
				'db-3',
				'SSH_HOST',
				'ssh-production-db-3.example.test',
			),
		).toEqual({ folder: '/servers/db-3' });
		expect(seen.at(-1)).toBe('POST /api/v4/secrets/SSH_HOST');
		expect(seen.every((line) => !line.includes('tools-project'))).toBe(true);
	});
});

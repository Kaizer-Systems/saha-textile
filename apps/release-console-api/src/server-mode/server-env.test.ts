import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleModeController } from './console-mode.controller.js';
import { ServerSettings, consoleMode, readServerEnv } from './server-env.js';
import { AppModule } from '../app.module.js';

import type { RunnerClient } from '../runner/runner-client.js';

/** Every server-only setting, as a server would have them (example values only). */
const ALL = {
	CONSOLE_MODE: 'server',
	CONSOLE_ACCESS_TEAM: 'example-team',
	CONSOLE_ACCESS_AUD: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6',
	CONSOLE_ACCESS_AGENT_AUD: 'f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3',
	CONSOLE_ACCESS_READER_ID: '0123456789abcdef0123456789abcdef.access',
	CONSOLE_INFISICAL_CLIENT_ID: 'example-client-id',
	CONSOLE_INFISICAL_CLIENT_SECRET: 'example-client-secret',
	CONSOLE_INFISICAL_PROJECT_ID: 'example-project',
	CONSOLE_INFISICAL_ENV: 'prod',
	CONSOLE_INFISICAL_SITE: 'https://eu.infisical.example/',
	CONSOLE_INFISICAL_PATH: '/release-console/keys',
	CONSOLE_FLEET_URL: 'https://console.example.test//',
	CONSOLE_FLEET_ACCESS_ID: 'example-access-id.access',
	CONSOLE_FLEET_ACCESS_SECRET: 'example-access-secret',
};

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('the server-only settings', () => {
	it('are all off on the Mac, where none is set or each is blank', () => {
		expect(readServerEnv({})).toEqual(
			new ServerSettings({ mode: 'mac', access: null, infisical: null, fleet: null }),
		);
		const blank = Object.fromEntries(Object.keys(ALL).map((name) => [name, '']));
		expect(readServerEnv(blank)).toMatchObject({ mode: 'mac', access: null, infisical: null, fleet: null });
	});

	it('switch each part on with its whole group, addresses without a trailing slash', () => {
		const s = readServerEnv(ALL);
		expect(s).toBeInstanceOf(ServerSettings);
		expect(s.mode).toBe('server');
		expect(s.access).toEqual({
			team: 'example-team',
			aud: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6',
			agentAud: 'f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3',
			readerId: '0123456789abcdef0123456789abcdef.access',
		});
		expect(s.infisical).toEqual({
			clientId: 'example-client-id',
			clientSecret: 'example-client-secret',
			projectId: 'example-project',
			environment: 'prod',
			site: 'https://eu.infisical.example',
			path: '/release-console/keys',
		});
		expect(s.fleet).toEqual({
			url: 'https://console.example.test',
			accessId: 'example-access-id.access',
			accessSecret: 'example-access-secret',
		});
	});

	it('take Infisical Cloud and the /release-console folder when the site and path are not named', () => {
		const { CONSOLE_INFISICAL_SITE: _site, CONSOLE_INFISICAL_PATH: _path, ...rest } = ALL;
		expect(readServerEnv(rest).infisical).toMatchObject({
			site: 'https://app.infisical.com',
			path: '/release-console',
		});
	});

	it('leave the agents’ Access application and the Fleet reader out when they are not set', () => {
		const { CONSOLE_ACCESS_AGENT_AUD: _agents, CONSOLE_ACCESS_READER_ID: _reader, ...rest } = ALL;
		expect(readServerEnv(rest).access).toMatchObject({ agentAud: null, readerId: null });
		expect(() => readServerEnv({ CONSOLE_ACCESS_READER_ID: ALL.CONSOLE_ACCESS_READER_ID })).toThrow(
			'missing CONSOLE_ACCESS_TEAM, CONSOLE_ACCESS_AUD (set: CONSOLE_ACCESS_READER_ID)',
		);
		expect(() => readServerEnv({ ...ALL, CONSOLE_ACCESS_READER_ID: 'id with spaces' })).toThrow(
			'CONSOLE_ACCESS_READER_ID: the Client ID of the Mac’s Fleet service token',
		);
		expect(() => readServerEnv({ CONSOLE_ACCESS_AGENT_AUD: ALL.CONSOLE_ACCESS_AGENT_AUD })).toThrow(
			'missing CONSOLE_ACCESS_TEAM, CONSOLE_ACCESS_AUD (set: CONSOLE_ACCESS_AGENT_AUD)',
		);
	});

	it('stop the start when a group is set by half, naming what is missing and never a value', () => {
		expect(() => readServerEnv({ CONSOLE_ACCESS_TEAM: 'example-team' })).toThrow(
			'Release Console settings: missing CONSOLE_ACCESS_AUD (set: CONSOLE_ACCESS_TEAM). Set the whole group or none of it.',
		);
		expect(() =>
			readServerEnv({
				CONSOLE_INFISICAL_SITE: 'https://app.infisical.com',
				CONSOLE_FLEET_ACCESS_SECRET: 'kept-secret',
			}),
		).toThrow(
			/missing CONSOLE_INFISICAL_CLIENT_ID, CONSOLE_INFISICAL_CLIENT_SECRET, CONSOLE_INFISICAL_PROJECT_ID, CONSOLE_INFISICAL_ENV \(set: CONSOLE_INFISICAL_SITE\)\. .* missing CONSOLE_FLEET_URL, CONSOLE_FLEET_ACCESS_ID \(set: CONSOLE_FLEET_ACCESS_SECRET\)/,
		);
		const refusal = (() => {
			try {
				readServerEnv({
					CONSOLE_FLEET_ACCESS_SECRET: 'kept-secret',
					CONSOLE_FLEET_URL: 'http://kept-host.test',
				});
				return 'started';
			} catch (error) {
				return String(error);
			}
		})();
		expect(refusal).toContain('CONSOLE_FLEET_URL: an https:// address');
		expect(refusal).not.toMatch(/kept-secret|kept-host/);
	});

	it('stop the start on a wrong value: a mode, an address that is not https, a team that is a whole domain', () => {
		expect(() => readServerEnv({ CONSOLE_MODE: 'cloud' })).toThrow(/^Release Console settings: CONSOLE_MODE: /);
		expect(() => readServerEnv({ ...ALL, CONSOLE_FLEET_URL: 'http://console.example.test' })).toThrow(
			'CONSOLE_FLEET_URL: an https:// address',
		);
		expect(() => readServerEnv({ ...ALL, CONSOLE_ACCESS_TEAM: 'example-team.cloudflareaccess.com' })).toThrow(
			'CONSOLE_ACCESS_TEAM: the team name alone',
		);
		expect(() => readServerEnv({ ...ALL, CONSOLE_INFISICAL_PATH: 'console' })).toThrow(
			'CONSOLE_INFISICAL_PATH: a folder path such as /release-console',
		);
	});

	it('read the mode alone for the Mac helper’s client, refusing anything but mac or server', () => {
		expect(consoleMode({})).toBe('mac');
		expect(consoleMode({ CONSOLE_MODE: '' })).toBe('mac');
		expect(consoleMode({ CONSOLE_MODE: 'server' })).toBe('server');
		expect(() => consoleMode({ CONSOLE_MODE: 'Server' })).toThrow('CONSOLE_MODE must be mac or server.');
	});

	it('are read from the environment by the console API’s module, once, when it starts', () => {
		vi.stubEnv('CONSOLE_MODE', 'server');
		const providers = Reflect.getMetadata('providers', AppModule) as Array<{
			provide?: unknown;
			useFactory?: () => unknown;
		}>;
		const made = providers.find((p) => p.provide === ServerSettings)?.useFactory?.();
		expect(made).toMatchObject({ mode: 'server', access: null });
	});
});

describe('GET /api/console/mode', () => {
	it('says where the console runs and which server-only parts are on, yes or no only', () => {
		const runner = { usable: vi.fn(() => false) } as unknown as RunnerClient;
		expect(new ConsoleModeController(readServerEnv(ALL), runner).mode()).toEqual({
			mode: 'server',
			helper: false,
			infisical: true,
			access: true,
			fleetFromServer: true,
		});
		const mac = { usable: vi.fn(() => true) } as unknown as RunnerClient;
		expect(new ConsoleModeController(readServerEnv({}), mac).mode()).toEqual({
			mode: 'mac',
			helper: true,
			infisical: false,
			access: false,
			fleetFromServer: false,
		});
	});
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ghcrImages, imageBytes } from './ghcr.js';
import { isErrorLine, jobLogFigures } from './job-log.js';
import { behind, lockedVersions, outdatedOf } from './lockfile.js';

afterEach(() => {
	vi.unstubAllGlobals();
});

const ESC = String.fromCharCode(27);

describe('a finished job’s log (G-02)', () => {
	it('knows an error line by its marks, and leaves ordinary lines plain', () => {
		expect(isErrorLine('##[error]Process completed with exit code 1.')).toBe(true);
		expect(isErrorLine('FAIL  adapters-db-mongo  s 100%')).toBe(true);
		expect(isErrorLine('[ELIFECYCLE] Command failed with exit code 1.')).toBe(true);
		expect(isErrorLine('npm ERR! code 1')).toBe(true);
		expect(isErrorLine('src/a.ts(1,2): error TS2345: no')).toBe(true);
		expect(isErrorLine('Error: boom')).toBe(true);
		expect(isErrorLine('✖ 2 problems')).toBe(true);
		expect(isErrorLine('Tests  559 passed, 0 failed')).toBe(false);
		expect(isErrorLine('no errors found')).toBe(false);
	});

	it('counts the lines a minute, the errors among them, and names each error’s step', () => {
		const text = [
			'2026-12-05T19:42:01.1Z ##[group]Run actions/checkout',
			'2026-12-05T19:42:30.1Z cloning',
			'a continued line',
			'',
			`2026-12-05T19:44:05.0000000Z ${ESC}[31mFAIL${ESC}[39m  adapters-db-mongo  s 100%`,
			'2026-12-05T19:44:59.9Z [ELIFECYCLE] Command failed with exit code 1.\r',
			'2026-12-05T19:45:02.0Z ##[error]Process completed with exit code 1.',
			'',
		].join('\n');
		const steps = [
			{ name: 'Checkout', started_at: '2026-12-05T19:42:00Z', completed_at: '2026-12-05T19:43:00Z' },
			{ name: 'Tests and coverage', started_at: '2026-12-05T19:43:00Z', completed_at: '2026-12-05T19:44:59Z' },
			{ name: 'Not started', started_at: null, completed_at: null },
		];
		const f = jobLogFigures(text, steps, { number: 74, conclusion: 'failure' }, 'Tests at 100% coverage');
		expect(f.run).toBe(74);
		expect(f.conclusion).toBe('failure');
		expect(f.lines).toBe(6);
		expect(f.bins.map((b) => [new Date(b.t).toISOString().slice(11, 16), b.lines, b.errors])).toEqual([
			['19:42', 3, 0],
			['19:43', 0, 0],
			['19:44', 2, 2],
			['19:45', 1, 1],
		]);
		expect(f.errors).toEqual([
			{ step: 'Tests and coverage', at: '2026-12-05T19:44:05.000Z', text: 'FAIL  adapters-db-mongo  s 100%' },
			{
				step: 'Tests and coverage',
				at: '2026-12-05T19:44:59.000Z',
				text: '[ELIFECYCLE] Command failed with exit code 1.',
			},
			// After the last step's end: the job's own name.
			{
				step: 'Tests at 100% coverage',
				at: '2026-12-05T19:45:02.000Z',
				text: '##[error]Process completed with exit code 1.',
			},
		]);
	});

	it('reads an empty log as no minutes, and a step still running as running to the end', () => {
		expect(jobLogFigures('no time\n', [], { number: 1, conclusion: 'success' }, 'job')).toEqual({
			run: 1,
			conclusion: 'success',
			lines: 0,
			bins: [],
			errors: [],
		});
		const f = jobLogFigures(
			'2026-12-05T19:42:01Z ##[error]x',
			[{ name: 'Build', started_at: '2026-12-05T19:40:00Z' }],
			{ number: 2, conclusion: 'failure' },
			'job',
		);
		expect(f.errors[0]?.step).toBe('Build');
	});
});

const LOCK = `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      pnpm:
        specifier: 12.15.0
        version: 12.15.0

packages:

  '@pnpm/exe@12.15.0':
    resolution: {integrity: sha512-x}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    devDependencies:
      '@playwright/test':
        specifier: 1.64.1
        version: 1.64.1
      '@saha-textile/config':
        specifier: workspace:*
        version: link:packages/config
      eslint:
        specifier: 10.13.0
        version: 10.13.0(jiti@2.7.0)

  apps/admin:
    dependenciesMeta:
      sharp:
        injected: true
    dependencies:
      h3:
        specifier: ^1.15.0
        version: 1.15.4
      eslint:
        specifier: 9.0.0
        version: 9.0.0
    optionalDependencies:
      fsevents:
        specifier: 2.3.3
        version: 2.3.3
    peerDependencies:
      odd:
        specifier: 1.0.0
        version: 1.0.0

packages:

  h3@1.15.4:
    resolution: {integrity: sha512-y}
`;

describe('the packages behind the registry (G-03)', () => {
	it('reads each importer’s pinned versions from pnpm-lock.yaml, leaving out the workspace’s own', () => {
		const v = lockedVersions(LOCK);
		expect([...v.entries()].map(([k, s]) => [k, [...s]])).toEqual([
			['@playwright/test', ['1.64.1']],
			['eslint', ['10.13.0', '9.0.0']],
			['h3', ['1.15.4']],
			['fsevents', ['2.3.3']],
		]);
	});

	it('says how far a version is behind, as pnpm outdated colours it', () => {
		expect(behind('1.15.4', '2.0.1')).toBe('major');
		expect(behind('1.15.4', '1.16.0')).toBe('minor');
		expect(behind('1.15.4', '1.15.5')).toBe('patch');
		expect(behind('2.0.0-rc.1', '2.0.0')).toBe('patch');
		expect(behind('2.0.0-rc.1', '2.0.0-rc.2')).toBe('patch');
		expect(behind('2.0.0-rc.2', '2.0.0-rc.1')).toBeNull();
		expect(behind('2.0.0', '2.0.0-rc.1')).toBeNull();
		expect(behind('1.0.0', '1.0.0')).toBeNull();
		expect(behind('3.0.0', '2.9.9')).toBeNull();
		expect(behind('latest', '1.0.0')).toBeNull();
	});

	it('lists each package once at its oldest version, the furthest behind first, then by name', () => {
		const o = outdatedOf(
			lockedVersions(LOCK),
			new Map([
				['eslint', '10.13.0'],
				['h3', '2.0.0'],
				['@playwright/test', '1.64.2'],
			]),
			'2026-12-07T05:44:00.000Z',
			'main',
		);
		expect(o).toEqual({
			readAt: '2026-12-07T05:44:00.000Z',
			ref: 'main',
			packages: [
				{ name: 'eslint', current: '9.0.0', latest: '10.13.0', behind: 'major' },
				{ name: 'h3', current: '1.15.4', latest: '2.0.0', behind: 'major' },
				{ name: '@playwright/test', current: '1.64.1', latest: '1.64.2', behind: 'patch' },
			],
		});
		// Up to date: not listed.
		expect(outdatedOf(lockedVersions(LOCK), new Map([['fsevents', '2.3.3']]), 'now', 'main').packages).toEqual([]);
	});
});

type Reply = { ok: boolean; status: number; json: () => Promise<unknown> };
const reply = (status: number, body: unknown): Reply => ({ ok: status < 300, status, json: async () => body });

describe('our images on GHCR (G-04)', () => {
	it('sums the linux/amd64 manifest’s config and layers, with a pull token from the sign-in', async () => {
		const calls: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				calls.push(url);
				if (url.includes('/token?')) return reply(200, { token: 't' });
				if (url.endsWith('/manifests/sha256:index'))
					return reply(200, {
						manifests: [
							{ digest: 'sha256:arm', platform: { os: 'linux', architecture: 'arm64' } },
							{ digest: 'sha256:amd', platform: { os: 'linux', architecture: 'amd64' } },
						],
					});
				if (url.endsWith('/manifests/sha256:amd'))
					return reply(200, { config: { size: 10 }, layers: [{ size: 100 }, { size: 200 }] });
				if (url.endsWith('/manifests/sha256:other')) return reply(200, { manifests: [{ digest: 'sha256:x' }] });
				if (url.endsWith('/manifests/sha256:x')) return reply(200, { layers: [{ size: 5 }] });
				if (url.endsWith('/manifests/sha256:bare')) return reply(200, { layers: [] });
				return { ok: false, status: 404, json: async () => Promise.reject(new Error('no json')) };
			}),
		);
		expect(await imageBytes('o', 'api', 'sha256:index', 'k')).toBe(310);
		expect(calls[0]).toBe('https://ghcr.io/token?service=ghcr.io&scope=repository:o/api:pull');
		expect(await imageBytes('o', 'api', 'sha256:other', 'k')).toBe(5);
		expect(await imageBytes('o', 'api', 'sha256:bare', 'k')).toBeNull();
		expect(await imageBytes('o', 'api', 'sha256:gone', 'k')).toBeNull();
	});

	it('gives no size without a pull token', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => reply(401, {})),
		);
		expect(await imageBytes('o', 'api', 'sha256:a', 'k')).toBeNull();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, status: 200, json: async () => Promise.reject(new Error('not JSON')) })),
		);
		expect(await imageBytes('o', 'api', 'sha256:a', 'k')).toBeNull();
	});

	it('reads each of the repository’s packages: the newest version’s tag, digest and size', async () => {
		const pkg = (name: string) => ({
			name,
			visibility: 'private',
			updated_at: '2026-12-06T00:00:00Z',
			html_url: `https://github.com/o/${name}`,
			version_count: 3,
			repository: { full_name: 'o/r' },
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url.includes('/orgs/o/packages?'))
					return reply(200, [pkg('api'), pkg('web'), pkg('empty'), pkg('bad')]);
				if (url.includes('/orgs/o/packages/container/api/versions'))
					return reply(200, [
						{
							name: 'sha256:aa',
							updated_at: '2026-12-07T00:00:00Z',
							html_url: 'https://github.com/v/api',
							metadata: { container: { tags: ['latest', 'c71d03aa'] } },
						},
					]);
				if (url.includes('/orgs/o/packages/container/web/versions')) return reply(404, {});
				if (url.includes('/users/o/packages/container/web/versions'))
					return reply(200, [{ name: 'sha256:bb', metadata: { container: { tags: ['latest'] } } }]);
				if (url.includes('/packages/container/empty/versions')) return reply(404, {});
				if (url.includes('/packages/container/bad/versions')) return reply(500, {});
				if (url.includes('/token?')) return reply(200, { token: 't' });
				if (url.endsWith('/manifests/sha256:aa'))
					return reply(200, { config: { size: 1 }, layers: [{ size: 2 }] });
				return reply(404, {});
			}),
		);
		await expect(ghcrImages('o/r', 'k')).rejects.toThrow("GitHub answered 500 for bad's versions.");
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url.includes('/orgs/o/packages?'))
					return reply(200, [pkg('api'), pkg('web'), pkg('empty'), pkg('none')]);
				if (url.includes('/orgs/o/packages/container/none/versions')) return reply(200, []);
				if (url.includes('/orgs/o/packages/container/api/versions'))
					return reply(200, [
						{
							name: 'sha256:aa',
							updated_at: '2026-12-07T00:00:00Z',
							html_url: 'https://github.com/v/api',
							metadata: { container: { tags: ['latest', 'c71d03aa'] } },
						},
					]);
				if (url.includes('/orgs/o/packages/container/web/versions')) return reply(404, {});
				if (url.includes('/users/o/packages/container/web/versions'))
					return reply(200, [{ name: 'sha256:bb', metadata: { container: { tags: ['latest'] } } }]);
				if (url.includes('/packages/container/empty/versions')) return reply(404, {});
				if (url.includes('/token?')) return reply(200, { token: 't' });
				if (url.endsWith('/manifests/sha256:aa'))
					return reply(200, { config: { size: 1 }, layers: [{ size: 2 }] });
				if (url.endsWith('/manifests/sha256:bb')) throw new Error('offline');
				return reply(404, {});
			}),
		);
		expect((await ghcrImages('o/r', 'k')).images).toEqual([
			{
				name: 'api',
				tag: 'c71d03aa',
				digest: 'sha256:aa',
				bytes: 3,
				updatedAt: '2026-12-07T00:00:00Z',
				url: 'https://github.com/v/api',
			},
			{
				name: 'web',
				tag: 'latest',
				digest: 'sha256:bb',
				bytes: null,
				updatedAt: '2026-12-06T00:00:00Z',
				url: 'https://github.com/o/web',
			},
			{
				name: 'empty',
				tag: null,
				digest: '',
				bytes: null,
				updatedAt: '2026-12-06T00:00:00Z',
				url: 'https://github.com/o/empty',
			},
			{
				name: 'none',
				tag: null,
				digest: '',
				bytes: null,
				updatedAt: '2026-12-06T00:00:00Z',
				url: 'https://github.com/o/none',
			},
		]);
	});
});

describe('review R7 of 12 Dec: a job log out of order', () => {
	it('L10: counts a line stamped before the first line’s minute in its own minute, never throwing', () => {
		const f = jobLogFigures(
			['2026-12-05T19:45:10Z b', '2026-12-05T19:43:05Z ##[error]a', '2026-12-05T19:46:00Z c'].join('\n'),
			[],
			{ number: 3, conclusion: 'failure' },
			'job',
		);
		expect(f.bins.map((b) => [new Date(b.t).toISOString().slice(11, 16), b.lines, b.errors])).toEqual([
			['19:43', 1, 1],
			['19:44', 0, 0],
			['19:45', 1, 0],
			['19:46', 1, 0],
		]);
	});

	it('L10: keeps a day of minutes at most, the lines after it in the last', () => {
		const f = jobLogFigures(
			'2026-12-05T00:00:00Z a\n2026-12-09T00:00:00Z b',
			[],
			{ number: 4, conclusion: 'success' },
			'job',
		);
		expect(f.bins).toHaveLength(1440);
		expect(f.bins.at(-1)?.lines).toBe(1);
	});
});

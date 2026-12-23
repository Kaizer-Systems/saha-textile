import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CheckHistory } from './check-history.js';
import { shopWords } from './check-history.js';
import { FamilyReads, shortTag, tierOf } from './family-reads.js';
import { FamilyReadsController } from './family-reads.controller.js';

import type { FamilyChecks } from './family-checks.js';
import type { AgentRegistry } from '../agents/agent-registry.js';
import type { LocalAlerts } from '../local/local-alerts.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { VendorReadsService } from '../projects/vendor-reads.service.js';
import type { RunnerClient } from '../runner/runner-client.js';
import type { AgentFrame, Repository, VendorAnswer } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T05:00:00.000Z');
const dirs: string[] = [];
afterEach(() => {
	vi.unstubAllGlobals();
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REPO = {
	name: 'saha-textile',
	environments: [
		{ name: 'local', label: 'Local', cloudId: null, domains: [] },
		{ name: 'staging', label: 'Staging', cloudId: 'do', domains: ['staging.sahatextile.com'] },
		{ name: 'production', label: 'Production', cloudId: 'do', domains: ['sahatextile.com'] },
		{ name: 'tools', label: 'Tools', cloudId: 'do', domains: [] },
	],
	edge: [{ vendor: 'cloudflare', zones: ['sahatextile.com'] }],
} as unknown as Repository;

function frame(environment: string, server: string, over: Partial<AgentFrame> = {}): AgentFrame {
	return {
		environment,
		server,
		at: new Date(NOW - 5000).toISOString(),
		host: { cpu: 41.6, memTotal: 1000, memUsed: 500, diskTotal: 100, diskUsed: 25 },
		containers: [
			{ name: 'api', state: 'running', health: 'healthy' },
			{ name: 'worker', state: 'running', health: 'unhealthy' },
		],
		...over,
	} as unknown as AgentFrame;
}

type Helper = (method: string, path: string, body?: unknown) => unknown;

function make(
	over: {
		helper?: Helper;
		frames?: AgentFrame[];
		rows?: { environment: string; server: string; last_at: string | null }[];
		firing?: { level: 'amber' | 'red'; title: string; firedAt: string }[];
		series?: Record<string, [number, number | null, number, number][]>;
		repo?: Repository;
		source?: VendorReadsService['sourceCode'];
	} = {},
) {
	const repo = over.repo ?? REPO;
	const projects = { repository: () => ({ repo }) } as unknown as ProjectsService;
	const ops = vi.fn(async () => ({ state: 'ok', readAt: 'now', data: { at: 'now', switches: [] } }));
	const reads = {
		sourceCode:
			over.source ??
			(async <T>(_p: string, _r: string, read: (repo: string, key: string) => Promise<T>) => ({
				state: 'ok',
				readAt: 'now',
				data: await read('o/r', 'gh'),
			})),
		ops,
	} as unknown as VendorReadsService;
	const call = vi.fn(async (method: string, path: string, body?: unknown) => {
		const v = over.helper ? over.helper(method, path, body) : undefined;
		if (v === undefined) throw new Error('helper down');
		return v;
	});
	const runner = { call } as unknown as RunnerClient;
	const alerts = { firing: () => over.firing ?? [] } as unknown as LocalAlerts;
	const requests = vi.fn((env: string) => ({ series: over.series?.[env] ?? [] }));
	const agents = { frames: () => over.frames ?? [], requests } as unknown as AgentRegistry;
	const d = mkdtempSync(join(tmpdir(), 'rc-family-reads-'));
	dirs.push(d);
	const history = new CheckHistory(() => d);
	const backups = vi.fn();
	const checks = { agentRows: () => over.rows ?? [], backups } as unknown as FamilyChecks;
	const f = new FamilyReads(projects, reads, runner, alerts, agents, checks);
	f.history = history;
	f.now = () => NOW;
	return { f, call, ops, history, backups, requests };
}
const data = <T>(a: VendorAnswer<T>): T => {
	if (a.state !== 'ok') throw new Error(a.message);
	return a.data;
};

describe('small words of the families’ reads', () => {
	it('says the stack’s API in a word, an environment’s release tier and a tag’s short name', () => {
		expect(shopWords(null)).toBe('not running');
		expect(shopWords({ status: 503, body: null })).toBe('answered 503');
		expect(shopWords({ body: null })).toBe('answered 500');
		expect(shopWords({ status: 200, body: { status: 'degraded' } })).toBe('degraded');
		expect(shopWords({ status: 200, body: {} })).toBe('ok');
		expect(shopWords({ status: 200, body: { status: '' } })).toBe('ok');
		expect(shopWords({ status: 200, body: 'plain' })).toBe('ok');
		expect([tierOf('production'), tierOf('staging'), tierOf('development'), tierOf('local')]).toEqual([
			'production',
			'staging',
			'development',
			null,
		]);
		expect(shortTag('staging-20261206-221400-ab12cd34')).toBe('staging-20261206-2214');
	});
});

describe('Overview (G-01)', () => {
	it('draws the orb, the figures and a card per environment from this Mac, the agents and the checks', async () => {
		const { f, history } = make({
			helper: (_m, path) =>
				path === '/mac'
					? { memory: { used: 73, total: 100 }, cpu: { used: 57.6 }, disk: { used: 91, total: 100 } }
					: path === '/docker'
						? {
								reachable: true,
								containers: [
									{ name: 'a', state: 'running', status: 'Up (healthy)' },
									{ name: 'b', state: 'running', status: 'Up (unhealthy)' },
									{ name: 'c', state: 'exited', status: 'Exited' },
								],
							}
						: { stack: { status: 200, body: { status: 'ok' } } },
			frames: [
				frame('staging', 'web-1', { requests: {} as AgentFrame['requests'] }),
				frame('staging', 'app-1', { containers: [{ name: 'x', state: 'exited', health: '' }] } as never),
				frame('production', 'old', { at: new Date(NOW - 600_000).toISOString() }),
			],
			rows: [
				{ environment: 'staging', server: 'web-1', last_at: new Date(NOW).toISOString() },
				{ environment: 'production', server: 'db-1', last_at: '2026-12-07T04:29:45.000Z' },
				{ environment: 'production', server: 'db-2', last_at: null },
			],
			firing: [
				{ level: 'amber', title: 'Old warning', firedAt: '2026-12-07T01:00:00Z' },
				{ level: 'amber', title: 'mac-test’s agent is silent', firedAt: '2026-12-07T04:32:00Z' },
			],
			series: {
				staging: [
					[1, 180, 0.01, 120],
					[2, null, 0, 0],
					[3, 240, 0, 180],
				],
			},
		});
		history.record('env:local', 'ok', NOW);
		history.record('containers:local', 'ok', NOW);
		const o = data(await f.overview('p', 'r'));
		expect(o.orb).toEqual({ up: 4, total: 6, warnings: 4, unread: false, note: null });
		expect(o.requests).toEqual({ perSecond: 1.7, p95: 240, errorShare: 1.2 / 300 });
		expect(o.containers).toMatchObject({ up: 4, total: 6, where: 'this Mac · 2 servers' });
		expect(o.containers.beats.at(-1)).toBe('ok');
		expect(o.alerts).toMatchObject({ open: 2, line: 'mac-test’s agent is silent', tone: 'a' });
		expect(o.mac).toEqual({ ram: 73, cpu: 58, disk: 91 });
		expect(
			o.environments.map((e) => [e.name, e.state, e.who, e.ram, e.cpu, e.disk, e.domain, e.silentSince, e.shop]),
		).toEqual([
			['local', 'live', 'this Mac', 73, 58, 91, null, null, 'ok'],
			['staging', 'live', 'web-1 and 1 more', 50, 42, 25, 'staging.sahatextile.com', null, null],
			['production', 'silent', 'db-1', null, null, null, 'sahatextile.com', '2026-12-07T04:29:45.000Z', null],
			['tools', 'none', 'no server yet', null, null, null, null, null, null],
		]);
		expect(o.environments[0]?.beats.at(-1)).toBe('ok');
	});

	it('says nothing was read when the helper and every agent are silent, and a red alert turns the line red', async () => {
		const { f } = make({
			frames: [
				frame('staging', 'web-1', {
					host: { cpu: null, memTotal: null, memUsed: null, diskTotal: null, diskUsed: null },
				} as never),
			],
			firing: [{ level: 'red', title: 'Disk full', firedAt: '2026-12-07T04:00:00Z' }],
		});
		const o = data(await f.overview('p', 'r'));
		expect(o.orb).toMatchObject({ up: 2, total: 2, unread: false });
		expect(o.requests).toEqual({ perSecond: null, p95: null, errorShare: null });
		expect(o.alerts).toMatchObject({ open: 1, line: 'Disk full', tone: 'r' });
		expect(o.mac).toEqual({ ram: null, cpu: null, disk: null });
		expect(o.environments[0]).toMatchObject({ state: 'down', shop: 'not running' });
		expect(o.environments[1]).toMatchObject({ state: 'live', who: 'web-1', ram: null, cpu: null, disk: null });
		const none = data(
			await make({
				helper: (_m, p) =>
					p === '/mac' ? { memory: { used: 1, total: 0 }, cpu: null, disk: null } : undefined,
			}).f.overview('p', 'r'),
		);
		expect(none.orb).toMatchObject({ up: 0, total: 0, unread: true });
		expect(none.alerts).toMatchObject({ open: 0, line: 'none open', tone: 'g' });
		expect(none.containers.where).toBe('this Mac');
		expect(none.mac).toEqual({ ram: null, cpu: null, disk: null });
		const one = data(
			await make({
				frames: [frame('staging', 'web-1', { requests: {} as AgentFrame['requests'] })],
				series: { staging: [[1, null, 0, 0]] },
			}).f.overview('p', 'r'),
		);
		expect(one.containers.where).toBe('this Mac · 1 server');
		expect(one.requests).toEqual({ perSecond: 0, p95: null, errorShare: null });
	});

	it('gives the checks’ last results by id', () => {
		const { f, history } = make();
		history.record('alerts', 'failed', NOW);
		expect(f.checksOf(['alerts']).checks[0]).toMatchObject({ id: 'alerts', lastAt: new Date(NOW).toISOString() });
	});
});

describe('Job logs (G-02)', () => {
	it('reads the job, its run’s number and its whole log', async () => {
		const { f } = make();
		f.github = vi.fn(async (path: string) =>
			path.includes('/jobs/')
				? {
						run_id: 9,
						name: 'Tests at 100% coverage',
						conclusion: 'failure',
						steps: [
							{
								name: 'Tests and coverage',
								started_at: '2026-12-05T19:42:00Z',
								completed_at: '2026-12-05T20:00:00Z',
							},
							{ name: 'Later' },
						],
					}
				: { run_number: 74 },
		);
		f.githubText = vi.fn(async () => '2026-12-05T19:59:17Z FAIL  adapters-db-mongo\n2026-12-05T19:59:18Z ok\n');
		const j = data(await f.jobLog('p', 'r', '123'));
		expect(f.github).toHaveBeenCalledWith('/repos/o/r/actions/jobs/123', 'gh');
		expect(f.github).toHaveBeenCalledWith('/repos/o/r/actions/runs/9', 'gh');
		expect(j).toMatchObject({ run: 74, conclusion: 'failure', lines: 2 });
		expect(j.errors).toEqual([
			{ step: 'Tests and coverage', at: '2026-12-05T19:59:17.000Z', text: 'FAIL  adapters-db-mongo' },
		]);
		f.github = vi.fn(async () => ({ status: 'in_progress' }));
		expect(data(await f.jobLog('p', 'r', '124')).conclusion).toBe('in_progress');
	});

	it('reads GitHub’s JSON with the sign-in', async () => {
		const { f } = make();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ status: 200, headers: new Headers(), json: async () => ({ run_number: 7 }) })),
		);
		expect(await f.github('/repos/o/r/actions/runs/g1-only', 'k')).toEqual({ run_number: 7 });
	});

	it('reads GitHub’s text answers and says the status it refused with', async () => {
		const { f } = make();
		const fetchStub = vi.fn(async () => ({ ok: true, status: 200, text: async () => 'log' }));
		vi.stubGlobal('fetch', fetchStub);
		expect(await f.githubText('/x', 'k')).toBe('log');
		expect(fetchStub).toHaveBeenCalledWith(
			'https://api.github.com/x',
			expect.objectContaining({ headers: expect.objectContaining({ accept: 'application/vnd.github+json' }) }),
		);
		fetchStub.mockResolvedValueOnce({ ok: false, status: 404, text: async () => '' });
		await expect(f.githubText('/repos/o/r/actions/jobs/1/logs?x=1', 'k')).rejects.toThrow(
			'GitHub answered 404 for /repos/o/r/actions/jobs/1/logs.',
		);
	});
});

describe('Dependencies (G-03)', () => {
	const LOCK = `importers:\n\n  .:\n    dependencies:\n      h3:\n        specifier: 1.0.0\n        version: 1.0.0\n      gone:\n        specifier: 1.0.0\n        version: 1.0.0\n      '@scope/x':\n        specifier: 1.0.0\n        version: 1.0.0\n`;
	it('reads the lockfile of the newest commit CI ran and each package’s latest from the registry, kept an hour', async () => {
		const { f } = make();
		f.github = vi.fn(async (path: string) =>
			path.includes('/actions/runs')
				? { workflow_runs: [{ head_sha: 'c19ea39', head_branch: 'feat/combined-after-pr6' }] }
				: { default_branch: 'main' },
		);
		f.githubText = vi.fn(async () => LOCK);
		f.latest = vi.fn(async (name: string) => {
			if (name === 'gone') throw new Error('offline');
			return name === 'h3' ? '2.0.0' : null;
		});
		const a = data(await f.outdated('p', 'r', false));
		expect(f.githubText).toHaveBeenCalledWith(
			'/repos/o/r/contents/pnpm-lock.yaml?ref=c19ea39',
			'gh',
			'application/vnd.github.raw',
		);
		expect(a.ref).toBe('feat/combined-after-pr6');
		expect(a.packages).toEqual([{ name: 'h3', current: '1.0.0', latest: '2.0.0', behind: 'major' }]);
		await f.outdated('p', 'r', false);
		expect(f.githubText).toHaveBeenCalledTimes(1);
		await f.outdated('p', 'r', true);
		expect(f.githubText).toHaveBeenCalledTimes(2);
		f.now = () => NOW + 2 * 3_600_000;
		// Nothing ran yet: the default branch's lockfile.
		f.github = vi.fn(async (path: string) =>
			path.includes('/actions/runs') ? { workflow_runs: [] } : { default_branch: 'main' },
		);
		const b = data(await f.outdated('p', 'r', false));
		expect(f.githubText).toHaveBeenLastCalledWith(
			'/repos/o/r/contents/pnpm-lock.yaml',
			'gh',
			'application/vnd.github.raw',
		);
		expect(b.ref).toBe('main');
	});

	it('asks the npm registry for a package’s latest version', async () => {
		const { f } = make();
		const fetchStub = vi.fn(async (): Promise<{ ok: boolean; json: () => Promise<unknown> }> => ({
			ok: true,
			json: async () => ({ latest: '22.2.4' }),
		}));
		vi.stubGlobal('fetch', fetchStub);
		expect(await f.latest('@angular/core')).toBe('22.2.4');
		expect(fetchStub).toHaveBeenCalledWith(
			'https://registry.npmjs.org/-/package/@angular%2fcore/dist-tags',
			expect.anything(),
		);
		fetchStub.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
		expect(await f.latest('x')).toBeNull();
		fetchStub.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
		expect(await f.latest('x')).toBeNull();
	});
});

describe('Images (G-04)', () => {
	it('reads the repository’s images with the GitHub sign-in', async () => {
		const { f } = make();
		f.images = vi.fn(async () => ({ images: [] }));
		expect(data(await f.ghcr('p', 'r'))).toEqual({ images: [] });
		expect(f.images).toHaveBeenCalledWith('o/r', 'gh');
	});
});

describe('APM’s release flags (G-05)', () => {
	it('flags each local pipeline that passed this week', async () => {
		const { f } = make({
			helper: () => [
				{ kind: 'pipeline', status: 'passed', finishedAt: '2026-12-06T22:14:09.000Z' },
				{ kind: 'pipeline', status: 'passed', finishedAt: '2026-11-01T00:00:00.000Z' },
				{ kind: 'pipeline', status: 'failed', finishedAt: '2026-12-06T23:00:00.000Z' },
				{ kind: 'stack', status: 'passed', finishedAt: '2026-12-06T23:00:00.000Z' },
				{ kind: 'pipeline', status: 'passed', finishedAt: null },
			],
		});
		expect(data(await f.releases('p', 'r', 'local'))).toEqual({
			environment: 'local',
			flags: [
				{
					name: 'local-20261207-0344',
					at: '2026-12-06T22:14:09.000Z',
					commit: '',
					changes: 'a local pipeline passed at 03:44 India time',
				},
			],
		});
		expect(data(await make().f.releases('p', 'r', 'local')).flags).toEqual([]);
	});

	it('flags a server environment’s release tags of this week, oldest first, with what each brought', async () => {
		const { f } = make();
		f.github = vi.fn(async (path: string) => {
			if (path.includes('/compare/3333...1111222'))
				return {
					ahead_by: 2,
					commits: [{ commit: { message: 'first\nbody' } }, { commit: { message: 'second' } }],
				};
			if (path.includes('/compare/1111222')) throw new Error('GitHub answered 502.');
			return [
				{ ref: 'refs/tags/staging-20261207-051200-ab12cd34', object: { sha: 'ab12cd34ef' } },
				{ ref: 'refs/tags/staging-20261206-221400-11112222', object: { sha: '11112222aa' } },
				{ ref: 'refs/tags/staging-20261101-000000-33334444', object: { sha: '3333' } },
				{ ref: 'refs/tags/staging-next', object: { sha: 'x' } },
			];
		});
		expect(data(await f.releases('p', 'r', 'staging')).flags).toEqual([
			{
				name: 'staging-20261206-2214',
				at: '2026-12-06T22:14:00Z',
				commit: '1111222',
				changes: '2 commits since staging-20261101-0000: second; first',
			},
			{
				name: 'staging-20261207-0512',
				at: '2026-12-07T05:12:00Z',
				commit: 'ab12cd3',
				changes: 'since staging-20261206-2214',
			},
		]);
		f.github = vi.fn(async (path: string) =>
			path.includes('/compare/')
				? { ahead_by: 1, commits: [{ commit: { message: 'only' } }] }
				: [
						{ ref: 'refs/tags/production-20261206-221400-11112222', object: { sha: '11112222aa' } },
						{ ref: 'refs/tags/production-20261207-051200-ab12cd34', object: { sha: 'ab12cd34ef' } },
					],
		);
		expect(data(await f.releases('p', 'r', 'production')).flags.map((x) => x.changes)).toEqual([
			'the first release here',
			'1 commit since production-20261206-2214: only',
		]);
		await expect(f.releases('p', 'r', 'nowhere')).rejects.toThrow(NotFoundException);
	});
});

describe('Database rings (G-08)', () => {
	const DOCKER = {
		containers: [
			{ name: 'saha-textile-fy2526-audit-mongo', state: 'running' },
			{ name: 'saha-textile-mongo', state: 'running' },
		],
	};
	it('reads this Mac’s MongoDB: connections, the cache’s hits and the replica set', async () => {
		const { f, call } = make({
			helper: (_m, path) =>
				path === '/docker'
					? DOCKER
					: {
							server: {
								version: '9.0.4',
								uptime: 313_200,
								connections: { current: 37, available: 204_369 },
								cache: { requested: 1000, read: 20 },
							},
							rs: [{ name: '127.0.0.1:27017', state: 'PRIMARY', health: 1 }],
						},
		});
		expect(data(await f.database('p', 'r', 'local'))).toEqual({
			environment: 'local',
			where: 'this Mac',
			version: '9.0.4',
			open: 37,
			free: 204_369,
			cacheHit: 98,
			members: [{ name: '127.0.0.1:27017', state: 'PRIMARY', healthy: true }],
			upSeconds: 313_200,
		});
		expect(call).toHaveBeenLastCalledWith(
			'GET',
			'/inspect/mongo?container=saha-textile-mongo&db=saha_textile_local',
			undefined,
			60_000,
		);
		const bare = make({
			helper: (_m, path) =>
				path === '/docker'
					? { containers: [{ name: 'saha-textile-fy2526-audit-mongo', state: 'running' }] }
					: { server: {}, rs: 'none' },
		});
		expect(data(await bare.f.database('p', 'r', 'local'))).toMatchObject({
			version: null,
			cacheHit: null,
			members: [],
		});
		const none = make({ helper: () => ({ containers: [{ name: 'saha-textile-api', state: 'running' }] }) });
		expect(await none.f.database('p', 'r', 'local')).toEqual({
			state: 'error',
			message: 'The local MongoDB container is not running.',
		});
	});

	it('reads a server’s report through its monitor login: connections and how long it has run', async () => {
		const { f, call } = make({
			helper: () => ({ uptimeSeconds: 7200, connections: { current: 12, available: 800 } }),
		});
		expect(data(await f.database('p', 'r', 'staging'))).toEqual({
			environment: 'staging',
			where: 'Staging',
			version: null,
			open: 12,
			free: 800,
			cacheHit: null,
			members: null,
			upSeconds: 7200,
		});
		expect(call).toHaveBeenCalledWith(
			'POST',
			'/server/observe',
			expect.objectContaining({ project: 'p', environment: 'staging', request: 'db-report' }),
			60_000,
		);
		const odd = make({ helper: () => ({ connections: 'x' }) });
		expect(data(await odd.f.database('p', 'r', 'production'))).toMatchObject({
			open: null,
			free: null,
			upSeconds: 0,
		});
		const said = make({ helper: () => ({ error: 'No monitor login on this server yet.' }) });
		expect(await said.f.database('p', 'r', 'staging')).toEqual({
			state: 'not-connected',
			message: 'No monitor login on this server yet.',
		});
		const zoneless = make({ repo: { ...REPO, edge: [] } as unknown as Repository });
		expect((await zoneless.f.database('p', 'r', 'staging')).state).toBe('not-connected');
		const otherZone = make({
			repo: { ...REPO, edge: [{ vendor: 'cloudflare', zones: ['example.com'] }] } as unknown as Repository,
			helper: () => ({ connections: {} }),
		});
		expect((await otherZone.f.database('p', 'r', 'tools')).state).toBe('ok');
		const noEdge = make({ repo: { ...REPO, edge: [{ vendor: 'other' }] } as unknown as Repository });
		expect((await noEdge.f.database('p', 'r', 'staging')).state).toBe('not-connected');
	});
});

describe('Nightly backups (G-10) and switches (G-11)', () => {
	it('lists each of the environment’s servers that keeps a backup, newest night first', () => {
		const { f, history, backups } = make();
		history.recordBackup('staging/db-1', { at: '2026-12-06T21:00:00Z', ok: true, reason: null });
		history.recordBackup('production/db-1', { at: '2026-12-06T21:00:00Z', ok: true, reason: null });
		expect(data(f.backups('p', 'r', 'staging'))).toEqual({
			environment: 'staging',
			servers: [{ server: 'db-1', events: [{ at: '2026-12-06T21:00:00Z', ok: true, reason: null }] }],
		});
		expect(backups).toHaveBeenCalled();
	});

	it('reads the switches through the operations address', async () => {
		const { f, ops } = make();
		expect((await f.switches('p', 'r', 'staging')).state).toBe('ok');
		expect(ops).toHaveBeenCalledWith('p', 'r', 'staging', 'switches');
	});
});

describe('the families’ routes', () => {
	it('checks every query with its contract and hands the rest to the reads', async () => {
		const reads = {
			overview: vi.fn(async () => 'o'),
			checksOf: vi.fn(() => 'c'),
			jobLog: vi.fn(async () => 'j'),
			outdated: vi.fn(async () => 'd'),
			ghcr: vi.fn(async () => 'i'),
			releases: vi.fn(async () => 'r'),
			database: vi.fn(async () => 'b'),
			backups: vi.fn(() => 'k'),
			switches: vi.fn(async () => 's'),
		};
		const c = new FamilyReadsController(reads as unknown as FamilyReads);
		expect(await c.overview('p', 'r')).toBe('o');
		expect(c.checks({ ids: 'alerts,,env:local' })).toBe('c');
		expect(reads.checksOf).toHaveBeenCalledWith(['alerts', 'env:local']);
		expect(await c.jobLog('p', 'r', { job: '123' })).toBe('j');
		expect(() => c.jobLog('p', 'r', { job: '1;rm' })).toThrow();
		expect(await c.outdated('p', 'r', {})).toBe('d');
		expect(reads.outdated).toHaveBeenLastCalledWith('p', 'r', false);
		await c.outdated('p', 'r', { fresh: '1' });
		expect(reads.outdated).toHaveBeenLastCalledWith('p', 'r', true);
		expect(await c.images('p', 'r')).toBe('i');
		expect(await c.releases('p', 'r', { env: 'staging' })).toBe('r');
		expect(() => c.releases('p', 'r', { env: '../x' })).toThrow();
		expect(await c.database('p', 'r', { env: 'local' })).toBe('b');
		expect(c.backups('p', 'r', { env: 'staging' })).toBe('k');
		expect(await c.switches('p', 'r', { env: 'staging' })).toBe('s');
	});
});

describe('review R7 of 12 Dec', () => {
	it('M3: reads every release tag of the environment through its own prefix, however many tags the repository holds', async () => {
		const { f } = make();
		const paths: string[] = [];
		f.github = vi.fn(async (path: string) => {
			paths.push(path);
			if (path.endsWith('/git/matching-refs/tags/production-'))
				return [
					{
						ref: 'refs/tags/production-20261206-221400-11112222',
						object: { sha: '11112222aa', type: 'commit' },
					},
					{ ref: 'refs/tags/production-hotfix', object: { sha: 'x', type: 'commit' } },
				];
			// The repository's tags list, highest name first: a page of staging's alone.
			return Array.from({ length: 100 }, (_, i) => ({
				name: `staging-20261207-0${String(i).padStart(5, '0')}-ab12cd34`,
				commit: { sha: 'ab12cd34' },
			}));
		});
		expect(data(await f.releases('p', 'r', 'production')).flags).toEqual([
			{
				name: 'production-20261206-2214',
				at: '2026-12-06T22:14:00Z',
				commit: '1111222',
				changes: 'the first release here',
			},
		]);
		expect(paths).toEqual(['/repos/o/r/git/matching-refs/tags/production-']);
		// An environment without a release tier has no tags to read.
		expect(data(await f.releases('p', 'r', 'tools')).flags).toEqual([]);
		expect(paths).toHaveLength(1);
	});

	it('L4: keeps a MongoDB report a minute, so the rings never open a session to the server more often', async () => {
		let now = NOW;
		const { f, call } = make({ helper: () => ({ uptimeSeconds: 60, connections: { current: 1, available: 9 } }) });
		f.now = () => now;
		const first = await f.database('p', 'r', 'staging');
		now += 59_000;
		expect(await f.database('p', 'r', 'staging')).toBe(first);
		expect(call).toHaveBeenCalledTimes(1);
		now += 2_000;
		await f.database('p', 'r', 'staging');
		expect(call).toHaveBeenCalledTimes(2);
		// A report that failed is never kept.
		const down = make();
		await down.f.database('p', 'r', 'staging');
		await down.f.database('p', 'r', 'staging');
		expect(down.call).toHaveBeenCalledTimes(2);
	});

	it('L8: says — for a memory or disk the agent did not send, and requests a second over the minutes it covered', async () => {
		const { f } = make({
			frames: [
				frame('staging', 'web-1', {
					requests: {} as AgentFrame['requests'],
					host: { cpu: 12, memTotal: 1000, memUsed: null, diskTotal: 100, diskUsed: null },
				} as never),
			],
			series: {
				staging: [
					[1, 300, 0, 60],
					[2, 500, 0, 120],
				],
			},
		});
		const o = data(await f.overview('p', 'r'));
		expect(o.environments[1]).toMatchObject({ state: 'live', ram: null, cpu: 12, disk: null });
		// 180 requests over the two minutes the agent covered, not over five.
		expect(o.requests.perSecond).toBe(1.5);
	});

	it('L9: names and says a local release in India time', async () => {
		const { f } = make({
			helper: () => [{ kind: 'pipeline', status: 'passed', finishedAt: '2026-12-06T22:14:09.000Z' }],
		});
		expect(data(await f.releases('p', 'r', 'local')).flags[0]).toMatchObject({
			name: 'local-20261207-0344',
			changes: 'a local pipeline passed at 03:44 India time',
		});
	});

	it('L10: reads a job’s log piece by piece and keeps only its last part, from a whole line', async () => {
		const { f } = make();
		const pieces = ['aaaa\nbb', 'bb\ncccc\n', 'dddd\n'];
		const stream = () =>
			new ReadableStream<Uint8Array>({
				start(c) {
					for (const p of pieces) c.enqueue(new TextEncoder().encode(p));
					c.close();
				},
			});
		const fetchStub = vi.fn(async () => ({ ok: true, status: 200, body: stream(), text: async () => 'whole' }));
		vi.stubGlobal('fetch', fetchStub);
		// Under the cap: all of it.
		expect(await f.githubText('/x', 'k', undefined, 1000)).toBe('aaaa\nbbbb\ncccc\ndddd\n');
		// Over it: the last pieces, from the first whole line.
		expect(await f.githubText('/x', 'k', undefined, 12)).toBe('cccc\ndddd\n');
		// One piece larger than the cap: its tail.
		fetchStub.mockResolvedValueOnce({
			ok: true,
			status: 200,
			body: new ReadableStream<Uint8Array>({
				start(c) {
					c.enqueue(new TextEncoder().encode('one\ntwo\nthree\n'));
					c.close();
				},
			}),
			text: async () => 'whole',
		});
		expect(await f.githubText('/x', 'k', undefined, 8)).toBe('three\n');
		// No body to read in pieces, or no cap: the answer's text.
		fetchStub.mockResolvedValueOnce({
			ok: true,
			status: 200,
			body: null as unknown as ReadableStream<Uint8Array>,
			text: async () => 'whole',
		});
		expect(await f.githubText('/x', 'k', undefined, 8)).toBe('whole');
		// The job log is read with the cap.
		f.github = vi.fn(async (path: string) => (path.includes('/jobs/') ? { run_id: 9 } : { run_number: 1 }));
		f.githubText = vi.fn(async () => '');
		await f.jobLog('p', 'r', '5');
		expect(f.githubText).toHaveBeenCalledWith('/repos/o/r/actions/jobs/5/logs', 'gh', undefined, 8 * 1024 * 1024);
	});
});

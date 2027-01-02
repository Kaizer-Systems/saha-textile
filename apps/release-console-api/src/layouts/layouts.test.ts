import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
	type AgentFrame,
	type AgentsView,
	type LayoutFile,
	repositorySchema,
} from '@saha-textile/release-console-contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetDeployed, forgetLogs } from './layout-github.js';
import { LayoutPlanner } from './layout-planner.js';
import { LayoutsController } from './layouts.controller.js';
import { LayoutsService, acceptedWords, keptOf, moveUnderWay, switchedMove } from './layouts.service.js';
import { movesNow, saveWatch } from './move-watch-store.js';
import { HelperError } from '../runner/runner-client.js';
import { ConsoleStore } from '../store/console-store.js';
import { rowsOf } from '../store/whole.fixture.js';
import { VendorError } from '../vendors/http.js';

import type { doWrites } from '../vendors/do-writes.js';

import type { LayoutHttp } from './layout-github.js';

const GROUPED = readFileSync(join(process.cwd(), '../../docker/production/layouts/examples/grouped.yaml'), 'utf8');
/** Search moves to a new server, db-2, as in the brief's D1. */
const WITH_DB2 = GROUPED.replace(
	'parts: [mongo, redis, search], volume: 100 }',
	'parts: [mongo, redis], volume: 100 }',
).replace('copies:', '  db-2: { region: blr1, size: s-1vcpu-2gb, parts: [search], volume: 20 }\ncopies:');
const PIN = '135790';
const NOW = Date.parse('2026-12-07T10:00:00.000Z');
const TAG = 'production-20261202-091200-4b1c9e2a';
const B64 = (text: string) => ({ content: Buffer.from(text).toString('base64') });

const repo = repositorySchema.parse({
	id: 'saha-textile',
	name: 'saha-textile',
	sourceCode: { vendor: 'github', repository: 'o/r', keyId: 'gh' },
	environments: [
		{ name: 'local', label: 'Local' },
		{ name: 'staging', label: 'Staging', cloudId: 'elsewhere' },
		{ name: 'production', label: 'Production', cloudId: 'digitalocean' },
		{ name: 'qa', label: 'QA', cloudId: 'digitalocean' },
	],
	cloud: [{ id: 'digitalocean', vendor: 'digitalocean', keyIds: ['do'] }],
});
const keyless = repositorySchema.parse({ ...repo, sourceCode: { vendor: 'github', repository: 'o/r', keyId: 'none' } });
const gitlab = repositorySchema.parse({ ...repo, sourceCode: { vendor: 'gitlab', repository: 'o/r', keyId: 'gh' } });

interface World {
	file?: string | null;
	previous?: string | null;
	tags?: string[];
	runs?: Record<string, unknown>[];
	jobs?: Record<number, { id: number; status: string; steps?: Record<string, unknown>[] }[]>;
	logs?: Record<number, string>;
	dispatch?: number;
	cancel?: number;
	tagsStatus?: number;
	/** The layout file at a deploy run's commit. */
	atSha?: Record<string, string>;
	runsStatus?: number;
	/** The layout file's newest commit time on its branch. */
	saved?: string;
}
function github(w: World) {
	const sent: string[] = [];
	const http: LayoutHttp = {
		get: vi.fn(async (url: string) => {
			const answer = (status: number, body: unknown = null) => ({ status, headers: new Headers(), body });
			if (url.includes('/layouts/production.yaml?ref=main'))
				return w.file ? answer(200, B64(w.file)) : answer(404);
			if (url.includes(`/layouts/production.yaml?ref=${TAG}`))
				return w.previous ? answer(200, B64(w.previous)) : answer(404);
			const sha = /layouts\/production\.yaml\?ref=(sha\w+)/.exec(url)?.[1];
			if (sha) return w.atSha?.[sha] ? answer(200, B64(w.atSha[sha])) : answer(404);
			if (url.includes('/parts/search.yaml'))
				return answer(200, B64('    image: getmeili/meilisearch:v1.16.0\n'));
			if (url.includes('/parts/')) return answer(404);
			if (url.endsWith('/git/matching-refs/tags/production-'))
				return answer(
					w.tagsStatus ?? 200,
					(w.tags ?? []).map((name) => ({
						ref: `refs/tags/${name}`,
						object: { sha: 'abc', type: 'commit' },
					})),
				);
			if (url.includes('deploy.yml/runs')) return answer(w.runsStatus ?? 200, { workflow_runs: w.runs ?? [] });
			if (url.includes('/commits?path=docker%2Fproduction%2Flayouts%2Fproduction.yaml&sha=main'))
				return w.saved ? answer(200, [{ commit: { committer: { date: w.saved } } }]) : answer(404);
			const job = /\/runs\/(\d+)\/jobs/.exec(url);
			if (job)
				return answer(200, {
					jobs: (w.jobs?.[Number(job[1])] ?? []).map((j) => ({ ...j, name: 'Deploy to production' })),
				});
			return answer(404);
		}),
		send: vi.fn(async (_m, url: string, _k, payload: unknown) => {
			sent.push(JSON.stringify(payload));
			return {
				status: w.dispatch ?? 204,
				headers: new Headers(),
				body: { message: 'Unexpected inputs provided' },
			};
		}),
		log: vi.fn(async (url: string) => w.logs?.[Number(/jobs\/(\d+)\/logs/.exec(url)?.[1])] ?? null),
		post: vi.fn(async () => w.cancel ?? 202),
	};
	return { http, sent };
}

const frame = (server: string, services: string[], volumes?: AgentFrame['volumes']): AgentFrame => ({
	v: 1,
	server,
	environment: 'production',
	at: new Date(NOW).toISOString(),
	seq: 1,
	host: {
		cores: [10],
		cpu: 22,
		memTotal: 4 * 1024 ** 3,
		memUsed: 1.64 * 1024 ** 3,
		diskTotal: 80 * 1024 ** 3,
		diskUsed: 20 * 1024 ** 3,
		netRx: 1,
		netTx: 1,
		load1: 0.1,
		uptimeS: 1,
	},
	containers: services.map((service) => ({
		name: `production-${service}-1`,
		service,
		image: service === 'redis' ? 'redis:8.8.4-alpine' : `${service}:1`,
		digest: '',
		state: 'running',
		health: service === 'api' ? 'unhealthy' : 'healthy',
		restarts: 0,
		startedAt: null,
		release: null,
		oomKilled: false,
		cpu: 1,
		mem: 1,
		memLimit: null,
		netRx: 1,
		netTx: 1,
		blkRead: 1,
		blkWrite: 1,
	})),
	links: [],
	...(volumes ? { volumes } : {}),
});
const seen = (server: string, services: string[], volumes?: AgentFrame['volumes']) => ({
	environment: 'production',
	server,
	enrolledAt: '',
	lastAt: new Date(NOW - 2000).toISOString(),
	silent: false,
	frame: frame(server, services, volumes),
});
const GB = 1024 ** 3;

function service(
	w: World,
	opts: {
		agents?: AgentsView['agents'];
		quiet?: boolean;
		repo?: typeof repo;
		noKey?: boolean;
		doKey?: boolean;
		pinOk?: boolean;
		cfKey?: boolean;
		doRead?: boolean;
	} = {},
) {
	const projects = {
		repository: vi.fn((p: string) => {
			if (p !== 'saha-textile') throw new NotFoundException(`No project ${p}.`);
			return {
				project: {
					id: 'saha-textile',
					keys: [
						{ id: 'gh', kind: 'github-token' },
						...(opts.doKey === false ? [] : [{ id: 'do', kind: opts.doRead ? 'do-read' : 'do-change' }]),
						...(opts.cfKey ? [{ id: 'cf', kind: 'cf-change' }] : []),
					],
				},
				repo: opts.repo ?? repo,
			};
		}),
		valueOf: vi.fn(async (ref: { id: string }) => (opts.noKey && ref.id === 'gh' ? null : `key-${ref.id}`)),
	};
	const lock = {
		confirm: vi.fn((_s: unknown, pin: string) => {
			if (opts.pinOk === false || pin !== PIN) throw new ForbiddenException('Wrong PIN or password.');
		}),
	};
	const store = new ConsoleStore();
	const agents = {
		view: vi.fn(() => ({ everyMs: 2000, agents: opts.agents ?? [] })),
		history: vi.fn((_e: string, server: string, _c: string, names: string[]) =>
			server === 'quiet-1'
				? []
				: names[0] === 'net_rx_rate'
					? [
							{
								source: 'x',
								name: 'net_rx_rate',
								points: opts.quiet ? [[Date.parse('2026-12-01T03:00:00Z'), 1]] : [],
							},
						]
					: [{ source: 'x', name: 'mem', points: [[NOW, 300 * 1024 ** 2]] }],
		),
	};
	const helperCalls: { path: string; body: Record<string, unknown> }[] = [];
	const helper = {
		call: vi.fn(async (_m: string, path: string, body: Record<string, unknown>) => {
			helperCalls.push({ path, body });
			// The /servers folders: every server of these layouts has one, with its address.
			if (path.startsWith('/secrets?'))
				return {
					folders: ['web-1', 'app-1', 'db-1', 'db-2', 'saha-textile-production'].map((name) => ({
						folder: `servers/${name}`,
						rows: [{ name: 'PRIVATE_IP', state: 'set' }],
					})),
					errors: [],
				};
			if (path === '/layout/server-keys')
				return {
					folder: '/servers/db-3',
					saved: ['SSH_HOST', 'SSH_KNOWN_HOSTS', 'DEPLOY_SSH_KEY'],
					sshHost: 'ssh-production-db-3.example.test',
					knownHosts: 'ssh-production-db-3.example.test ssh-ed25519 AAAA',
					deployPublicKey: 'ssh-ed25519 BBBB',
					hostPublicKey: 'ssh-ed25519 AAAA',
				};
			return { folder: `/servers/${String(body['server'])}`, saved: ['PRIVATE_IP'] };
		}),
	};
	// The deploy's own layout code, loaded as on the Mac; its plans are recorded.
	const planner = new LayoutPlanner(helper as never, { available: () => false } as never);
	const plans: Record<string, unknown>[] = [];
	const plan = planner.plan.bind(planner);
	planner.plan = vi.fn(async (body: Record<string, unknown>) => {
		plans.push(body);
		return plan(body);
	});
	const s = new LayoutsService(projects as never, lock as never, store, agents as never, planner);
	const edges = edgesFor();
	s.edges = edges;
	const gh = github(w);
	s.http = gh.http;
	s.now = () => NOW;
	s.droplets = vi.fn(async () => [
		{
			id: 1,
			name: 'web-1',
			tags: [],
			networks: {
				v4: [
					{ type: 'private', ip_address: '10.0.0.11' },
					{ type: 'public', ip_address: '203.0.113.1' },
				],
			},
		},
		{
			id: 2,
			name: 'other',
			tags: ['saha-textile-production-db-2'],
			networks: { v4: [{ type: 'private', ip_address: '10.0.0.22' }] },
		},
		{ id: 3, name: 'public-only', networks: { v4: [{ type: 'public', ip_address: '203.0.113.5' }] } },
		{
			id: 4,
			name: 'app-1',
			networks: { v4: [{ type: 'private' }, { type: 'public', ip_address: '203.0.113.4' }] },
		},
	]);
	return { s, lock, store, helper, helperCalls, gh, agents, plans, planner, edges };
}

/** A stand-in DigitalOcean and Cloudflare for the edges: firewalls by name, writes recorded. */
function edgesFor(firewalls: Awaited<ReturnType<typeof doWrites.firewalls>> = []) {
	const writes: string[] = [];
	return {
		writes,
		do: {
			firewalls: vi.fn(async () => firewalls),
			createFirewall: vi.fn(async (_k: string, body: Record<string, unknown>) => {
				writes.push(`create ${String(body['name'])}`);
				return 'fw-new';
			}),
			updateFirewall: vi.fn(async (_k: string, id: string, body: Record<string, unknown>) => {
				writes.push(`update ${id} ${String(body['name'])}`);
			}),
			tagDroplet: vi.fn(async (_k: string, tag: string, id: number) => {
				writes.push(`tag ${id} ${tag}`);
			}),
		},
		cf: {
			zone: vi.fn(async (_k: string, name: string) => ({ id: `z-${name}`, name, accountId: 'a' })),
			repointHost: vi.fn(async (_k: string, _z: string, host: string, from: string, to: string) => {
				writes.push(`dns ${host} ${from} → ${to}`);
				return 'moved' as const;
			}),
		},
		ranges: vi.fn(async () => [
			'173.245.48.0/20',
			'103.21.244.0/22',
			'103.22.200.0/22',
			'103.31.4.0/22',
			'141.101.64.0/18',
		]),
	};
}

/** The repository with its Cloudflare zones and production's names. */
const edgedWith = (domains: string[]) =>
	repositorySchema.parse({
		...repo,
		environments: repo.environments.map((e) => (e.name === 'production' ? { ...e, domains } : e)),
		edge: [
			{ id: 'cloudflare', vendor: 'cloudflare', keyIds: ['cf'], zones: ['elsewhere.example', 'sahatextile.com'] },
		],
	});
const edged = edgedWith(['sahatextile.com']);

/** GitHub's answers to a layout's commit and pull request. */
function stubCommit() {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => ({
			status: 200,
			ok: true,
			json: async () =>
				url.endsWith('/graphql')
					? { data: { createCommitOnBranch: { commit: { oid: 'ccc3333', url: 'u' } } } }
					: url.endsWith('/pulls')
						? { number: 3, html_url: 'p3' }
						: { object: { sha: 's' } },
		})),
	);
}

const LIVE: World = { file: WITH_DB2, previous: GROUPED, tags: [TAG] };
const run = (id: number, title: string, extra: Record<string, unknown> = {}) => ({
	id,
	display_title: title,
	status: 'completed',
	conclusion: 'success',
	html_url: `https://github.com/o/r/actions/runs/${id}`,
	created_at: '2026-12-02T09:12:00Z',
	...extra,
});
const MOVED = 'Check: db-2 answers, has room, and runs the same version. search moves db-1 → db-2.';

describe('Run › Layout', () => {
	beforeEach(() => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-layouts-'));
		forgetLogs();
		forgetDeployed();
	});
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('explains an environment it cannot lay out', async () => {
		const { s } = service({});
		const why = async (env: string, p = 'saha-textile') => {
			const a = await s.view(p, 'saha-textile', env);
			return a.state === 'ok' ? 'ok' : a.message;
		};
		expect(await why('nowhere')).toBe('saha-textile has no environment nowhere.');
		expect(await why('local')).toBe('Local runs on this computer, so it has no servers to lay out.');
		expect(await why('qa')).toMatch(/neither development, staging nor production/);
		expect(await service({}, { repo: gitlab }).s.view('saha-textile', 'saha-textile', 'production')).toMatchObject({
			message: expect.stringMatching(/another vendor/),
		});
		expect(await service({}, { noKey: true }).s.view('saha-textile', 'saha-textile', 'production')).toMatchObject({
			message: 'GitHub is not connected for this repository. Add its key on the Connections screen.',
		});
		expect(await service({}, { repo: keyless }).s.view('saha-textile', 'saha-textile', 'production')).toMatchObject(
			{
				message: 'GitHub is not connected for this repository. Add its key on the Connections screen.',
			},
		);
		await expect(s.view('other', 'saha-textile', 'production')).rejects.toThrow(NotFoundException);
		// The same refusals are a 409 for the writes; another failure passes through.
		await expect(s.planOnly('saha-textile', 'saha-textile', 'local')).rejects.toMatchObject({ status: 409 });
		await expect(s.planOnly('other', 'saha-textile', 'production')).rejects.toThrow(NotFoundException);
	});

	it("reads today's arrangement when there is no file, no release and no agent", async () => {
		const { s, plans } = service({}, { doKey: false });
		const a = await s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		expect(a.data).toMatchObject({
			environment: 'production',
			label: 'Production',
			target: 'production',
			branch: 'main',
			live: null,
		});
		expect(a.data.plan.source).toBe('default');
		expect(a.data.servers).toEqual([
			{
				name: 'saha-textile-production',
				droplet: false,
				privateIp: null,
				cpu: null,
				ram: null,
				diskFreeGb: null,
				running: [],
			},
		]);
		expect(a.data.versions).toEqual({ search: 'meilisearch v1.16.0' });
		expect(a.data.quiet).toBeNull();
		expect(plans[0]).toMatchObject({
			environment: 'production',
			text: null,
			previous: null,
			folders: true,
		});
		// No agent: the checks are told nothing about the servers' figures, and the shop's state is not shown.
		expect(plans[0]?.['facts']).toEqual({ servers: {} });
		expect(a.data.shop).toBeNull();
		expect(a.data.dataGb).toEqual({});
	});

	it('gives Load balancing and Scaling the committed layout and its servers’ public addresses', async () => {
		const { s, plans } = service(LIVE);
		const r = await s.reading('saha-textile', 'saha-textile', 'production');
		expect(r.source).toBe('file');
		expect(r.context.target).toBe('production');
		expect(Object.keys(r.layout?.servers ?? {})).toContain('web-1');
		// web-1's droplet answers with its public address; a server with no droplet, or none public, has none.
		expect(r.addresses['web-1']).toBe('203.0.113.1');
		expect(Object.values(r.addresses)).toContain(null);
		expect(plans.at(-1)).toMatchObject({ environment: 'production', previous: null, folders: false });
		const none = service({}, { doKey: false });
		const d = await none.s.reading('saha-textile', 'saha-textile', 'production');
		expect(d).toMatchObject({ source: 'default', addresses: { 'saha-textile-production': null } });
		await expect(none.s.reading('saha-textile', 'saha-textile', 'local')).rejects.toThrow(/runs on this computer/);
		// A broken file: no layout, so no servers either.
		const broken = await service({ file: 'version: 2\n' }).s.reading('saha-textile', 'saha-textile', 'production');
		expect(broken).toMatchObject({ layout: null, addresses: {} });
		expect(broken.problems.length).toBeGreaterThan(0);
	});

	it('reads a layout with its live release, droplets, agents, moves, old copies and the quietest hour', async () => {
		const w: World = {
			...LIVE,
			runs: [
				run(12, 'Move production · redis · main', { status: 'in_progress', conclusion: null }),
				run(11, 'Move production · search · main'),
				run(10, 'Remove an old copy production · mongo · main'),
				run(9, 'Move production · mongo · main'),
				run(8, 'Move production · redis · main'),
			],
			jobs: {
				11: [{ id: 111, status: 'completed' }],
				9: [{ id: 91, status: 'completed' }],
				8: [{ id: 81, status: 'completed' }],
			},
			logs: { 111: MOVED, 91: MOVED.replaceAll('search', 'mongo'), 81: MOVED.replaceAll('search', 'redis') },
		};
		const silent = { ...seen('quiet-1', ['edge', 'worker']), silent: true };
		if (silent.frame) silent.frame.host.diskUsed = null;
		const volume = (compose: string, gb: number | null) => ({
			name: `production_${compose}`,
			compose,
			bytes: gb === null ? null : gb * GB,
		});
		const agents = [
			seen('web-1', ['storefront', 'admin', 'edge', 'api']),
			// db-1 runs MongoDB and Redis and keeps search's old copy; db-2 has an unmeasured volume.
			seen(
				'db-1',
				['mongo', 'redis'],
				[volume('mongo_data', 5), volume('mongo_configdb', 0.5), volume('meili_data', 2)],
			),
			seen('db-2', [], [volume('meili_data', 3), volume('redis_data', null), volume('mongo_data', 9)]),
			{ ...seen('app-1', []), frame: null },
			silent,
		];
		const { s, plans } = service(w, { agents, quiet: true });
		const a = await s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		expect(a.data.live).toEqual({ release: TAG, at: '2026-12-02T09:12:00Z' });
		expect(a.data.plan.previous?.servers['db-1']).toBeTruthy();
		expect(a.data.servers.map((x) => [x.name, x.privateIp, x.cpu, x.ram])).toEqual([
			['web-1', '10.0.0.11', 22, 41],
			['app-1', null, null, null],
			['db-1', null, 22, 41],
			['db-2', '10.0.0.22', 22, 41],
		]);
		expect(a.data.servers[2]?.running).toEqual([
			{ part: 'mongo', version: 'mongo 1' },
			{ part: 'redis', version: 'redis 8.8.4' },
		]);
		expect(a.data.moves.map((m) => m.id)).toEqual([12, 11, 10, 9, 8]);
		// mongo's copy was removed after its move; search's is kept for 7 days.
		expect(a.data.kept).toEqual([
			{
				part: 'search',
				from: 'db-1',
				to: 'db-2',
				movedAt: '2026-12-02T09:12:00Z',
				removableAt: '2026-12-09T09:12:00.000Z',
				// The old copy's size: its volume on db-1.
				sizeGb: 2,
			},
			// db-1's agent measured no Redis volume.
			expect.objectContaining({ part: 'redis', from: 'db-1', sizeGb: null }),
		]);
		expect(a.data.quiet).toEqual({ label: 'Tue 08:00', at: '2026-12-08T02:30:00.000Z' });
		// Each data part's size where it runs, else its largest copy; the shop answers, the API is unhealthy.
		expect(a.data.dataGb).toEqual({ mongo: 5.5, search: 3 });
		expect(a.data.shop).toEqual({ shop: true, checkout: false });
		expect(plans[0]?.['facts']).toMatchObject({
			servers: { 'web-1': { reachable: true, diskFreeGb: 60 } },
			running: { mongo: 'db-1', redis: 'db-1' },
			peaksMb: { shop: 300, admin: 300, api: 300, mongo: 300, redis: 300 },
			dataSizeGb: { mongo: 5.5, search: 3 },
		});
		// A rearranged layout is planned with the same reading of the servers.
		const draft = a.data.plan.layout as LayoutFile;
		const planned = await s.plan('saha-textile', 'saha-textile', 'production', {
			...draft,
			servers: {
				...draft.servers,
				// Redis on a second server with copies.redis 1: refused (each Redis copy on a server of its own).
				'db-2': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['redis', 'admin'], volume: 20 },
			},
		});
		expect(planned.source).toBe('file');
		expect(planned.plan?.findings.some((f) => f.check === 'redis-copies')).toBe(true);
	});

	it('says what GitHub or the planner refused, and throws what it does not know', async () => {
		const refused = service({ tagsStatus: 401 });
		expect(await refused.s.view('saha-textile', 'saha-textile', 'production')).toEqual({
			state: 'error',
			message: 'GitHub refused the key (401). Check it on the Connections screen.',
		});
		const missing = service({});
		vi.mocked(missing.planner.plan).mockRejectedValueOnce(new HelperError('The layout code is not there.', 503));
		expect(await missing.s.view('saha-textile', 'saha-textile', 'production')).toEqual({
			state: 'error',
			message: 'The layout code is not there.',
		});
		const broken = service({});
		vi.mocked(broken.planner.plan).mockRejectedValueOnce(new TypeError('boom'));
		await expect(broken.s.view('saha-textile', 'saha-textile', 'production')).rejects.toThrow('boom');
		// A droplet list that fails leaves the servers without addresses.
		const noDroplets = service({ file: WITH_DB2 });
		noDroplets.s.droplets = vi.fn(async () => Promise.reject(new Error('DigitalOcean is down')));
		const a = await noDroplets.s.view('saha-textile', 'saha-textile', 'production');
		expect(a.state === 'ok' && a.data.servers.every((x) => x.privateIp === null)).toBe(true);
	});

	it('saves a layout only when its plan goes, writing new servers’ addresses and opening its pull request', async () => {
		const { s, lock, helperCalls, store } = service(LIVE);
		const a = await s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		const layout = a.data.plan.layout as LayoutFile;
		const save = (l: LayoutFile, pin = PIN) =>
			s.save('s1', 'saha-textile', 'saha-textile', 'production', { pin, layout: l });
		await expect(save({ ...layout, environment: 'staging' })).rejects.toThrow(/This is production's layout file/);
		await expect(
			save({
				...layout,
				servers: {
					...layout.servers,
					'app-1': { region: 'blr1', size: 's-2vcpu-4gb', parts: ['api', 'worker', 'redis'] },
				},
			}),
		).rejects.toThrow('The plan stops: redis is placed on app-1 and db-1, but copies.redis is 1');
		const one = { ...layout, copies: { api: 1, shop: 2 } };
		await expect(save(one)).rejects.toThrow(
			'Accept or change the layout first: One copy of the API instead of two.',
		);
		const accepted = {
			...one,
			accepted: [
				{
					check: 'copies-one' as const,
					by: 'someone',
					date: '2026-01-01',
					reason: 'One copy for a test day.',
					warning: 'One copy of the API instead of two.',
				},
			],
		};
		await expect(save(accepted, '000000')).rejects.toThrow(ForbiddenException);
		const calls: [string, string][] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
				calls.push([url, init?.body ?? '']);
				const body = url.includes('/git/ref/heads/')
					? { object: { sha: 'abc123' } }
					: url.endsWith('/graphql')
						? {
								data: {
									createCommitOnBranch: {
										commit: { oid: 'def4567890', url: 'https://github.com/o/r/commit/def4567' },
									},
								},
							}
						: url.endsWith('/pulls')
							? { number: 42, html_url: 'https://github.com/o/r/pull/42' }
							: {};
				return { status: url.endsWith('/git/refs') ? 201 : 200, ok: true, json: async () => body };
			}),
		);
		const done = await save(accepted);
		expect(done).toEqual({
			message:
				'def4567 committed to layout/production-20261207-100000, pull request #42 opened into main; the private address of db-2 saved in Infisical; the firewalls of web-1, app-1, db-1 and db-2 are set once the deploy has finished.',
			url: 'https://github.com/o/r/pull/42',
		});
		expect(lock.confirm).toHaveBeenLastCalledWith('s1', PIN, 'save the production layout');
		expect(helperCalls.find((c) => c.path === '/layout/server-names')?.body).toEqual({
			environment: 'production',
			server: 'db-2',
			names: { PRIVATE_IP: '10.0.0.22' },
		});
		const commit = JSON.parse(calls.find(([u]) => u.endsWith('/graphql'))?.[1] ?? '{}') as {
			variables: { input: { fileChanges: { additions: { path: string; contents: string }[] } } };
		};
		const file = commit.variables.input.fileChanges.additions[0];
		expect(file?.path).toBe('docker/production/layouts/production.yaml');
		const text = Buffer.from(file?.contents ?? '', 'base64').toString('utf8');
		// The acceptance made here is the owner's, today; the file's own stay as written.
		expect(text).toContain('by: owner');
		expect(text).toContain('date: 2026-12-07');
		expect(store.auditEntries('saha-textile')[0]?.action).toBe('layout-saved');
		// The audit line records the acceptance: the check, its exact words, who, when and why (brief A10); a file
		// that accepts nothing adds nothing.
		expect([acceptedWords(undefined), acceptedWords([])]).toEqual(['', '']);
		expect(store.auditEntries('saha-textile')[0]?.detail).toMatch(
			/ · accepted copies-one: “One copy of the API instead of two\.”, accepted by owner on 2026-12-07: One copy for a test day\.$/,
		);
		// Half past one at night in India is already the next day there, though not yet in UTC.
		const night = service(LIVE);
		night.s.now = () => Date.parse('2026-12-07T20:00:00Z');
		await night.s.save('s1', 'saha-textile', 'saha-textile', 'production', { pin: PIN, layout: accepted });
		expect(night.store.auditEntries('saha-textile')[0]?.detail).toContain('accepted by owner on 2026-12-08:');
		// Saving again with that acceptance in the file keeps it as it was.
		const kept = service({
			...LIVE,
			file: `${WITH_DB2.replace('accepted: []', 'accepted:')}  - check: copies-one\n    by: someone\n    date: "2026-01-01"\n    reason: One copy for a test day.\n    warning: One copy of the API instead of two.\n`.replace(
				'api: 2',
				'api: 1',
			),
		});
		const k = await kept.s.view('saha-textile', 'saha-textile', 'production');
		if (k.state !== 'ok') throw new Error(k.message);
		const again = await kept.s.save('s1', 'saha-textile', 'saha-textile', 'production', {
			pin: PIN,
			layout: k.data.plan.layout as LayoutFile,
		});
		expect(again.message).toMatch(/the private address of db-2 saved/);
		const second = JSON.parse(calls.filter(([u]) => u.endsWith('/graphql')).at(-1)?.[1] ?? '{}') as typeof commit;
		expect(
			Buffer.from(second.variables.input.fileChanges.additions[0]?.contents ?? '', 'base64').toString('utf8'),
		).toContain('by: someone');
	});

	it('saves a layout with every part’s copies and a scaling block exactly as it read it', async () => {
		// The deploy's own way of writing a layout file (scripts/deploy/layout/layout.mjs emitLayout).
		const text = [
			"# production's servers and the parts each runs (docker/production/layouts/README.md).",
			'# Names only: addresses, host keys and private IPs live in Infisical under /servers/<name>.',
			'version: 1',
			'environment: production',
			'servers:',
			'  web-1: { region: blr1, size: s-2vcpu-4gb, parts: [shop, admin] }',
			'  app-1: { region: blr1, size: s-2vcpu-4gb, parts: [api, worker] }',
			'  db-1: { region: blr1, size: s-4vcpu-8gb, parts: [mongo, redis, search], volume: 100 }',
			'copies:',
			'  api: 2',
			'  shop: 2',
			'  mongo: 1',
			'  redis: 1',
			'  search: 1',
			'  worker: 2',
			'  admin: 2',
			'scaling:',
			'  parts:',
			'    shop: { mode: on, max: 4, up: { p95Ms: 900 } }',
			'    api: { mode: watch }',
			'  guards: { spareMb: 400 }',
			'  quiet: { from: "01:00", zone: Asia/Kolkata }',
			'accepted: []',
			'',
		].join('\n');
		const { s } = service({ file: text });
		const a = await s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		expect(a.data.plan.problems).toEqual([]);
		const read = a.data.plan.layout as LayoutFile;
		expect(read.copies).toEqual({ api: 2, shop: 2, mongo: 1, redis: 1, search: 1, worker: 2, admin: 2 });
		expect(read.scaling?.parts?.shop).toEqual({ mode: 'on', max: 4, up: { p95Ms: 900 } });
		const calls: [string, string][] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: { body?: string }) => {
				calls.push([url, init?.body ?? '']);
				return {
					status: 200,
					ok: true,
					json: async () =>
						url.endsWith('/graphql')
							? { data: { createCommitOnBranch: { commit: { oid: 'ccc3333', url: 'u' } } } }
							: url.endsWith('/pulls')
								? { number: 3, html_url: 'p3' }
								: { object: { sha: 's' } },
				};
			}),
		);
		await s.save('s1', 'saha-textile', 'saha-textile', 'production', { pin: PIN, layout: read });
		const commit = JSON.parse(calls.find(([u]) => u.endsWith('/graphql'))?.[1] ?? '{}') as {
			variables: { input: { fileChanges: { additions: { contents: string }[] } } };
		};
		expect(
			Buffer.from(commit.variables.input.fileChanges.additions[0]?.contents ?? '', 'base64').toString('utf8'),
		).toBe(text);
	});

	it('shows a broken layout file’s problems, and saves a whole new layout over it', async () => {
		const { s, helperCalls } = service({ file: 'version: 2\n' });
		const a = await s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		expect(a.data.plan.layout).toBeNull();
		expect(a.data.servers).toEqual([]);
		expect(a.data.plan.problems[0]).toBe('version must be 1.');
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => ({
				status: 200,
				ok: true,
				json: async () =>
					url.endsWith('/graphql')
						? { data: { createCommitOnBranch: { commit: { oid: 'bbb2222', url: 'u' } } } }
						: url.endsWith('/pulls')
							? { number: 2, html_url: 'p2' }
							: { object: { sha: 's' } },
			})),
		);
		// No live release: every server is new, so each droplet's address is saved.
		const layout = (await service({ file: WITH_DB2 }).s.view('saha-textile', 'saha-textile', 'production')) as {
			data: { plan: { layout: LayoutFile } };
		};
		const { accepted: _none, ...bare } = layout.data.plan.layout;
		const done = await s.save('s1', 'saha-textile', 'saha-textile', 'production', { pin: PIN, layout: bare });
		expect(done.message).toMatch(/the private address of web-1 and db-2 saved in Infisical; /);
		expect(helperCalls.filter((c) => c.path === '/layout/server-names').map((c) => c.body['server'])).toEqual([
			'web-1',
			'db-2',
		]);
	});

	it('saves today’s arrangement with no live release and no new address to write', async () => {
		const { s, helperCalls } = service({});
		s.droplets = vi.fn(async () => []);
		const a = await s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		const warning = a.data.plan.plan?.findings[0]?.wording ?? '';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => ({
				status: 200,
				ok: true,
				json: async () =>
					url.endsWith('/graphql')
						? { data: { createCommitOnBranch: { commit: { oid: 'aaa1111', url: 'u' } } } }
						: url.endsWith('/pulls')
							? { number: 1, html_url: 'p' }
							: { object: { sha: 's' } },
			})),
		);
		const done = await s.save('s1', 'saha-textile', 'saha-textile', 'production', {
			pin: PIN,
			layout: {
				...(a.data.plan.layout as LayoutFile),
				accepted: [{ check: 'data-volume', by: 'x', date: '2026-12-07', reason: 'Backups for now.', warning }],
			},
		});
		expect(done.url).toBe('p');
		expect(helperCalls.some((c) => c.path === '/layout/server-names')).toBe(false);
	});

	it('starts Plan only, and passes on what GitHub refused', async () => {
		const ok = service({});
		expect(await ok.s.planOnly('saha-textile', 'saha-textile', 'production')).toEqual({
			message: "The Deploy workflow plans main's layout once you approve the production environment in GitHub.",
			url: 'https://github.com/o/r/actions/workflows/deploy.yml',
		});
		expect(ok.gh.sent[0]).toBe('{"ref":"main","inputs":{"environment":"production","plan_only":"true"}}');
		await expect(
			service({ dispatch: 422 }).s.planOnly('saha-textile', 'saha-textile', 'production'),
		).rejects.toMatchObject({
			status: 409,
			message: expect.stringMatching(/does not take plan_only yet/),
		});
		const odd = service({});
		odd.gh.http.send = vi.fn(async () => Promise.reject(new VendorError('GitHub is slow.', 0)));
		await expect(odd.s.planOnly('saha-textile', 'saha-textile', 'production')).rejects.toMatchObject({
			status: 502,
		});
		odd.gh.http.send = vi.fn(async () => Promise.reject(new RangeError('odd')));
		await expect(odd.s.planOnly('saha-textile', 'saha-textile', 'production')).rejects.toThrow(RangeError);
	});

	it('moves a data part only from a live layout of several servers, to where the branch puts it', async () => {
		const move = (
			s: LayoutsService,
			body: { part: 'mongo' | 'redis' | 'search'; to: string; when: 'now' | 'quiet' },
			pin = PIN,
		) => s.move('s1', 'saha-textile', 'saha-textile', 'production', { pin, ...body });
		await expect(move(service({ file: WITH_DB2 }).s, { part: 'search', to: 'db-2', when: 'now' })).rejects.toThrow(
			'No live release records its layout yet: deploy this layout first, then move.',
		);
		await expect(
			move(service({ file: WITH_DB2, tags: [TAG] }).s, { part: 'search', to: 'db-2', when: 'now' }),
		).rejects.toThrow(/Everything still runs on one server/);
		const live = service(LIVE);
		await expect(move(live.s, { part: 'search', to: 'app-1', when: 'now' })).rejects.toThrow(
			"main's layout puts search on db-2: save the layout with search on app-1 and merge it first.",
		);
		await expect(
			move(service({ ...LIVE, file: null }).s, { part: 'search', to: 'db-2', when: 'now' }),
		).rejects.toThrow(/puts search on saha-textile-production/);
		await expect(
			move(service({ ...LIVE, file: 'version: 2\n' }).s, { part: 'search', to: 'db-2', when: 'now' }),
		).rejects.toThrow(/puts search on no server/);
		await expect(
			move(
				service({
					...LIVE,
					runs: [run(5, 'Move production · search · main', { status: 'queued', conclusion: null })],
				}).s,
				{
					part: 'search',
					to: 'db-2',
					when: 'now',
				},
			),
		).rejects.toThrow('A move of search is already running.');
		await expect(move(live.s, { part: 'search', to: 'db-2', when: 'quiet' })).rejects.toThrow(/Only Redis waits/);
		await expect(move(live.s, { part: 'redis', to: 'db-1', when: 'quiet' })).rejects.toThrow(/Only Redis waits/);
		await expect(move(live.s, { part: 'search', to: 'db-2', when: 'now' }, '000000')).rejects.toThrow(
			ForbiddenException,
		);
		expect(await move(live.s, { part: 'search', to: 'db-2', when: 'now' })).toMatchObject({
			message: 'The move of search to db-2 starts once you approve the production environment in GitHub.',
		});
		expect(live.gh.sent.at(-1)).toBe(
			'{"ref":"main","inputs":{"environment":"production","action":"move","part":"search"}}',
		);
	});

	it('waits for Redis’s quietest hour, then starts the move; a missed or failed start is recorded', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const quiet = service(LIVE, { agents: [seen('web-1', ['edge'])], quiet: true });
		const done = await quiet.s.move('s1', 'saha-textile', 'saha-textile', 'production', {
			pin: PIN,
			part: 'redis',
			to: 'db-1',
			when: 'quiet',
		});
		expect(done).toEqual({ message: 'redis moves to db-1 at Tue 08:00 (India time).', url: null });
		const v = await quiet.s.view('saha-textile', 'saha-textile', 'production');
		expect(v.state === 'ok' && v.data.scheduled).toEqual([
			{ part: 'redis', to: 'db-1', at: '2026-12-08T02:30:00.000Z' },
		]);
		await vi.advanceTimersByTimeAsync(17 * 3_600_000 + 1000);
		expect(quiet.gh.sent.at(-1)).toBe(
			'{"ref":"main","inputs":{"environment":"production","action":"move","part":"redis"}}',
		);
		const rows = () => quiet.store.db().prepare('SELECT status FROM runs').all() as { status: string }[];
		expect(rows()).toEqual([{ status: 'started' }]);
		// After a restart: one whose hour passed long ago is let go, one that cannot start says why.
		const db = quiet.store.db();
		const add = (id: string, at: string, env = 'production') =>
			db
				.prepare(
					"INSERT INTO runs (id, kind, started_at, finished_at, status, json) VALUES (?, 'layout-move', ?, NULL, 'scheduled', ?)",
				)
				.run(
					id,
					at,
					JSON.stringify({
						project: 'saha-textile',
						repo: 'saha-textile',
						env,
						part: 'redis',
						to: 'db-1',
						at,
					}),
				);
		add('old', '2026-12-01T03:00:00.000Z');
		add('soon', '2026-12-07T10:30:00.000Z', 'local');
		add('later', '2026-12-09T10:30:00.000Z');
		quiet.s.onModuleInit();
		await vi.advanceTimersByTimeAsync(3_600_000);
		const status = (id: string) =>
			(db.prepare('SELECT status FROM runs WHERE id = ?').get(id) as { status: string }).status;
		expect([status('old'), status('soon'), status('later')]).toEqual(['missed', 'failed', 'scheduled']);
		expect(quiet.store.auditEntries('saha-textile').map((e) => e.action)).toContain('layout-move-failed');
		quiet.s.onModuleDestroy();
		await vi.advanceTimersByTimeAsync(3 * 86_400_000);
		expect(status('later')).toBe('scheduled');
		// A start that throws something other than an Error is recorded too.
		const odd = service(LIVE);
		odd.gh.http.send = vi.fn(async () => Promise.reject('no'));
		odd.store
			.db()
			.prepare(
				"INSERT INTO runs (id, kind, started_at, finished_at, status, json) VALUES ('x', 'layout-move', '', NULL, 'scheduled', ?)",
			)
			.run(
				JSON.stringify({
					project: 'saha-textile',
					repo: 'saha-textile',
					env: 'production',
					part: 'redis',
					to: 'db-1',
					at: '2026-12-07T10:00:00.000Z',
				}),
			);
		odd.s.onModuleInit();
		await vi.advanceTimersByTimeAsync(10);
		expect(odd.store.auditEntries('saha-textile')[0]?.detail).toMatch(/it could not start$/);
	});

	it('stops a move before its switch, and refuses once it has switched', async () => {
		const running = (log: string) =>
			service({
				...LIVE,
				runs: [run(7, 'Move production · redis · main', { status: 'in_progress', conclusion: null })],
				jobs: { 7: [{ id: 71, status: 'completed' }] },
				logs: { 71: log },
			});
		const stop = (s: LayoutsService, runId: number, pin = PIN) =>
			s.stop('s1', 'saha-textile', 'saha-textile', 'production', { pin, runId });
		const early = running(
			'Check: db-2 answers. redis moves db-1 → db-2.\nCopy: the new server follows the old one',
		);
		await expect(stop(early.s, 8)).rejects.toThrow('That move is not running.');
		await expect(stop(early.s, 7, '000000')).rejects.toThrow(ForbiddenException);
		expect(await stop(early.s, 7)).toEqual({
			message: 'Stopped before the switch: redis serves from its old server as before.',
			url: 'https://github.com/o/r/actions/runs/7',
		});
		await expect(stop(running('Check: x\nswitch: db-2').s, 7)).rejects.toThrow(/The switch has begun/);
		await expect(
			stop(
				service({
					...LIVE,
					cancel: 409,
					runs: [run(7, 'Move production · redis · main', { status: 'queued', conclusion: null })],
				}).s,
				7,
			),
		).rejects.toMatchObject({
			status: 409,
		});
	});

	it('follows a move stage by stage from its job, with its watch and the file’s saved date (round-7 C)', async () => {
		const step = (name: string, status: string, conclusion: string | null, started_at: string | null) => ({
			name: `Move · ${name}`,
			status,
			conclusion,
			started_at,
		});
		const STAGES = [
			step('Check', 'completed', 'success', '2026-12-07T05:02:00Z'),
			step('Back up', 'completed', 'success', '2026-12-07T05:03:00Z'),
			step('Copy', 'completed', 'success', '2026-12-07T05:04:00Z'),
			step('Verify', 'completed', 'success', '2026-12-07T05:05:00Z'),
			step('Switch', 'completed', 'success', '2026-12-07T05:06:00Z'),
			step('Watch', 'in_progress', null, '2026-12-07T09:50:00Z'),
			step('Keep', 'queued', null, null),
		];
		const w: World = {
			...LIVE,
			saved: '2026-12-07T04:00:00Z',
			runs: [run(7, 'Move production · redis · main', { status: 'in_progress', conclusion: null })],
			jobs: { 7: [{ id: 71, status: 'in_progress', steps: STAGES }] },
		};
		const { s, store, gh } = service(w);
		const read = async () => {
			const a = await s.view('saha-textile', 'saha-textile', 'production');
			if (a.state !== 'ok') throw new Error(a.message);
			return a.data;
		};
		const v = await read();
		expect(v.saved).toBe('2026-12-07T04:00:00Z');
		expect(v.moves[0]?.steps.map((x) => [x.key, x.state, x.at])).toEqual([
			['check', 'done', '2026-12-07T05:02:00Z'],
			['backup', 'done', '2026-12-07T05:03:00Z'],
			['copy', 'done', '2026-12-07T05:04:00Z'],
			['verify', 'done', '2026-12-07T05:05:00Z'],
			['switch', 'done', '2026-12-07T05:06:00Z'],
			['watch', 'now', '2026-12-07T09:50:00Z'],
			['keep', 'todo', null],
		]);
		expect(v.moves[0]?.putBack).toBeNull();
		// The watch is followed closely from now on; before its first minute it has no lines.
		expect(movesNow.has('saha-textile/saha-textile/production')).toBe(true);
		expect(v.watch).toBeNull();
		const watch = {
			runId: 7,
			since: '2026-12-07T09:50:00Z',
			done: 12,
			left: 18,
			lines: [],
			readAt: '2026-12-07T09:59:30Z',
			worse: null,
			putBackAt: null,
		};
		saveWatch(store.db(), watch, NOW);
		expect((await read()).watch).toEqual(watch);

		// Undo move during the watch: the run stops, and its Put back step puts redis back.
		await expect(
			s.undo('s1', 'saha-textile', 'saha-textile', 'production', { pin: '000000', part: 'redis' }),
		).rejects.toThrow(ForbiddenException);
		expect(await s.undo('s1', 'saha-textile', 'saha-textile', 'production', { pin: PIN, part: 'redis' })).toEqual({
			message:
				'Putting redis back on its old server: the move stops and its Put back step puts it back, losing nothing.',
			url: 'https://github.com/o/r/actions/runs/7',
		});
		expect(vi.mocked(gh.http.post).mock.calls.at(-1)?.[0]).toBe(
			'https://api.github.com/repos/o/r/actions/runs/7/cancel',
		);
		expect(store.auditEntries(null, 1)[0]).toMatchObject({
			action: 'layout-undo-move',
			detail: 'Production · redis back on its old server during the watch · run 7',
		});

		// Put back under way, then a run whose stages and put back ended, read once.
		const backing = service({
			...w,
			runs: [run(8, 'Move production · redis · main', { status: 'in_progress', conclusion: null })],
			jobs: {
				8: [
					{
						id: 81,
						status: 'in_progress',
						steps: [
							...STAGES.slice(0, 5),
							step('Watch', 'completed', 'cancelled', '2026-12-07T05:07:00Z'),
							step('Keep', 'completed', 'skipped', null),
							step('Put back', 'in_progress', null, '2026-12-07T05:19:30Z'),
						],
					},
				],
			},
		});
		const b = await backing.s.view('saha-textile', 'saha-textile', 'production');
		if (b.state !== 'ok') throw new Error(b.message);
		expect(b.data.moves[0]?.steps.map((x) => x.state)).toEqual([
			'done',
			'done',
			'done',
			'done',
			'done',
			'failed',
			'todo',
		]);
		expect(b.data.moves[0]?.putBack).toEqual({ state: 'now', at: '2026-12-07T05:19:30Z' });
		// No file on the branch: no saved date.
		const none = await service({}).s.view('saha-textile', 'saha-textile', 'production');
		expect(none.state === 'ok' && none.data.saved).toBeNull();
	});

	it('runs one move at a time, and Undo never stops a move once Keep or Put back has begun (review R6 A6, A7)', async () => {
		const step = (name: string, status: string, conclusion: string | null, started_at: string | null = null) => ({
			name: `Move · ${name}`,
			status,
			conclusion,
			started_at,
		});
		const ok = (name: string) => step(name, 'completed', 'success', '2026-12-07T09:30:00Z');
		const SWITCHED = ['Check', 'Back up', 'Copy', 'Verify', 'Switch'].map(ok);
		const moving = (steps: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
			service({
				...LIVE,
				runs: [
					// A newer move run waiting behind the one whose job runs (A6).
					run(9, 'Move production · search · main', { status: 'queued', conclusion: null }),
					run(7, 'Move production · redis · main', { status: 'in_progress', conclusion: null, ...extra }),
				],
				jobs: { 7: [{ id: 71, status: 'in_progress', steps }] },
			});
		const undo = (s: LayoutsService, part: 'redis' | 'search' = 'redis') =>
			s.undo('s1', 'saha-textile', 'saha-textile', 'production', { pin: PIN, part });

		// A6: the screen's watch is the running move's, not the newer run's waiting behind it.
		const watching = moving([...SWITCHED, step('Watch', 'in_progress', null, '2026-12-07T09:50:00Z')]);
		const watch = {
			runId: 7,
			since: '2026-12-07T09:50:00Z',
			done: 10,
			left: 20,
			lines: [],
			readAt: '2026-12-07T10:00:00Z',
			worse: null,
			putBackAt: null,
		};
		saveWatch(watching.store.db(), watch, NOW);
		const v = await watching.s.view('saha-textile', 'saha-textile', 'production');
		expect(v.state === 'ok' && v.data.watch).toEqual(watch);
		// A6: a second move of any part is refused while one runs, and a move waiting for its quiet hour does not start.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const one = service({
			...LIVE,
			runs: [run(7, 'Move production · redis · main', { status: 'in_progress', conclusion: null })],
		});
		await expect(
			one.s.move('s1', 'saha-textile', 'saha-textile', 'production', {
				pin: PIN,
				part: 'search',
				to: 'db-2',
				when: 'now',
			}),
		).rejects.toThrow('A move of redis is running: move search once it has finished.');
		one.store
			.db()
			.prepare(
				"INSERT INTO runs (id, kind, started_at, finished_at, status, json) VALUES ('q', 'layout-move', '', NULL, 'scheduled', ?)",
			)
			.run(
				JSON.stringify({
					project: 'saha-textile',
					repo: 'saha-textile',
					env: 'production',
					part: 'search',
					to: 'db-2',
					at: '2026-12-07T10:00:00.000Z',
				}),
			);
		one.s.onModuleInit();
		await vi.advanceTimersByTimeAsync(10);
		one.s.onModuleDestroy();
		vi.useRealTimers();
		expect(one.store.auditEntries('saha-textile')[0]).toMatchObject({
			action: 'layout-move-failed',
			detail: 'production · search → db-2 · a move of redis was still running',
		});
		expect(one.gh.sent).toEqual([]);

		// A7: once Keep has begun the move is never stopped, and no put back is claimed.
		const keeping = moving([...SWITCHED, ok('Watch'), step('Keep', 'in_progress', null, '2026-12-07T10:20:00Z')]);
		await expect(undo(keeping.s)).rejects.toMatchObject({
			status: 409,
			message: 'The move of redis is being kept: Undo move starts its old copy once the run has finished.',
		});
		// A1: nor in the watch's last minute, when a stop could land in Keep.
		const late = moving([...SWITCHED, step('Watch', 'in_progress', null, '2026-12-07T09:30:30Z')]);
		await expect(undo(late.s)).rejects.toMatchObject({ status: 409, message: /is being kept/ });
		// A7: a put back under way is not started again.
		const backing = moving([
			...SWITCHED,
			step('Watch', 'completed', 'failure', '2026-12-07T09:50:00Z'),
			step('Keep', 'completed', 'skipped'),
			step('Put back', 'in_progress', null, '2026-12-07T09:58:00Z'),
		]);
		await expect(undo(backing.s)).rejects.toMatchObject({
			status: 409,
			message: 'redis is being put back already: its run says how far it has come.',
		});
		for (const x of [keeping, late, backing])
			expect(vi.mocked(x.gh.http.post).mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false);
		// Before its switch, the move is no Undo's business: only a kept old copy is.
		const early = moving([ok('Check'), step('Back up', 'in_progress', null, '2026-12-07T09:58:00Z')]);
		await expect(undo(early.s)).rejects.toThrow('No old redis copy is kept.');
		// A7: a run cancelled after its Keep finished is kept, so Undo starts its old copy.
		const keptThenCancelled = service({
			...LIVE,
			runs: [run(7, 'Move production · redis · main', { conclusion: 'cancelled' })],
			jobs: {
				7: [
					{
						id: 71,
						status: 'completed',
						steps: [...SWITCHED, ok('Watch'), ok('Keep'), step('Push', 'completed', 'cancelled')],
					},
				],
			},
			logs: { 71: 'Check: db-2 answers. redis moves db-1 → db-2.' },
		});
		expect((await undo(keptThenCancelled.s)).message).toBe(
			'Undoing the move of redis once you approve the production environment in GitHub.',
		);
	});

	it('picks the move under way and the move Undo may stop (review R6 A1, A6, A7)', () => {
		const m = (id: number, part: string, status: string, steps: [string, string, string | null][] = []) => ({
			id,
			url: '',
			action: 'move' as const,
			part: part as 'redis',
			status,
			conclusion: null,
			createdAt: '2026-12-07T09:00:00Z',
			waiting: false,
			from: 'db-1',
			to: 'db-2',
			steps: steps.map(([key, state, at]) => ({ key: key as 'watch', state: state as 'now', words: key, at })),
			failure: null,
			putBack: null,
		});
		expect(moveUnderWay([])).toBeNull();
		expect(moveUnderWay([m(3, 'redis', 'completed')])).toBeNull();
		expect(moveUnderWay([m(9, 'search', 'queued'), m(7, 'redis', 'in_progress')])?.id).toBe(7);
		expect(moveUnderWay([m(9, 'search', 'queued'), m(8, 'redis', 'waiting')])?.id).toBe(9);
		const watching = (at: string) =>
			m(7, 'redis', 'in_progress', [
				['switch', 'done', null],
				['watch', 'now', at],
				['keep', 'todo', null],
			]);
		const now = Date.parse('2026-12-07T10:00:00Z');
		expect(switchedMove([watching('2026-12-07T09:40:00Z')], 'redis', now)?.id).toBe(7);
		expect(switchedMove([watching('2026-12-07T09:31:00Z')], 'redis', now)).toBeNull();
		expect(switchedMove([watching('2026-12-07T09:40:00Z')], 'search', now)).toBeNull();
		expect(
			switchedMove(
				[
					m(7, 'redis', 'in_progress', [
						['switch', 'now', null],
						['watch', 'todo', null],
						['keep', 'todo', null],
					]),
				],
				'redis',
				now,
			)?.id,
		).toBe(7);
		expect(
			switchedMove([{ ...watching('2026-12-07T09:40:00Z'), putBack: { state: 'now', at: null } }], 'redis', now),
		).toBeNull();
	});

	it('undoes a kept move, and removes its old copy only from day 7', async () => {
		const w: World = {
			...LIVE,
			runs: [run(11, 'Move production · search · main', { created_at: '2026-11-24T03:00:00Z' })],
			jobs: { 11: [{ id: 111, status: 'completed' }] },
			logs: { 111: MOVED },
		};
		const copy = (s: LayoutsService, part: 'search' | 'redis', remove: boolean, pin = PIN) =>
			(remove ? s.removeOld : s.undo).call(s, 's1', 'saha-textile', 'saha-textile', 'production', { pin, part });
		const kept = service(w);
		await expect(copy(kept.s, 'redis', false)).rejects.toThrow('No old redis copy is kept.');
		await expect(copy(kept.s, 'search', false, '000000')).rejects.toThrow(ForbiddenException);
		expect((await copy(kept.s, 'search', false)).message).toBe(
			'Undoing the move of search once you approve the production environment in GitHub.',
		);
		expect((await copy(kept.s, 'search', true)).message).toBe(
			'Removing the old search copy on db-1 once you approve the production environment in GitHub.',
		);
		expect(kept.gh.sent.map((x) => (JSON.parse(x) as { inputs: { action: string } }).inputs.action)).toEqual([
			'undo-move',
			'remove-old-copy',
		]);
		const recent = service({
			...w,
			runs: [run(11, 'Move production · search · main', { created_at: '2026-12-05T03:00:00Z' })],
		});
		await expect(copy(recent.s, 'search', true)).rejects.toThrow(
			'The old search copy can be removed from 2026-12-12.',
		);
		const night = service({
			...w,
			runs: [run(11, 'Move production · search · main', { created_at: '2026-12-05T20:00:00Z' })],
		});
		await expect(copy(night.s, 'search', true)).rejects.toThrow(
			'The old search copy can be removed from 2026-12-13.',
		);
	});

	it('keeps an old copy per part until it is undone or removed', () => {
		const m = (
			part: 'mongo' | 'redis' | 'search',
			action: 'move' | 'undo-move' | 'remove-old-copy',
			conclusion: string | null,
			from: string | null = 'a',
			keep: 'done' | 'failed' | 'todo' = 'todo',
		) => ({
			id: 1,
			url: '',
			action,
			part,
			status: 'completed',
			conclusion,
			createdAt: '2026-12-01T00:00:00Z',
			waiting: false,
			from,
			to: 'b',
			steps: [{ key: 'keep' as const, state: keep, words: 'Keep', at: null }],
			failure: null,
			putBack: null,
		});
		expect(
			keptOf(
				[
					m('redis', 'undo-move', 'success'),
					m('redis', 'move', 'success'),
					m('mongo', 'move', 'failure'),
					m('mongo', 'move', 'success', null),
					m('search', 'move', 'success'),
				],
				(k) => (k.from === 'a' ? 1.5 : null),
			).map((k) => [k.part, k.sizeGb]),
		).toEqual([['search', 1.5]]);
		// A run cancelled or failed after its Keep step finished is kept all the same (review R6 A7); one stopped
		// before Keep finished is not, and an undo run's own Keep-named step never counts.
		expect(
			keptOf(
				[
					m('search', 'move', 'cancelled', 'a', 'done'),
					m('redis', 'move', 'cancelled', 'a', 'failed'),
					m('redis', 'move', 'success'),
					m('mongo', 'undo-move', 'failure', 'a', 'done'),
					m('mongo', 'move', 'failure', 'a', 'done'),
				],
				() => 2,
			).map((k) => [k.part, k.sizeGb]),
		).toEqual([
			['search', 2],
			['redis', 2],
			['mongo', 2],
		]);
	});

	it('adds Cloud Firewall allowances at Save only where a firewall already guards the droplet', async () => {
		stubCommit();
		const save = async (x: ReturnType<typeof service>, accept = true) => {
			const a = await x.s.view('saha-textile', 'saha-textile', 'production');
			if (a.state !== 'ok') throw new Error(a.message);
			const layout = a.data.plan.layout as LayoutFile;
			const warning = a.data.plan.plan?.findings.find((f) => f.level === 'warn')?.wording ?? '';
			return x.s.save('s1', 'saha-textile', 'saha-textile', 'production', {
				pin: PIN,
				layout: accept
					? {
							...layout,
							accepted: [
								{ check: 'data-volume', by: 'x', date: '2026-12-07', reason: 'For now.', warning },
							],
						}
					: layout,
			});
		};
		// web-1 has the create job's firewall: its layout firewall is made now; the others follow the deploy.
		const guarded = service(LIVE);
		const guardedEdges = edgesFor([
			{ id: 'job', name: 'web-1', inbound_rules: [], outbound_rules: [], droplet_ids: [1], tags: [] },
		]);
		guarded.s.edges = guardedEdges;
		expect((await save(guarded, false)).message).toMatch(
			/; Cloud Firewall allowances added for web-1; the firewalls of app-1, db-1 and db-2 are set once the deploy has finished\.$/,
		);
		expect(guardedEdges.writes).toEqual([
			'tag 1 saha-textile-production-web-1',
			'create saha-textile-production-web-1',
			'tag 4 saha-textile-production-app-1',
		]);
		// Today's one server: held alone, or added alone when its droplet is guarded.
		const one = service({});
		one.s.droplets = vi.fn(async () => []);
		expect((await save(one)).message).toMatch(
			/; the firewall of saha-textile-production is set once the deploy has finished\.$/,
		);
		const oneGuarded = service({});
		oneGuarded.s.droplets = vi.fn(async () => [{ id: 9, name: 'saha-textile-production', tags: [] }]);
		oneGuarded.s.edges = edgesFor([
			{ id: 'job', name: 'old', inbound_rules: [], outbound_rules: [], droplet_ids: [9], tags: [] },
		]);
		expect((await save(oneGuarded)).message).toMatch(
			/; Cloud Firewall allowances added for saha-textile-production\.$/,
		);
		// Without the full-access key nothing is changed; a refusal is said; anything else is thrown.
		expect((await save(service({}, { doRead: true }))).message).toMatch(
			/; the Cloud Firewall waits for the DigitalOcean full-access key \(Connections\)\.$/,
		);
		const refused = service({});
		refused.s.edges.do.firewalls = vi.fn(async () =>
			Promise.reject(new VendorError('DigitalOcean answered 500.', 500)),
		);
		expect((await save(refused)).message).toMatch(
			/; the Cloud Firewall could not be changed \(DigitalOcean answered 500\.\); it is set when the deploy has finished\.$/,
		);
		const short = service({});
		short.s.edges.ranges = vi.fn(async () => []);
		expect((await save(short)).message).toMatch(/could not be changed \(Cloudflare's address ranges/);
		const broken = service({});
		broken.s.edges.do.firewalls = vi.fn(async () => Promise.reject(new TypeError('boom')));
		await expect(save(broken)).rejects.toThrow('boom');
		// Each save waits for its deploy; a newer save of the same environment replaces the older one.
		expect(broken.s.waitingFollowUps()).toHaveLength(1);
		const row = JSON.parse(broken.s.waitingFollowUps()[0]?.json ?? '{}') as { env: string; firewall: unknown[] };
		expect(row.env).toBe('production');
		expect(row.firewall).toHaveLength(1);
	});

	it('says what Save would change at the edges, read only, with the steps Save runs (review R5 F2)', async () => {
		const guarded = service(LIVE);
		const edges = edgesFor([
			{ id: 'job', name: 'web-1', inbound_rules: [], outbound_rules: [], droplet_ids: [1], tags: [] },
		]);
		guarded.s.edges = edges;
		const a = await guarded.s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		const layout = a.data.plan.layout as LayoutFile;
		const seen = await guarded.s.saveEffects('saha-textile', 'saha-textile', 'production', layout);
		expect(seen.answer.plan).not.toBeNull();
		expect(
			Object.fromEntries(
				(seen.steps ?? []).map((x) => [x.server, [x.droplet?.id ?? null, x.tagNow, x.body !== null]]),
			),
		).toEqual({
			'web-1': [1, true, true],
			'app-1': [4, true, false],
			'db-1': [null, false, false],
			'db-2': [2, false, false],
		});
		// Nothing was written: the same steps run only at Save.
		expect(edges.writes).toEqual([]);
		// Without the full-access key, or without a plan, Save changes no firewall.
		const read = service(LIVE, { doRead: true });
		expect((await read.s.saveEffects('saha-textile', 'saha-textile', 'production', layout)).steps).toBeNull();
		read.planner.plan = vi.fn(async () => ({
			environment: 'production',
			source: 'file',
			committed: null,
			layout: null,
			problems: ['servers: missing.'],
			previous: null,
			plan: null,
			firewall: [],
			text: '',
		}));
		const broken = await read.s.saveEffects('saha-textile', 'saha-textile', 'production', layout);
		expect(broken).toMatchObject({ steps: null, answer: { problems: ['servers: missing.'] } });
	});

	it('settles a saved layout once its deploy has finished on every server', async () => {
		const SAVED_AT = '2026-12-07T09:00:00.000Z';
		const deploy = (id: number, sha: string, extra: Record<string, unknown> = {}) =>
			run(id, 'Deploy production · main', { head_sha: sha, created_at: '2026-12-07T09:30:00Z', ...extra });
		const firewallPlan = {
			server: 'web-1',
			name: 'saha-textile-production-web-1',
			tag: 'saha-textile-production-web-1',
			inbound: [],
		};
		const row = (over: Record<string, unknown> = {}, id = 'r1') => ({
			id,
			json: JSON.stringify({
				project: 'saha-textile',
				repo: 'saha-textile',
				env: 'production',
				savedAt: SAVED_AT,
				text: 'SAVED',
				firewall: [firewallPlan],
				dns: [],
				...over,
			}),
		});
		const w: World = {
			runs: [
				deploy(24, 'sha24'),
				run(23, 'Plan production · main', { head_sha: 'sha24' }),
				deploy(22, 'sha22', { conclusion: 'failure' }),
				deploy(21, 'sha21'),
				deploy(19, 'sha19', { created_at: '2026-12-06T00:00:00Z' }),
			],
			atSha: { sha21: 'OLDER', sha24: 'SAVED', sha19: 'SAVED' },
		};
		const x = service(w);
		const add = (r: { id: string; json: string }) =>
			x.store
				.db()
				.prepare(
					"INSERT INTO runs (id, kind, started_at, finished_at, status, json) VALUES (?, 'layout-follow-up', ?, NULL, 'waiting', ?)",
				)
				.run(r.id, SAVED_AT, r.json);
		add(row());
		expect(x.s.waitingFollowUps().map((r) => r.id)).toEqual(['r1']);
		const out = await x.s.followUp(row());
		expect(out).toEqual({
			id: 'r1',
			state: 'settled',
			project: 'saha-textile',
			label: 'Production',
			words: "web-1's firewall made",
			url: '/p/saha-textile/r/saha-textile/layout',
		});
		expect(x.edges.writes).toEqual(['tag 1 saha-textile-production-web-1', 'create saha-textile-production-web-1']);
		expect(x.s.waitingFollowUps()).toEqual([]);
		expect(x.store.auditEntries('saha-textile')[0]).toMatchObject({
			action: 'layout-settled',
			detail: "production · web-1's firewall made · run 24",
		});
		// The runs already read are not read again.
		const reads = vi.mocked(x.gh.http.get).mock.calls.length;
		expect(await x.s.followUp(row({ text: 'NEWER' }, 'r2'))).toBeNull();
		expect(vi.mocked(x.gh.http.get).mock.calls.length).toBe(reads + 1);
		// Not deployed yet, GitHub down, or the environment gone: looked at again later.
		expect(await service({}).s.followUp(row())).toBeNull();
		expect(await service({ runsStatus: 500 }).s.followUp(row())).toBeNull();
		expect(await x.s.followUp(row({ env: 'local' }))).toBeNull();
		// Thirty days without its deploy: let go, Save's allowances stay.
		const late = service(w);
		late.s.now = () => Date.parse(SAVED_AT) + 31 * 86_400_000;
		add(row({}, 'late'));
		expect(await late.s.followUp(row({}, 'late'))).toBeNull();
		expect(
			(late.store.db().prepare("SELECT status FROM runs WHERE id = 'late'").get() as { status: string }).status,
		).toBe('lapsed');
		// Without the full-access key it cannot settle, and says so.
		forgetDeployed();
		expect(await service(w, { doRead: true }).s.followUp(row())).toMatchObject({
			state: 'failed',
			words: 'Not settled: the firewall needs the DigitalOcean full-access key (Connections)',
		});
		forgetDeployed();
		const odd = service(w);
		odd.s.edges.do.firewalls = vi.fn(async () => Promise.reject(new TypeError('boom')));
		await expect(odd.s.followUp(row())).rejects.toThrow('boom');
	});

	it('points a moved public part’s names at its new server once the deploy has finished', async () => {
		const w: World = {
			runs: [run(30, 'Deploy production · main', { head_sha: 'sha30', created_at: '2026-12-07T09:30:00Z' })],
			atSha: { sha30: 'SAVED' },
		};
		const row = {
			id: 'dns',
			json: JSON.stringify({
				project: 'saha-textile',
				repo: 'saha-textile',
				env: 'production',
				savedAt: '2026-12-07T09:00:00.000Z',
				text: 'SAVED',
				firewall: [],
				dns: [
					{ part: 'shop', host: 'STOREFRONT_HOST', from: 'web-1', to: 'app-1' },
					// The API's old server is gone; production names no API host here.
					{ part: 'api', host: 'API_HOST', from: 'gone', to: 'app-1' },
				],
			}),
		};
		const x = service(w, { repo: edged, cfKey: true });
		expect(await x.s.followUp(row)).toMatchObject({
			state: 'settled',
			words: 'sahatextile.com → app-1 (203.0.113.4)',
		});
		expect(x.edges.writes).toEqual(['dns sahatextile.com 203.0.113.1 → 203.0.113.4']);
		forgetDeployed();
		expect(await service(w, { repo: edged }).s.followUp(row)).toMatchObject({
			state: 'failed',
			words: 'Not settled: the names need the Cloudflare full-access key (Connections)',
		});
	});

	it('makes a new layout server’s keys on the Mac, after the device check', async () => {
		const keys = (x: ReturnType<typeof service>, pin = PIN) =>
			x.s.serverKeys('s1', 'saha-textile', 'saha-textile', 'production', 'db-3', { pin });
		await expect(keys(service({}))).rejects.toMatchObject({
			status: 409,
			message: "The repository names no Cloudflare zone for the server's SSH name.",
		});
		const x = service({}, { repo: edged });
		await expect(keys(x, '000000')).rejects.toThrow(ForbiddenException);
		expect(await keys(x)).toMatchObject({
			sshHost: 'ssh-production-db-3.example.test',
			deployPublicKey: 'ssh-ed25519 BBBB',
		});
		expect(x.helperCalls.at(-1)).toEqual({
			path: '/layout/server-keys',
			body: { project: 'saha-textile', environment: 'production', server: 'db-3', zone: 'sahatextile.com' },
		});
		expect(x.store.auditEntries('saha-textile')[0]).toMatchObject({ action: 'layout-server-keys' });
		// The zone is the one the environment's names are in, else the first.
		const sub = service({}, { repo: edgedWith(['api.sahatextile.com']) });
		await keys(sub);
		expect(sub.helperCalls.at(-1)?.body['zone']).toBe('sahatextile.com');
		const none = service({}, { repo: edgedWith([]) });
		await keys(none);
		expect(none.helperCalls.at(-1)?.body['zone']).toBe('elsewhere.example');
	});

	it('reads DigitalOcean’s droplets with the key', async () => {
		const { s } = service({});
		const fresh = new LayoutsService({} as never, {} as never, {} as never, {} as never, {} as never);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ status: 200, ok: true, json: async () => ({ droplets: [{ name: 'web-1' }] }) })),
		);
		expect(await fresh.droplets('k')).toEqual([{ name: 'web-1' }]);
		expect(typeof s.now()).toBe('number');
		expect(typeof fresh.now()).toBe('number');
	});
});

describe('Run › Layout, a console that stops in the middle', () => {
	beforeEach(() => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-layouts-whole-'));
		forgetDeployed();
		forgetLogs();
	});
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	type Layouts = ReturnType<typeof service>;
	/** What waits or has ended, oldest first. */
	const runsOf = (x: Layouts) =>
		x.store
			.db()
			.prepare('SELECT status FROM runs ORDER BY rowid')
			.all()
			.map((r) => r['status']);
	const actions = (x: Layouts) => x.store.auditEntries('saha-textile', 20).map((e) => e.action);
	const save = async (x: Layouts) => {
		const a = await x.s.view('saha-textile', 'saha-textile', 'production');
		if (a.state !== 'ok') throw new Error(a.message);
		return x.s.save('s1', 'saha-textile', 'saha-textile', 'production', {
			pin: PIN,
			layout: a.data.plan.layout as LayoutFile,
		});
	};

	it('has a layout’s follow-up written down before GitHub is asked, and takes it back when GitHub refuses', async () => {
		const x = service(LIVE);
		let waiting = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				waiting = x.s.waitingFollowUps().length;
				return { status: 500, ok: false, json: async () => ({}) };
			}),
		);
		await expect(save(x)).rejects.toThrow();
		expect(waiting).toBe(1);
		expect(x.s.waitingFollowUps()).toEqual([]);
		// One saved earlier still waits for its deploy when a newer save is refused, and ends when one goes through.
		stubCommit();
		await save(x);
		const [first] = x.s.waitingFollowUps();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ status: 500, ok: false, json: async () => ({}) })),
		);
		await expect(save(x)).rejects.toThrow();
		expect(x.s.waitingFollowUps()).toEqual([first]);
		stubCommit();
		await save(x);
		expect(x.s.waitingFollowUps()).toHaveLength(1);
		expect(x.s.waitingFollowUps()).not.toEqual([first]);
		expect(runsOf(x)).toEqual(['superseded', 'waiting']);
	});

	it('ends a follow-up, records it and tells the devices, or does nothing of it', async () => {
		const SAVED_AT = '2026-12-07T09:00:00.000Z';
		const follow = { project: 'saha-textile', repo: 'saha-textile', env: 'production', savedAt: SAVED_AT };
		const w: World = {
			runs: [run(24, 'Deploy production · main', { head_sha: 'sha24', created_at: '2026-12-07T09:30:00Z' })],
			atSha: { sha24: 'SAVED' },
		};
		const rows = await rowsOf(() => {
			forgetDeployed();
			process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-layouts-whole-'));
			const x = service(w);
			const json = JSON.stringify({ ...follow, text: 'SAVED', firewall: [], dns: [] });
			x.store
				.db()
				.prepare("INSERT INTO runs VALUES ('r1', 'layout-follow-up', ?, NULL, 'waiting', ?)")
				.run(SAVED_AT, json);
			// The push is written in the same step (PushEvents.note); here it is one more row.
			const tell = () => x.store.audit(null, 'told', '');
			return { store: x.store, run: () => x.s.followUp({ id: 'r1', json }, tell) };
		});
		expect(rows).toBe(3);
	});

	it('keeps one move for the quiet hour, however often it is asked for, and the newest wish when it differs', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const quiet = service(LIVE, { agents: [seen('web-1', ['edge'])], quiet: true });
		const ask = () =>
			quiet.s.move('s1', 'saha-textile', 'saha-textile', 'production', {
				pin: PIN,
				part: 'redis',
				to: 'db-1',
				when: 'quiet',
			});
		const first = await ask();
		expect(await ask()).toEqual(first);
		expect(runsOf(quiet)).toEqual(['scheduled']);
		expect(actions(quiet)).toEqual(['layout-move-scheduled']);
		// The same move for another hour: a wish of another day, which this one takes the place of.
		const db = quiet.store.db();
		const { json } = db.prepare('SELECT json FROM runs').get() as { json: string };
		db.prepare('UPDATE runs SET json = ?').run(json.replace('2026-12-08', '2026-12-09'));
		await ask();
		expect(runsOf(quiet)).toEqual(['superseded', 'scheduled']);
		await vi.advanceTimersByTimeAsync(17 * 3_600_000 + 1000);
		expect(quiet.gh.sent).toHaveLength(1);
		expect(runsOf(quiet)).toEqual(['superseded', 'started']);
		quiet.s.onModuleDestroy();
	});

	it('does not start a move a second time when it stopped between GitHub and its own note', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const AT = '2026-12-07T10:00:00.000Z';
		const started = (at: string) =>
			service({ ...LIVE, runs: [run(7, 'Move production · redis · main', { created_at: at })] });
		const move = { project: 'saha-textile', repo: 'saha-textile', env: 'production', part: 'redis', to: 'db-1' };
		for (const [at, sent] of [
			['2026-12-07T10:00:03Z', 0],
			// A move of the same part before this hour is another one.
			['2026-12-07T08:00:00Z', 1],
		] as const) {
			const x = started(at);
			x.store.db().exec('DELETE FROM runs');
			x.store
				.db()
				.prepare("INSERT INTO runs VALUES ('m1', 'layout-move', ?, NULL, 'scheduled', ?)")
				.run(AT, JSON.stringify({ ...move, at: AT }));
			x.s.onModuleInit();
			await vi.advanceTimersByTimeAsync(10);
			x.s.onModuleDestroy();
			expect(x.gh.sent).toHaveLength(sent);
			expect(runsOf(x)).toEqual(['started']);
		}
	});
});

describe('Run › Layout’s routes', () => {
	const layouts = {
		view: vi.fn(async () => ({ state: 'not-connected', message: 'x' })),
		plan: vi.fn(async () => ({})),
		save: vi.fn(async () => ({ message: 'saved', url: null })),
		planOnly: vi.fn(async () => ({ message: 'planned', url: null })),
		move: vi.fn(async () => ({ message: 'moving', url: null })),
		stop: vi.fn(async () => ({ message: 'stopped', url: null })),
		undo: vi.fn(async () => ({ message: 'undone', url: null })),
		removeOld: vi.fn(async () => ({ message: 'removed', url: null })),
		serverKeys: vi.fn(async () => ({})),
	};
	const c = new LayoutsController(layouts as never);
	const req = { headers: { 'x-console-session': 's1' } } as never;
	const layout = {
		version: 1,
		environment: 'production',
		servers: { 'web-1': { region: 'blr1', size: 's-1vcpu-1gb', parts: ['shop'] } },
	};

	it('reads its body with the contracts and hands the session on', async () => {
		await c.view('p', 'r', 'production');
		expect(layouts.view).toHaveBeenCalledWith('p', 'r', 'production');
		await c.plan('p', 'r', 'production', { layout });
		expect(layouts.plan).toHaveBeenCalledWith('p', 'r', 'production', layout);
		await c.save(req, 'p', 'r', 'production', { pin: PIN, layout });
		expect(layouts.save).toHaveBeenCalledWith('s1', 'p', 'r', 'production', { pin: PIN, layout });
		await c.planOnly('p', 'r', 'production');
		await c.move(req, 'p', 'r', 'production', { pin: PIN, part: 'redis', to: 'db-2', when: 'now' });
		await c.stop(req, 'p', 'r', 'production', { pin: PIN, runId: 3 });
		await c.undo(req, 'p', 'r', 'production', { pin: PIN, part: 'redis' });
		await c.removeOld(req, 'p', 'r', 'production', { pin: PIN, part: 'redis' });
		await c.serverKeys(req, 'p', 'r', 'production', 'db-3', { pin: PIN });
		expect(layouts.serverKeys).toHaveBeenCalledWith('s1', 'p', 'r', 'production', 'db-3', { pin: PIN });
		expect(() => c.serverKeys(req, 'p', 'r', 'production', 'DB 3', { pin: PIN })).toThrow(BadRequestException);
		expect(layouts.removeOld).toHaveBeenCalledWith('s1', 'p', 'r', 'production', { pin: PIN, part: 'redis' });
		expect(() => c.move(req, 'p', 'r', 'production', { pin: PIN, part: 'api', to: 'db-2', when: 'now' })).toThrow(
			BadRequestException,
		);
	});
});

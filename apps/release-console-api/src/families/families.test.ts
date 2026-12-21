import { afterEach, describe, expect, it, vi } from 'vitest';

import { FamiliesController } from './families.controller.js';
import { FamiliesService } from './families.service.js';
import { ProductsService } from '../products/products.service.js';
import { VendorError } from '../vendors/http.js';

import type { AgentRegistry } from '../agents/agent-registry.js';
import type { KeySourceService } from '../keys/key-source.js';
import type { LayoutsService } from '../layouts/layouts.service.js';
import type { LocalAlerts } from '../local/local-alerts.js';
import type { RequestLog } from '../local/request-log.js';
import type { ProductCtx } from '../products/kit.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { VendorReadsService } from '../projects/vendor-reads.service.js';
import type { ConsoleStore } from '../store/console-store.js';
import type { AgentFrame, KeyRef, VendorAnswer } from '@saha-textile/release-console-contracts';

const NOW = Date.parse('2026-12-07T04:30:00.000Z');
const REPO = {
	name: 'saha-textile',
	environments: [{ name: 'local' }, { name: 'staging' }, { name: 'production' }],
	sourceCode: { vendor: 'github', repository: 'o/r', keyId: null },
	cloud: [{ id: 'do', vendor: 'digitalocean', keyIds: ['dr'] }],
	edge: [{ id: 'cf', vendor: 'cloudflare', keyIds: ['cr'], zones: ['example.com'] }],
};
const CTX = {
	key: 'k',
	zones: ['example.com'],
	repo: REPO,
	envTags: () => ({ 'do:droplet:2': 'staging' }),
} as unknown as ProductCtx;
const ok = <T>(data: T): VendorAnswer<T> => ({ state: 'ok', readAt: new Date(NOW).toISOString(), data });

function frame(server: string, environment: string, cpu: number | null): AgentFrame {
	return {
		v: 1,
		server,
		environment,
		at: new Date(NOW - 1000).toISOString(),
		seq: 1,
		host: {
			cores: [],
			cpu,
			memTotal: 200,
			memUsed: 50,
			diskTotal: 1,
			diskUsed: 1,
			netRx: 0,
			netTx: 0,
			load1: 0,
			uptimeS: 0,
		},
		containers: [],
		links: [],
	};
}

function make(
	over: {
		context?: VendorAnswer<ProductCtx>;
		frames?: AgentFrame[];
		layout?: () => Promise<unknown>;
		source?: VendorReadsService['sourceCode'];
	} = {},
) {
	const products = {
		readContext: vi.fn(async () => over.context ?? ok(CTX)),
	} as unknown as ProductsService;
	const reads = {
		sourceCode:
			over.source ??
			(async <T>(_p: string, _r: string, read: (repo: string, key: string) => Promise<T>) =>
				ok(await read('o/r', 'gh'))),
	} as unknown as VendorReadsService;
	const agents = { frames: () => over.frames ?? [] } as unknown as AgentRegistry;
	const alerts = { firing: () => [{ subject: 'production/saha-textile-production/api' }] } as unknown as LocalAlerts;
	const layouts = {
		view: vi.fn(
			over.layout ??
				(async () => ok({ plan: { plan: { servers: [{ name: 'web-1', parts: ['shop'], outbound: [] }] } } })),
		),
	} as unknown as LayoutsService & { view: ReturnType<typeof vi.fn> };
	const s = new FamiliesService(products, reads, agents, alerts, layouts);
	s.now = () => NOW;
	return { s, products, layouts };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('DigitalOcean › Droplets figures', () => {
	it("takes each droplet's figures from its agent, else DigitalOcean's monitoring, with its open alerts", async () => {
		const { s } = make({
			frames: [
				frame('saha-textile-production', 'production', 23.6),
				frame('stale', 'production', 5),
				frame('web-1', 'production', null),
			],
		});
		s.doList = vi.fn(async () => [
			{ id: 1, name: 'saha-textile-production', tags: [] },
			{ id: 2, name: 'stg', tags: [] },
			{ id: 3, name: 'quiet', tags: [] },
			{ id: 4, name: 'x', tags: ['saha-textile-production-web-1'] },
		]);
		s.monitor = vi.fn(async (_k: string, id: number) => {
			if (id === 3) throw new Error('no agent');
			return id === 2 ? { cpu: 12, ram: 64 } : { cpu: null, ram: null };
		});
		const a = await s.droplets('p', 'r');
		expect(a).toEqual(
			ok([
				{ id: 1, environment: 'production', cpu: 24, ram: 25, from: 'agent', alerts: 1 },
				{ id: 2, environment: 'staging', cpu: 12, ram: 64, from: 'monitoring', alerts: 0 },
				{ id: 3, environment: null, cpu: null, ram: null, from: null, alerts: 0 },
				{ id: 4, environment: 'production', cpu: null, ram: 25, from: 'agent', alerts: 0 },
			]),
		);
	});

	it('passes on a missing key, and says when DigitalOcean refused or could not be reached', async () => {
		const missing = make({ context: { state: 'not-connected', message: 'no key' } });
		expect(await missing.s.droplets('p', 'r')).toEqual({ state: 'not-connected', message: 'no key' });
		expect(await missing.s.network('p', 'r')).toEqual({ state: 'not-connected', message: 'no key' });
		expect(await missing.s.analytics('p', 'r')).toEqual({ state: 'not-connected', message: 'no key' });
		const { s } = make();
		s.doList = vi.fn(async () => {
			throw new VendorError('DigitalOcean refused /v2/droplets with this key (403).', 403);
		});
		expect(await s.droplets('p', 'r')).toEqual({
			state: 'error',
			message: 'DigitalOcean refused /v2/droplets with this key (403).',
		});
		s.doList = vi.fn(async () => {
			throw new Error('socket hang up');
		});
		expect(await s.droplets('p', 'r')).toEqual({
			state: 'error',
			message: 'The vendor could not be reached: socket hang up',
		});
	});
});

describe('DigitalOcean › Networking map', () => {
	it("reads the network's lists, each environment's plan (kept five minutes) and the balancers' requests", async () => {
		const { s, layouts } = make({ frames: [frame('web-1', 'production', 10)] });
		const lists: Record<string, Record<string, unknown>[]> = {
			'/droplets': [
				{ id: 1, name: 'web-1', vpc_uuid: 'v1', tags: ['saha-textile-production-web-1'] },
				{ id: 9, name: 'nobody', vpc_uuid: 'v1', tags: [] },
			],
			'/load_balancers': [
				{ id: 'lb1', name: 'lb', vpc_uuid: 'v1', droplet_ids: [1] },
				{ id: 'lb2', name: 'quiet', vpc_uuid: 'v1', droplet_ids: [1] },
				{ id: 'lb3', name: 'odd', vpc_uuid: 'v1', droplet_ids: [1] },
				{ id: 'lb4', name: 'refused', vpc_uuid: 'v1', droplet_ids: [1] },
			],
			'/vpcs': [{ id: 'v1', name: 'saha-textile-production', region: 'blr1', ip_range: '10.0.0.0/24' }],
		};
		s.doList = vi.fn(async (_k: string, path: string) => lists[path] ?? []);
		s.doMaybe = vi.fn(async (_k: string, path: string) => lists[path] ?? []);
		const metrics: Record<string, Record<string, unknown> | null> = {
			lb1: {
				data: {
					result: [
						{
							values: [
								[1, '180.2'],
								[2, '184.4'],
							],
						},
					],
				},
			},
			lb2: null,
			lb3: { data: { result: [{ values: [[2, 'n/a']] }] } },
		};
		s.doMetric = vi.fn(async (_k: string, path: string) => {
			const id = /lb_id=(lb\d)/.exec(path)?.[1] as string;
			if (id === 'lb4') throw new VendorError('refused', 403);
			expect(path).toContain(`&start=${NOW / 1000 - 300}&end=${NOW / 1000}`);
			return metrics[id] ?? null;
		});
		const a = await s.network('p', 'r');
		expect(a.state).toBe('ok');
		const map = a.state === 'ok' ? a.data.vpcs[0] : undefined;
		expect(map?.flows.map((f) => [f.from, f.perSecond])).toEqual([
			['lb:lb1', 184],
			['lb:lb2', null],
			['lb:lb3', null],
			['lb:lb4', null],
		]);
		expect(map?.nodes.find((n) => n.key === 'web-1')).toMatchObject({ live: true, parts: [] });
		expect(map?.nodes.find((n) => n.key === 'nobody')).toMatchObject({ parts: [] });
		await s.network('p', 'r');
		expect(layouts.view).toHaveBeenCalledTimes(1);
		expect(layouts.view).toHaveBeenCalledWith('p', 'r', 'production');
		s.now = () => NOW + 5 * 60_000;
		await s.network('p', 'r');
		expect(layouts.view).toHaveBeenCalledTimes(2);
	});

	it('draws servers without a plan when the layout cannot be read', async () => {
		for (const layout of [
			async () => ({ state: 'not-connected', message: 'no layout' }),
			async () => ok({ plan: { plan: null } }),
			async () => {
				throw new Error('helper down');
			},
		]) {
			const { s } = make({ layout });
			s.doList = vi.fn(async () => [{ id: 1, name: 'saha-textile-staging', vpc_uuid: 'v1', tags: [] }]);
			s.doMaybe = vi.fn(async (_k: string, path: string) =>
				path === '/vpcs' ? [{ id: 'v1', name: 'n', region: 'blr1', ip_range: 'r' }] : [],
			);
			const a = await s.network('p', 'r');
			expect(a.state === 'ok' && a.data.vpcs[0]?.nodes[0]?.parts).toEqual([]);
		}
	});
});

describe('Cloudflare › Analytics hours', () => {
	it("reads the last 60 hours of the domain's hourly analytics, with the edge's 5xx answers", async () => {
		const { s } = make();
		s.cfZone = vi.fn(async () => ({ id: 'z1', name: 'example.com', account: 'a', plan: 'Free', raw: {} }));
		s.cfGraph = vi.fn(async (_c: ProductCtx, query: string, variables: Record<string, unknown>) => {
			expect(query).toContain('httpRequests1hGroups(limit: 62');
			expect(variables).toEqual({ zone: 'z1', since: '2026-12-04T16:00:00Z', until: '2026-12-07T04:30:00.000Z' });
			return {
				viewer: {
					zones: [
						{
							httpRequests1hGroups: [
								{
									dimensions: { datetime: '2026-12-07T03:00:00Z' },
									sum: {
										requests: 1000,
										cachedRequests: 400,
										threats: 2,
										responseStatusMap: [
											{ edgeResponseStatus: 200, requests: 960 },
											{ edgeResponseStatus: 502, requests: 30 },
											{ edgeResponseStatus: 500, requests: 10 },
										],
									},
								},
							],
						},
					],
				},
			};
		});
		expect(await s.analytics('p', 'r')).toEqual(
			ok({
				zone: 'example.com',
				hours: [
					{
						t: Date.parse('2026-12-07T03:00:00Z') / 1000,
						requests: 1000,
						cached: 400,
						threats: 2,
						errors: 40,
					},
				],
			}),
		);
		s.cfGraph = vi.fn(async () => null);
		const refused = await s.analytics('p', 'r');
		expect(refused.state === 'error' && refused.message).toContain('Cloudflare did not return analytics');
	});
});

describe('GitHub › Pipelines', () => {
	const RUN = {
		id: 7,
		name: 'CI',
		head_branch: 'dev',
		event: 'pull_request',
		status: 'in_progress',
		conclusion: null,
		pull_requests: [{ number: 412 }],
		run_started_at: '2026-12-07T04:24:00Z',
		created_at: '2026-12-07T04:23:00Z',
		updated_at: '2026-12-07T04:29:00Z',
		html_url: 'https://github.com/o/r/actions/runs/7',
	};
	it('reads the runs, the lane run’s jobs and the default branch', async () => {
		const { s } = make();
		const bodies: Record<string, unknown> = {
			'/repos/o/r/actions/runs?per_page=30': {
				workflow_runs: [
					{
						...RUN,
						id: 8,
						status: 'completed',
						conclusion: 'success',
						pull_requests: [],
						run_started_at: '',
					},
					RUN,
				],
			},
			'/repos/o/r': { default_branch: 'main' },
			'/repos/o/r/actions/runs/7/jobs?per_page=100': {
				jobs: [
					{
						name: 'Lint',
						status: 'completed',
						conclusion: 'success',
						started_at: '2026-12-07T04:24:00Z',
						completed_at: '2026-12-07T04:26:00Z',
						steps: [{ status: 'completed' }, { status: 'completed' }],
					},
					{
						name: 'Tests',
						status: 'in_progress',
						conclusion: null,
						started_at: '2026-12-07T04:26:00Z',
						steps: [{ status: 'completed' }, { status: 'in_progress' }],
					},
					{ name: 'Deploy', status: 'queued', conclusion: null },
				],
			},
		};
		s.github = vi.fn(async (path: string, key: string) => {
			expect(key).toBe('gh');
			return bodies[path];
		});
		const a = await s.pipelines('p', 'r');
		expect(a.state).toBe('ok');
		const v = a.state === 'ok' ? a.data : null;
		expect(v?.defaultBranch).toBe('main');
		expect(v?.runs[0]).toEqual({
			id: 8,
			name: 'CI',
			branch: 'dev',
			event: 'pull_request',
			status: 'completed',
			conclusion: 'success',
			pullRequest: null,
			startedAt: '2026-12-07T04:23:00Z',
			updatedAt: '2026-12-07T04:29:00Z',
			url: 'https://github.com/o/r/actions/runs/7',
		});
		expect(v?.lane?.run).toMatchObject({
			id: 7,
			pullRequest: 412,
			conclusion: null,
			startedAt: '2026-12-07T04:24:00Z',
		});
		expect(v?.lane?.jobs).toEqual([
			{
				name: 'Lint',
				status: 'completed',
				conclusion: 'success',
				startedAt: '2026-12-07T04:24:00Z',
				completedAt: '2026-12-07T04:26:00Z',
				steps: 2,
				stepsDone: 2,
			},
			{
				name: 'Tests',
				status: 'in_progress',
				conclusion: null,
				startedAt: '2026-12-07T04:26:00Z',
				completedAt: null,
				steps: 2,
				stepsDone: 1,
			},
			{
				name: 'Deploy',
				status: 'queued',
				conclusion: null,
				startedAt: null,
				completedAt: null,
				steps: 0,
				stepsDone: 0,
			},
		]);
	});

	it('takes the newest run when none is going, and none at all with no runs', async () => {
		const { s } = make();
		s.github = vi.fn(async (path: string) =>
			path.endsWith('per_page=30')
				? { workflow_runs: [{ ...RUN, status: 'completed', conclusion: 'failure' }] }
				: {},
		);
		const a = await s.pipelines('p', 'r');
		expect(a.state === 'ok' && [a.data.lane?.run.id, a.data.lane?.jobs, a.data.defaultBranch]).toEqual([
			7,
			[],
			null,
		]);
		s.github = vi.fn(async () => ({}));
		const none = await s.pipelines('p', 'r');
		expect(none.state === 'ok' && none.data).toEqual({ runs: [], lane: null, defaultBranch: null });
	});
});

describe('the vendor reads it uses', () => {
	it('reads DigitalOcean, Cloudflare and GitHub with GETs (Cloudflare analytics by its query)', async () => {
		const seen: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: { method?: string }) => {
				seen.push(`${init?.method ?? 'GET'} ${url.replace(/^https:\/\/[^/]+/, '')}`);
				if (url.includes('/load_balancers')) return new Response('{}', { status: 403 });
				if (url.includes('/zones?name='))
					return Response.json({ result: [{ id: 'z9', account: { id: 'a' }, plan: { name: 'Free' } }] });
				if (url.endsWith('/graphql')) return Response.json({ data: { viewer: {} } });
				if (url.includes('/droplets')) return Response.json({ droplets: [{ id: 1 }], links: {} });
				return Response.json({ data: { result: [] }, ok: true });
			}),
		);
		const { s } = make();
		const ctx = { ...CTX, key: 'reads-key', range: '1h' } as ProductCtx;
		expect(await s.doList('reads-key', '/droplets', 'droplets')).toEqual([{ id: 1 }]);
		expect(await s.doMaybe('reads-key', '/load_balancers', 'load_balancers')).toEqual([]);
		expect(await s.doMetric('reads-key', '/monitoring/metrics/load_balancer/x')).toEqual({
			data: { result: [] },
			ok: true,
		});
		expect(await s.monitor('reads-key', 1)).toEqual({ cpu: null, ram: null });
		expect((await s.cfZone(ctx)).id).toBe('z9');
		expect(await s.cfGraph(ctx, 'query { viewer }', {})).toEqual({ viewer: {} });
		expect(await s.github('/repos/o/r', 'reads-key')).toEqual({ data: { result: [] }, ok: true });
		expect(seen.filter((x) => !x.startsWith('GET '))).toEqual(['POST /client/v4/graphql']);
		expect(
			new FamiliesService({} as never, {} as never, {} as never, {} as never, {} as never).now(),
		).toBeGreaterThan(0);
	});
});

describe('the read context the families use', () => {
	it("is the vendor's own, with its read key", async () => {
		const projects = {
			repository: () => ({
				project: { keys: [{ id: 'dr', kind: 'do-read', label: 'dr', envNames: [] }] as unknown as KeyRef[] },
				repo: REPO,
			}),
			valueOf: async () => 'read-key',
			envTags: () => ({}),
		} as unknown as ProjectsService;
		const service = new ProductsService(
			projects,
			{} as unknown as ConsoleStore,
			{ get: () => null } as unknown as KeySourceService,
			{} as unknown as RequestLog,
			{} as never,
		);
		const c = await service.readContext('p', 'r', 'digitalocean');
		expect(c.state === 'ok' && [c.data.key, c.data.range]).toEqual(['read-key', '1h']);
	});
});

describe('the families controller', () => {
	it('answers each picture from the service', async () => {
		const service = {
			droplets: vi.fn(async () => 'd'),
			network: vi.fn(async () => 'n'),
			analytics: vi.fn(async () => 'a'),
			pipelines: vi.fn(async () => 'p'),
		};
		const c = new FamiliesController(service as unknown as FamiliesService);
		expect([
			await c.droplets('p', 'r'),
			await c.network('p', 'r'),
			await c.analytics('p', 'r'),
			await c.pipelines('p', 'r'),
		]).toEqual(['d', 'n', 'a', 'p']);
		expect(service.pipelines).toHaveBeenCalledWith('p', 'r');
	});
});

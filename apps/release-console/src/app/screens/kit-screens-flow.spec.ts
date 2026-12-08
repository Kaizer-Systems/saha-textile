import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AlertsScreen } from './alerts-screen';
import { ApmScreen } from './apm-screen';
import { ChangesScreen } from './changes-screen';
import { ClientsScreen } from './clients-screen';
import { CostsScreen } from './costs-screen';
import { DbMonitorScreen } from './db-monitor';
import { DepsScreen } from './deps-screen';
import { DomainsScreen } from './domains-screen';
import { JobsScreen, MessagesScreen } from './ops-screens';
import { OverviewScreen } from './overview-screen';
import { PlannedScreen } from './planned-screen';
import { ProductScreen } from './product-screen';
import { SeoScreen } from './seo-screen';
import { ServicesScreen } from './services-screen';
import { SshList } from './ssh-list';
import { TroubleSteps } from './trouble';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';
import { serviceLogo } from '../shared/icons';

import type { KitBlock } from '../kit/blocks';

/**
 * The converted screens' kit content (rc-k-blocks data), each opened with the answers that reach
 * every branch of what it shows: the frames' cards, chips, tables, empty states and title actions.
 */
const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null, domains: [], branch: '' },
	{ name: 'staging', label: 'Staging', cloudId: 'c1', domains: ['staging.example.test'], branch: 'dev' },
];
const REPO = {
	id: 'shop',
	name: 'shop',
	sourceCode: { vendor: 'github', repository: 'own/shop' },
	cloud: [{ id: 'c1', vendor: 'digitalocean' }],
	edge: [{ id: 'e1', vendor: 'cloudflare', zones: ['example.test'] }],
	secrets: [],
	environments: ENVS,
};
const ok = <T>(data: T) => ({ state: 'ok' as const, data, readAt: '2026-12-05T01:00:00.000Z' });
const once = (value: unknown) => vi.fn(async () => value);

interface Opened {
	c: Record<string, unknown>;
	blocks: () => KitBlock[];
	page: PageAction;
	router: { navigate: ReturnType<typeof vi.fn> };
	api: Record<string, ReturnType<typeof vi.fn>>;
}
function open<T>(
	type: Type<T>,
	api: Record<string, unknown>,
	options: { inputs?: Record<string, unknown>; env?: string; repo?: unknown; project?: unknown } = {},
): Opened {
	const router = { navigate: vi.fn(async () => true) };
	const calls = new Proxy(api as Record<string, ReturnType<typeof vi.fn>>, {
		get: (target, key: string) => (target[key] ??= vi.fn(async () => ({ state: 'error', message: 'no' }))),
	});
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: calls },
			{ provide: Router, useValue: router },
			{ provide: ActivatedRoute, useValue: { queryParamMap: new BehaviorSubject(convertToParamMap({})) } },
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => 'proj_1',
					repoId: () => 'shop',
					repo: () => ('repo' in options ? options.repo : REPO),
					project: () => options.project ?? { id: 'proj_1', name: 'Saha Textile', sshEmails: [] },
					environments: () => ENVS,
					repoMenu: () => null,
				},
			},
			PageAction,
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	if (options.env) TestBed.inject(ConsoleState).setEnvironment(options.env);
	const f = TestBed.createComponent(type);
	for (const [k, v] of Object.entries(options.inputs ?? {})) f.componentRef.setInput(k, v);
	f.detectChanges();
	const c = f.componentInstance as unknown as Record<string, unknown>;
	return {
		c,
		blocks: () => (c['blocks'] as () => KitBlock[])(),
		page: TestBed.inject(PageAction),
		router,
		api: calls,
	};
}
type Card = Extract<KitBlock, { k: 'card' }>;
const card = (b: KitBlock | undefined) => b as Card;
const rows = (b: KitBlock | undefined, item = 0) =>
	((card(b).items?.[item] ?? { rows: [] }) as { rows: { cells: { t: string; pill?: string; act?: () => void }[] }[] })
		.rows;

describe('Ship › What changed', () => {
	it('draws each comparison with its chips, commits or note and link; one environment; a refusal', async () => {
		const open1 = vi.spyOn(window, 'open').mockImplementation(() => null);
		const s = open(ChangesScreen, {
			releases: once(
				ok({
					comparisons: [
						{
							from: 'local',
							fromBranch: 'dev',
							to: 'staging',
							toBranch: 'main',
							url: 'https://github.com/x',
							note: '',
							aheadBy: 2,
							files: 3,
							migrations: true,
							secretNames: true,
							commits: [{ sha: 'abc', message: 'm', author: 'a' }],
						},
						{
							from: 'staging',
							fromBranch: 'main',
							to: 'production',
							toBranch: 'main',
							url: null,
							note: 'Same commit.',
							aheadBy: 0,
							files: 0,
							migrations: false,
							secretNames: false,
							commits: [],
						},
						{
							from: 'a',
							fromBranch: 'b',
							to: 'c',
							toBranch: 'd',
							url: null,
							note: '',
							aheadBy: 0,
							files: 0,
							migrations: false,
							secretNames: false,
							commits: [],
						},
					],
				}),
			),
		});
		expect(s.blocks()).toEqual([]);
		await vi.waitFor(() => expect(s.blocks().length).toBe(3));
		const [first, second, third] = s.blocks().map(card);
		expect(first?.chips?.map((x) => x.t)).toEqual([
			'2 commits · 3 files',
			'database migrations',
			'secret names changed',
		]);
		expect(rows(first)[0]?.cells.map((x) => x.t)).toEqual(['abc', 'm', 'a']);
		first?.buttons?.[0]?.run();
		expect(open1).toHaveBeenCalledWith('https://github.com/x', '_blank', 'noopener');
		expect(second?.items).toEqual([{ k: 'note', t: 'Same commit.' }]);
		expect([second?.chips, second?.buttons]).toEqual([[], []]);
		expect(third?.items).toEqual([]);
		TestBed.tick();
		expect(s.page.actions()[0]?.t).toBe('Check again');
		s.page.actions()[0]?.run();
		expect(s.page.note()).toMatch(/read/);
		open1.mockRestore();
		const one = open(ChangesScreen, { releases: once(ok({ comparisons: [] })) });
		await vi.waitFor(() => expect(card(one.blocks()[0]).empty?.title).toContain('one environment'));
		const refused = open(ChangesScreen, { releases: once({ state: 'error', message: 'No key.' }) });
		await vi.waitFor(() => expect(refused.blocks()[0]).toMatchObject({ k: 'banner', t: 'No key.' }));
	});
});

describe('Shop › Clients', () => {
	it('names the shop and admin builds, marks the newest, and says why none called', async () => {
		const s = open(ClientsScreen, {
			clientBuilds: once({
				source: 'edge',
				apps: [
					{
						service: 'storefront',
						builds: [
							{
								build: 'b2',
								requests: 5,
								lastHour: 1,
								installed: 1,
								firstAt: '2026-12-05T00:00:00Z',
								lastAt: '2026-12-05T01:00:00Z',
							},
							{
								build: 'b1',
								requests: 2,
								lastHour: 0,
								installed: 0,
								firstAt: '2026-12-04T00:00:00Z',
								lastAt: '2026-12-04T01:00:00Z',
							},
						],
					},
					{ service: 'admin', builds: [] },
					{ service: 'worker', builds: [] },
				],
			}),
		});
		expect(s.blocks().length).toBe(1);
		await vi.waitFor(() => expect(s.blocks().length).toBe(4));
		expect(
			s
				.blocks()
				.slice(1)
				.map((b) => card(b).title),
		).toEqual(['Shop builds', 'Admin builds', 'worker builds']);
		expect(rows(s.blocks()[1]).map((r) => r.cells[0]?.t)).toEqual(['b2 (newest)', 'b1']);
		TestBed.tick();
		s.page.actions()[0]?.run();
		expect(s.page.note()).toMatch(/^Last 24 hours/);
		const none = open(ClientsScreen, { clientBuilds: once({ source: 'none', apps: [] }) });
		await vi.waitFor(() => expect(card(none.blocks()[1]).empty?.text).toContain('edge is not running'));
		const quiet = open(ClientsScreen, { clientBuilds: once({ source: 'edge', apps: [] }) });
		await vi.waitFor(() => expect(card(quiet.blocks()[1]).empty?.text).not.toContain('edge'));
	});
});

describe('Ship › Dependencies', () => {
	it('chips each severity in its tone, lists the alerts with their links, or says none are open', async () => {
		const alert = (severity: string, fixedIn = '') => ({
			name: 'p',
			where: 'w',
			severity,
			fixedIn,
			url: `u-${severity}`,
		});
		const s = open(DepsScreen, {
			security: once(
				ok({
					notes: ['A note.'],
					alerts: [alert('critical', '1.2'), alert('high'), alert('medium'), alert('moderate'), alert('low')],
				}),
			),
		});
		await vi.waitFor(() => expect(s.blocks().length).toBe(1));
		expect(card(s.blocks()[0]).chips?.map((x) => x.tone)).toEqual(['r', 'r', 'a', 'a', 'c']);
		expect(rows(s.blocks()[0], 1).map((r) => r.cells[3]?.t)).toEqual(['1.2', '—', '—', '—', '—']);
		TestBed.tick();
		s.page.actions()[0]?.run();
		const none = open(DepsScreen, { security: once(ok({ notes: [], alerts: [] })) });
		await vi.waitFor(() => expect(card(none.blocks()[0]).chips).toEqual([{ t: 'no open alerts', tone: 'g' }]));
		expect(card(none.blocks()[0]).items).toEqual([]);
		const refused = open(DepsScreen, { security: once({ state: 'error', message: 'No scope.' }) });
		await vi.waitFor(() => expect(refused.blocks()[0]).toMatchObject({ k: 'banner', t: 'No scope.' }));
		expect(open(DepsScreen, { security: vi.fn(() => new Promise(() => undefined)) }).blocks()).toEqual([]);
	});
});

describe('Governance › Domains', () => {
	it('lists edge certificates and each server domain, flags the ones expiring, or says there is no edge', async () => {
		const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
		const later = new Date(Date.now() + 200 * 86_400_000).toISOString();
		const s = open(DomainsScreen, {
			certificates: once(
				ok({
					certificates: [
						{ hosts: ['example.test'], issuer: 'LE', status: 'active', expiresOn: soon },
						{ hosts: ['x.test'], issuer: '', status: 'pending', expiresOn: later },
					],
					hosts: [
						{
							host: 'staging.example.test',
							environment: 'Staging',
							ok: true,
							issuer: 'LE',
							error: '',
							expiresOn: later,
						},
						{
							host: 'example.test',
							environment: 'Production',
							ok: false,
							issuer: '',
							error: 'refused',
							expiresOn: soon,
						},
					],
				}),
			),
		});
		expect(s.blocks()).toEqual([]);
		await vi.waitFor(() => expect(s.blocks().length).toBe(1));
		expect(rows(s.blocks()[0]).map((r) => [r.cells[1]?.t, r.cells[2]?.pill])).toEqual([
			['LE · active', 'a'],
			['— · pending', undefined],
		]);
		expect(rows(s.blocks()[0], 2).map((r) => [r.cells[2]?.t, r.cells[2]?.pill, r.cells[3]?.pill])).toEqual([
			['LE', 'g', undefined],
			['refused', 'r', 'a'],
		]);
		TestBed.tick();
		s.page.actions()[0]?.run();
		const refused = open(DomainsScreen, { certificates: once({ state: 'error', message: 'Token.' }) });
		await vi.waitFor(() => expect(refused.blocks()[0]).toMatchObject({ k: 'banner', t: 'Token.' }));
		const noEdge = open(DomainsScreen, {}, { repo: { ...REPO, edge: [] } });
		expect(card(noEdge.blocks()[0]).empty?.title).toContain('no Cloudflare');
	});
});

describe('Governance › Costs', () => {
	it('lists this month’s bills, the refusals and other providers, then servers by environment at list price', async () => {
		const s = open(
			CostsScreen,
			{
				cloudAccount: vi.fn(async (_p: string, _r: string, slot: string) =>
					slot === 'c1'
						? ok({ monthToDateUsage: '2.50', accountBalance: '1.00' })
						: { state: 'error', message: 'No.' },
				),
				droplets: once(
					ok([
						{ id: 1, name: 'web', size: 's-1' },
						{ id: 2, name: 'odd', size: 'x' },
					]),
				),
				doCatalog: once(ok({ sizes: [{ slug: 's-1', priceMonthly: 6 }] })),
				envTags: once({ 'do:droplet:1': 'staging' }),
			},
			{
				repo: {
					...REPO,
					cloud: [
						{ id: 'c1', vendor: 'digitalocean' },
						{ id: 'c2', vendor: 'digitalocean' },
						{ id: 'a1', vendor: 'aws' },
					],
				},
			},
		);
		await vi.waitFor(() => expect(rows(s.blocks()[0]).length).toBe(4));
		expect(rows(s.blocks()[0]).map((r) => r.cells.length)).toEqual([4, 2, 2, 2]);
		await vi.waitFor(() => expect(rows(s.blocks()[1]).length).toBe(2));
		expect(
			rows(s.blocks()[1])
				.map((r) => r.cells[2]?.t)
				.sort(),
		).toEqual(['$12.00', '—']);
		TestBed.tick();
		s.page.actions()[0]?.run();
		const none = open(CostsScreen, {}, { repo: { ...REPO, cloud: [] } });
		expect(none.blocks().length).toBe(1);
		expect(rows(none.blocks()[0]).map((r) => r.cells[0]?.t)).toEqual(['GitHub', 'Cloudflare']);
	});
});

describe('Watch › Database monitor', () => {
	it('shows the figures, slow queries and index use, the missing-password banner, and a refusal', async () => {
		const report = {
			uptimeSeconds: 90_000,
			dataBytes: 10,
			storageBytes: 20,
			indexBytes: 5,
			collections: 3,
			opcounters: { query: 4 },
			slowQueries: [
				{
					at: 't',
					ns: 'shop.p',
					op: 'find',
					shape: '{?}',
					millis: 120,
					examined: 5000,
					returned: 1,
					plan: 'COLLSCAN',
				},
				{
					at: 't',
					ns: 'shop.o',
					op: 'find',
					shape: '{?}',
					millis: 110,
					examined: 5,
					returned: 5,
					plan: 'IXSCAN',
				},
			],
			indexes: [
				{ collection: 'p', index: 'a', ops: 0 },
				{ collection: 'p', index: 'b', ops: 7 },
			],
		};
		const s = open(DbMonitorScreen, { localDbReport: once(report), dbReport: once(report) });
		await vi.waitFor(() => expect(s.blocks().length).toBe(6));
		expect(rows(s.blocks()[4]).map((r) => r.cells[4]?.pill)).toEqual(['a', undefined]);
		expect(rows(s.blocks()[5]).map((r) => [r.cells[2]?.t, r.cells[2]?.pill])).toEqual([
			['never used', 'a'],
			['7', undefined],
		]);
		const missing = open(DbMonitorScreen, {
			localDbReport: once({ error: 'No password.' }),
			dbReport: once({ error: 'No password.' }),
		});
		await vi.waitFor(() => expect(missing.blocks()[0]).toMatchObject({ k: 'banner', tone: 'a' }));
		const failed = open(DbMonitorScreen, {
			localDbReport: vi.fn(async () => Promise.reject(new Error('down'))),
			dbReport: vi.fn(async () => Promise.reject(new Error('down'))),
		});
		await vi.waitFor(() => expect(failed.blocks()[0]).toMatchObject({ k: 'banner', tone: 'r' }));
		expect(
			open(DbMonitorScreen, {
				localDbReport: vi.fn(() => new Promise(() => undefined)),
				dbReport: vi.fn(() => new Promise(() => undefined)),
			}).blocks(),
		).toEqual([]);
	});
});

describe('Watch › Alerts', () => {
	const rule = (r: string, note = '') => ({
		rule: r,
		label: r,
		note,
		watches: 'w',
		firesWhen: 'f',
		sendsTo: 's',
		state: 'ok',
	});
	it('lists the rules with their notes, fires each level’s banner with its steps, and says when nothing fires', async () => {
		const firing = [
			{ id: 1, rule: 'disk', level: 'red', title: 'Disk', detail: 'd.', firedAt: 't', resolvedAt: null },
			{
				id: 2,
				rule: 'container-down',
				level: 'amber',
				title: 'Down',
				detail: 'd.',
				firedAt: 't',
				resolvedAt: null,
			},
			{
				id: 3,
				rule: 'errors-rising',
				level: 'cyan',
				title: 'Errors',
				detail: 'd.',
				firedAt: 't',
				resolvedAt: null,
			},
		];
		const answer = {
			checkedAt: 't',
			// A rule waiting for its first reading reads "waits", in cyan.
			rules: [rule('disk', 'n'), rule('key-expiring'), { ...rule('helper-down'), state: 'waiting' }],
			firing,
			recent: [{ ...firing[0], resolvedAt: 't' }],
		};
		const rules = open(AlertsScreen, { alerts: once(answer) });
		await vi.waitFor(() =>
			expect(rows(rules.blocks()[0]).map((r) => r.cells[0]?.t)).toEqual([
				'disk · n',
				'key-expiring',
				'helper-down',
			]),
		);
		expect(rows(rules.blocks()[0]).map((r) => r.cells[4])).toEqual([
			{ t: 'ok', pill: 'g' },
			{ t: 'ok', pill: 'g' },
			{ t: 'waits', pill: 'c' },
		]);
		const fire = open(AlertsScreen, { alerts: once(answer), history: once([]) }, { inputs: { tab: 'firing' } });
		await vi.waitFor(() =>
			expect(
				fire
					.blocks()
					.filter((b) => b.k === 'banner')
					.map((b) => (b as { tone: string }).tone),
			).toEqual(['r', 'a', 'c']),
		);
		const quiet = open(AlertsScreen, { alerts: once({ ...answer, firing: [] }) }, { inputs: { tab: 'firing' } });
		await vi.waitFor(() => expect(quiet.blocks()[0]).toMatchObject({ k: 'banner', tone: 'g' }));
		expect(open(AlertsScreen, { alerts: vi.fn(() => new Promise(() => undefined)) }).blocks()).toEqual([]);
		const down = open(AlertsScreen, { alerts: vi.fn(async () => Promise.reject(new Error('x'))) });
		await vi.waitFor(() => expect(down.blocks()[0]).toMatchObject({ k: 'banner', tone: 'r' }));
	});
});

describe('the repository overview', () => {
	it('words this computer’s stack, a server waiting for its agent, and a stack not read or not answering', async () => {
		const s = open(OverviewScreen, {
			localReadiness: once({ status: 'ok', reachable: true }),
			localServices: once({ services: [{ state: 'running' }, { state: 'exited' }] }),
		});
		await vi.waitFor(() => expect(card(s.blocks()[0]).items?.length).toBe(2));
		expect(card(s.blocks()[0]).title).toBe('Local this computer');
		expect(card(s.blocks()[1]).items?.[0]).toMatchObject({
			t: expect.stringContaining('Domains: staging.example.test.'),
		});
		const unknown = open(OverviewScreen, {
			localReadiness: once({ status: 'unknown', reachable: false }),
			localServices: vi.fn(() => new Promise(() => undefined)),
		});
		await vi.waitFor(() => expect(unknown.api['localReadiness']).toHaveBeenCalled());
		expect(card(unknown.blocks()[0]).items).toEqual([]);
		const down = open(OverviewScreen, {
			localReadiness: vi.fn(async () => Promise.reject(new Error('x'))),
			localServices: vi.fn(() => new Promise(() => undefined)),
		});
		await vi.waitFor(() =>
			expect(card(down.blocks()[0]).items?.[0]).toMatchObject({ t: expect.stringContaining('not answering') }),
		);
		const stopped = open(OverviewScreen, {
			localReadiness: once({ status: 'down', reachable: false }),
			localServices: vi.fn(() => new Promise(() => undefined)),
		});
		await vi.waitFor(() =>
			expect(card(stopped.blocks()[0]).items?.[0]).toMatchObject({ t: 'Shop API: not running' }),
		);
	});
});

describe('Run › Services', () => {
	const svc = (name: string, state: string, health: string, cpu: number | null) => ({
		name,
		state,
		health,
		uptime: 'Up 1 hour',
		cpuPercent: cpu,
		memoryBytes: 1_000_000,
		image: 'img',
	});
	const services = once({
		readAt: '2026-12-05T01:00:00.000Z',
		services: [
			svc('saha-textile-mongo', 'running', 'healthy', 2.4),
			svc('saha-textile-stack-api-1', 'running', 'starting', null),
			svc('saha-textile-redis', 'exited', 'none', 0),
			svc('saha-textile-edge', 'running', 'unhealthy', 90),
		],
	});
	const manifest = (parts: object[] | null, found = true) =>
		once({ state: 'ok', data: { found, manifest: parts ? { parts } : null } });

	it('draws the figures, each part with its container’s state, the honeycomb and the table, and Check again', async () => {
		const s = open(
			ServicesScreen,
			{
				localServices: services,
				repositoryFile: manifest([
					{ id: 'db', kind: 'data', tech: 'mongo', service: 'saha-textile-mongo' },
					{ id: 'api', kind: 'app', tech: 'nest', service: 'api' },
					{ id: 'edge', kind: 'edge', tech: 'nginx', service: 'edge' },
					{ id: 'gone', kind: 'app', tech: 'x', service: 'nothing' },
				]),
			},
			{ env: 'local', repo: { ...REPO, environments: [{ ...ENVS[0], branch: 'dev' }, ENVS[1]] } },
		);
		await vi.waitFor(() => expect(s.blocks().length).toBe(6));
		expect(
			s
				.blocks()
				.slice(0, 4)
				.map((b) => (b as { value: string }).value),
		).toEqual(['4', '3', '1', expect.any(String)]);
		await vi.waitFor(() => expect(rows(s.blocks()[4]).length).toBe(4));
		expect(card(s.blocks()[4]).title).toContain(' on dev');
		expect(rows(s.blocks()[4]).map((r) => r.cells[0]?.pill)).toEqual(['g', 'a', 'r', 'r']);
		const hex = card(s.blocks()[5]).items?.[0] as { groups: { cells: { label: string; value: number }[] }[] };
		expect(hex.groups[0]?.cells.map((c) => [c.label, c.value])).toEqual([
			['mongo', 2],
			['stack-api-1', 0],
			['redis', 0],
			['edge', 90],
		]);
		expect(
			rows(s.blocks()[5], 1).map((r) => [r.cells[0]?.pill, r.cells[1]?.t, r.cells[1]?.pill, r.cells[3]?.t]),
		).toEqual([
			['g', 'running · healthy', 'g', '2.4%'],
			['g', 'running · starting', 'g', '—'],
			['r', 'exited', 'c', '0%'],
			['r', 'running · unhealthy', 'g', '90%'],
		]);
		TestBed.tick();
		expect(s.page.actions()[0]?.t).toBe('Check again');
		s.page.actions()[0]?.run();
		const none = open(
			ServicesScreen,
			{ localServices: services, repositoryFile: manifest(null, false) },
			{ env: 'local' },
		);
		await vi.waitFor(() => expect(card(none.blocks()[4]).empty?.title).toContain('No .release-console.json'));
	});

	it('says a server is not linked, the API is not answering, and nothing while Docker is read', async () => {
		const away = open(ServicesScreen, {}, { env: 'staging' });
		expect(away.blocks()[0]).toMatchObject({ k: 'banner', tone: 'a' });
		TestBed.tick();
		expect(away.page.actions()).toEqual([]);
		const down = open(
			ServicesScreen,
			{ localServices: vi.fn(async () => Promise.reject(new Error('refused'))) },
			{ env: 'local' },
		);
		await vi.waitFor(() =>
			expect(down.blocks()[0]).toMatchObject({ k: 'banner', tone: 'r', t: expect.stringContaining('refused') }),
		);
		const reading = open(
			ServicesScreen,
			{ localServices: vi.fn(() => new Promise(() => undefined)) },
			{ env: 'local' },
		);
		expect(reading.blocks()).toEqual([]);
	});
});

describe('Run › Data › Queues and Shop › Messages', () => {
	it('flags a long wait and failed jobs, and says what the API refused', async () => {
		const q = (queue: string, waiting: number, failed: number) => ({
			queue,
			waiting,
			active: 0,
			delayed: 0,
			failed,
			completed: 1,
		});
		const s = open(JobsScreen, { opsJobs: once(ok({ queues: [q('mail', 11, 2), q('images', 1, 0)] })) });
		await vi.waitFor(() => expect(rows(s.blocks()[0]).length).toBe(2));
		expect(rows(s.blocks()[0]).map((r) => [r.cells[1]?.pill, r.cells[4]?.pill])).toEqual([
			['a', 'r'],
			[undefined, undefined],
		]);
		TestBed.tick();
		s.page.actions()[0]?.run();
		const refused = open(JobsScreen, { opsJobs: once({ state: 'error', message: 'No address.' }) });
		// View 103: the Queues card keeps the API's words and Check again, so the phone can read again too.
		await vi.waitFor(() =>
			expect(refused.blocks()[0]).toMatchObject({
				k: 'card',
				items: [{ k: 'note', t: 'No address.' }],
				buttons: [{ t: 'Check again', primary: true }],
			}),
		);
		expect(open(JobsScreen, { opsJobs: vi.fn(() => new Promise(() => undefined)) }).blocks()).toEqual([]);
	});

	it('counts each channel, chips each message’s result, and shows one figure when nothing was sent', async () => {
		const ch = (channel: string, failed: number) => ({
			channel,
			total: 3,
			failed,
			suppressed: 0,
			sent: 2,
			delivered: 1,
		});
		const m = (status: string) => ({ at: '2026-12-05T00:00:00Z', channel: 'email', template: 't', status });
		const s = open(MessagesScreen, {
			opsMessages: once(
				ok({
					channels: [ch('email', 0), ch('sms', 1)],
					recent: [m('sent'), m('delivered'), m('failed'), m('queued')],
				}),
			),
		});
		await vi.waitFor(() => expect(s.blocks().length).toBe(5));
		expect(
			s
				.blocks()
				.slice(0, 2)
				.map((b) => (b as { tone: string }).tone),
		).toEqual(['g', 'c']);
		expect(rows(s.blocks()[4]).map((r) => r.cells[3]?.pill)).toEqual(['g', 'g', 'r', 'c']);
		TestBed.tick();
		s.page.actions()[0]?.run();
		expect(s.page.note()).toMatch(/^Last 24 hours/);
		const quiet = open(MessagesScreen, { opsMessages: once(ok({ channels: [], recent: [] })) });
		await vi.waitFor(() => expect(quiet.blocks()[0]).toMatchObject({ k: 'stat', label: 'Messages', value: '0' }));
		const refused = open(MessagesScreen, { opsMessages: once({ state: 'error', message: 'Off.' }) });
		await vi.waitFor(() => expect(refused.blocks()[0]).toMatchObject({ k: 'banner', t: 'Off.' }));
		expect(open(MessagesScreen, { opsMessages: vi.fn(() => new Promise(() => undefined)) }).blocks()).toEqual([]);
	});
});

describe('Shop › Search engines', () => {
	const result = (over: object = {}) => ({
		origin: 'o',
		sitemap: 's',
		at: '2026-12-05T00:00:00Z',
		listed: 4,
		checked: 4,
		ok: 4,
		redirects: 0,
		notFound: 0,
		other: 0,
		failures: [],
		paths: ['/en/a', '/product/x'],
		note: '',
		...over,
	});
	const job = (lines: object[], status = 'done') => ({ id: 'j1', kind: 'seo', status, startedAt: 't', lines });
	const missing = (total: number, paths: object[], source = 'edge') => once({ total, paths, source });
	const path = (route: string, from: string[] = []) => ({ route, count: 2, from, lastAt: '2026-12-05T00:00:00Z' });

	it('shows a full pass in green, each failure in its tone, and the missing pages with their actions', async () => {
		const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
		const failing = result({
			ok: 1,
			redirects: 1,
			notFound: 1,
			other: 1,
			note: 'Capped.',
			failures: [
				{ path: '/a', status: 404 },
				{ path: '/b', status: 0 },
				{ path: '/c', status: 301 },
				{ path: '/d', status: 204 },
			],
		});
		const s = open(
			SeoScreen,
			{
				jobs: once([
					{ id: 'j1', kind: 'seo', startedAt: 't' },
					{ id: 'j0', kind: 'seo', startedAt: 's' },
					{ id: 'x', kind: 'deploy', startedAt: 'u' },
				]),
				job: once(job([{ event: { result: failing } }])),
				notFound: missing(2, [path('/en/a', ['google.com']), path('/old'), path('/product/:id')]),
				shopHealth: once({ stackPort: 8443 }),
			},
			{ env: 'local' },
		);
		await vi.waitFor(() => expect(card(s.blocks()[4]).chips?.length).toBe(5));
		expect(s.blocks()[0]).toMatchObject({ value: '1 / 4', tone: 'a' });
		expect(s.blocks()[1]).toMatchObject({ value: '2', tone: 'a' });
		expect(card(s.blocks()[4]).chips?.map((x) => x.tone)).toEqual(['g', 'a', 'r', 'r', 'm']);
		expect(card(s.blocks()[4]).items?.[0]).toEqual({ k: 'note', t: 'Capped.' });
		expect(rows(s.blocks()[4], 1).map((r) => [r.cells[1]?.t, r.cells[1]?.pill])).toEqual([
			['404', 'r'],
			['no answer', 'r'],
			['301', 'a'],
			['204', 'c'],
		]);
		const found = rows(s.blocks()[5]);
		expect(found.map((r) => [r.cells[2]?.t, r.cells[3]?.t, r.cells[3]?.pill, r.cells[5]?.t])).toEqual([
			['google.com', 'yes', 'r', 'Open page'],
			['—', 'no', undefined, 'Add redirect'],
			['—', '—', undefined, ''],
		]);
		found[0]?.cells[5]?.act?.();
		expect(opened).toHaveBeenCalled();
		opened.mockRestore();
		TestBed.tick();
		expect(s.page.actions()[0]).toMatchObject({ t: 'Check the sitemap', disabled: false });
		card(s.blocks()[5]).buttons?.[0]?.run();
		const clean = open(
			SeoScreen,
			{
				jobs: once([{ id: 'j1', kind: 'seo', startedAt: 't' }]),
				job: once(job([{ event: { result: result() } }])),
				notFound: missing(0, [], 'none'),
			},
			{ env: 'staging' },
		);
		await vi.waitFor(() => expect(clean.blocks()[0]).toMatchObject({ value: '4 / 4', tone: 'g' }));
		expect(card(clean.blocks()[4]).chips?.map((x) => x.tone)).toEqual(['g', 'c', 'c', 'c', 'm']);
		expect(card(clean.blocks()[4]).items).toEqual([]);
		await vi.waitFor(() => expect(card(clean.blocks()[5]).items?.length).toBe(4));
		const empty = open(SeoScreen, {
			jobs: once([{ id: 'j1', kind: 'seo', startedAt: 't' }]),
			job: once(job([{ event: { result: result({ checked: 0, ok: 0 }) } }])),
		});
		await vi.waitFor(() => expect(empty.blocks()[0]).toMatchObject({ value: '0 / 0', tone: 'c' }));
	});

	it('follows a running check, says nothing was checked yet, and words this computer or the site', async () => {
		const running = open(
			SeoScreen,
			{
				jobs: once([{ id: 'j1', kind: 'seo', startedAt: 't' }]),
				job: once(job([{ event: { progress: { checked: 3, total: 9 } } }], 'running')),
			},
			{ env: 'local' },
		);
		await vi.waitFor(() => expect(running.blocks()[0]).toMatchObject({ value: '3 / 9' }));
		TestBed.tick();
		expect(running.page.actions()[0]).toMatchObject({ t: 'Checking…', disabled: true });
		const early = open(SeoScreen, {
			jobs: once([{ id: 'j1', kind: 'seo', startedAt: 't' }]),
			job: once(job([], 'running')),
		});
		await vi.waitFor(() => expect(early.blocks()[0]).toMatchObject({ value: '0 / …' }));
		const never = open(SeoScreen, { jobs: once([]) }, { env: 'staging' });
		await vi.waitFor(() => expect(never.api['jobs']).toHaveBeenCalled());
		expect(never.blocks()[0]).toMatchObject({ value: '—' });
		expect(card(never.blocks()[4]).items?.[0]).toMatchObject({
			t: expect.stringContaining('the environment’s site'),
		});
		expect(card(never.blocks()[5]).items?.[0]).toMatchObject({ t: expect.stringContaining('A server’s own log') });
		const here = open(SeoScreen, { jobs: once([]) }, { env: 'local' });
		expect(card(here.blocks()[4]).items?.[0]).toMatchObject({
			t: expect.stringContaining('this computer’s stack'),
		});
		TestBed.tick();
		here.page.actions()[0]?.run();
		(here.c['message'] as { set(v: string): void }).set('Started.');
		expect(card(here.blocks()[4]).items?.[0]).toEqual({ k: 'note', t: 'Started.' });
	});
});

describe('Watch › APM', () => {
	const route = (r: string, p95: number | null, errorRate: number) => ({
		service: 'api',
		method: 'GET',
		route: r,
		count: 10,
		perMinute: 1,
		p50: 20,
		p95,
		p99: 900,
		errorRate,
		clientErrorRate: 0,
		buckets: [1, 0, 4],
	});
	const answer = {
		note: '',
		series: [
			[1, 120, 0.01],
			[2, null, 0],
		],
		services: [
			{ service: 'api', perMinute: 3, p50: 20, p95: 120, p99: 300, errorRate: 0.02, apdex: 0.8 },
			{ service: 'shop', perMinute: 1, p50: 10, p95: 40, p99: 60, errorRate: 0, apdex: null },
		],
		routes: [route('/a', 1500, 0.02), route('/b', null, 0), route('/c', 200, 0.005)],
	};

	it('draws the window chips, the two charts and the services and routes with their error chips', async () => {
		const s = open(ApmScreen, { requests: once(answer) });
		await vi.waitFor(() => expect(s.blocks().length).toBe(5));
		const windows = card(s.blocks()[0]);
		windows.chips?.[0]?.run?.();
		expect(windows.chips?.map((c) => c.tone)).toContain('c');
		expect(rows(s.blocks()[3]).map((r) => [r.cells[0]?.pill, r.cells[5]?.pill, r.cells[6]?.t])).toEqual([
			['a', 'r', '0.8'],
			[undefined, undefined, '—'],
		]);
		expect(rows(s.blocks()[4]).map((r) => r.cells[5]?.pill)).toEqual(['r', undefined, undefined]);
	});

	it('shows one route’s figures and spread, lets another be chosen, and words the empty and failing reads', async () => {
		const s = open(ApmScreen, { requests: once(answer) }, { inputs: { tab: 'endpoint' } });
		await vi.waitFor(() => expect(s.blocks().length).toBe(8));
		expect(
			s
				.blocks()
				.slice(1, 5)
				.map((b) => (b as { tone?: string }).tone),
		).toEqual([undefined, undefined, 'a', 'r']);
		const chips = (card(s.blocks()[7]).items?.[0] as { chips: { tone: string; run: () => void }[] }).chips;
		expect(chips.map((c) => c.tone)).toEqual(['c', 'm', 'm']);
		chips[1]?.run();
		await vi.waitFor(() => expect(s.blocks()[3]).toMatchObject({ tone: 'c' }));
		expect(s.blocks()[4]).toMatchObject({ tone: 'g' });
		chips[2]?.run();
		expect(s.blocks()[4]).toMatchObject({ tone: 'c' });
		const none = open(ApmScreen, { requests: once({ ...answer, routes: [] }) }, { inputs: { tab: 'endpoint' } });
		await vi.waitFor(() => expect(none.blocks().length).toBe(2));
		const quiet = open(ApmScreen, { requests: once({ ...answer, note: 'No log yet.' }) });
		await vi.waitFor(() => expect(quiet.blocks()[1]).toMatchObject({ k: 'banner', tone: 'a' }));
		const down = open(ApmScreen, { requests: vi.fn(async () => Promise.reject(new Error('x'))) });
		await vi.waitFor(() => expect(down.blocks()[1]).toMatchObject({ k: 'banner', tone: 'r' }));
		expect(open(ApmScreen, { requests: vi.fn(() => new Promise(() => undefined)) }).blocks().length).toBe(1);
	});
});

describe('small kit pieces of the screens', () => {
	it('lists a trouble’s steps without their code marks, and nothing without a trouble', () => {
		const t = open(TroubleSteps, {}, { inputs: { trouble: 'disk' } });
		const items = card(t.blocks()[0]).items?.[0] as { items: string[] };
		expect(items.items.every((x) => !x.includes('`'))).toBe(true);
		expect(open(TroubleSteps, {}).blocks()).toEqual([]);
	});

	it('opens the SSH list’s change from its empty state', () => {
		const s = open(SshList, {});
		const empty = card(s.blocks()[0]).empty;
		empty?.act?.run();
		expect((s.c['editing'] as () => boolean)()).toBe(true);
		const people = open(SshList, {}, { project: { id: 'proj_1', sshEmails: ['a@b.test'] } });
		expect(card(people.blocks()[0]).chips).toEqual([{ t: 'a@b.test' }]);
	});

	it('shows a planned tab’s banner alone when it has nothing more to say', () => {
		const p = open(PlannedScreen, {}, { inputs: { info: { captions: {}, part: null, partStates: null } } });
		expect(p.blocks().map((b) => b.k)).toEqual(['banner']);
	});

	it('follows a product screen’s creating tab as its jobs', () => {
		const p = open(
			ProductScreen,
			{ productScreens: once({}) },
			{ inputs: { screen: 'droplets', tab: 'creating' } },
		);
		expect((p.c['kind'] as () => string)()).toBe('jobs');
	});

	it('gives the shop and admin parts the Angular logo', () => {
		expect(['saha-textile-storefront', 'admin', 'shop-1'].map(serviceLogo)).toEqual([
			'logos/angular-icon',
			'logos/angular-icon',
			'logos/angular-icon',
		]);
	});
});

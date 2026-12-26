import { type Type, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { describe, expect, it, vi } from 'vitest';

import { LocalGate } from './local-parts';
import {
	DeployScreen,
	HealthScreen,
	InfraScreen,
	ServerScreen,
	TailScreen,
	readLogLine,
	stageLane,
} from './local-screens';
import { ServerStateScreen } from './server-state';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';

import type { KitBlock, KitButton, KitItem, KitRow } from '../kit/blocks';
import type { Job, JobLine } from '@saha-textile/release-console-contracts';

type Answers = Record<string, unknown>;
type Card = Extract<KitBlock, { k: 'card' }>;
type Table = Extract<KitItem, { k: 'table' }>;

interface Options {
	inputs?: Record<string, unknown>;
	/** The repository the context answers with (a GitLab one by default, so no branches are read). */
	repo?: unknown;
	environments?: unknown[];
	projectId?: string | null;
	repoId?: string | null;
	env?: string;
	phone?: boolean;
	/** The address's query (Fleet's Logs buttons name a container). */
	route?: Record<string, string>;
}

/** Builds one local screen against answers for the console API's calls it makes. */
function make<T>(type: Type<T>, answers: Answers, options: Options = {}) {
	const api = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
		get: (target, key: string) => {
			target[key] ??= vi.fn(async () => {
				const answer = answers[key];
				return typeof answer === 'function' ? (answer as () => unknown)() : answer;
			});
			return target[key];
		},
	});
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate: vi.fn(async () => true) } },
			...(options.route
				? [
						{
							provide: ActivatedRoute,
							useValue: { snapshot: { queryParamMap: convertToParamMap(options.route) } },
						},
					]
				: []),
			PageAction,
			{
				provide: ConsoleContext,
				useValue: {
					projectId: () => (options.projectId === undefined ? 'proj_1' : options.projectId),
					repoId: () => (options.repoId === undefined ? 'shop' : options.repoId),
					repo: () =>
						options.repo ?? { sourceCode: { vendor: 'gitlab', repository: 'own/shop' }, environments: [] },
					environments: () => options.environments ?? [],
				},
			},
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	TestBed.inject(Viewport).phone.set(!!options.phone);
	TestBed.inject(ConsoleState).setEnvironment(options.env ?? 'local');
	const fixture = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(options.inputs ?? {})) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	return { c: fixture.componentInstance as unknown as Record<string, unknown>, api, fixture };
}
const call = <R>(c: Record<string, unknown>, name: string, ...args: unknown[]) =>
	(c[name] as (...a: unknown[]) => R).apply(c, args);
const read = <R>(c: Record<string, unknown>, name: string) => (c[name] as () => R)();
const blocks = (c: Record<string, unknown>, name = 'blocks') => read<KitBlock[]>(c, name);
const cards = (c: Record<string, unknown>, name = 'blocks') => blocks(c, name).filter((b): b is Card => b.k === 'card');
const tableOf = (card: Card | undefined) => card?.items?.find((i): i is Table => i.k === 'table');
const container = (name: string, state: string, status: string) => ({ name, state, status, image: 'img:1', ports: [] });
const stat = (name: string, over: Record<string, unknown> = {}) => ({
	name,
	cpuPercent: 12.5,
	memoryBytes: 2048,
	memoryLimitBytes: 4096,
	netRxBytes: 0,
	netTxBytes: 0,
	blockReadBytes: 0,
	blockWriteBytes: 0,
	pids: 3,
	...over,
});

describe('log lines', () => {
	it('reads debug and warning levels, and an edge request line without its method or time', () => {
		expect(readLogLine('2026-11-20T07:01:02Z {"level":"debug","msg":"tick"}').level).toBe('dim');
		expect(readLogLine('2026-11-20T07:01:02Z {"severity":"WARNING","message":"slow"}').level).toBe('warn');
		const notFound = readLogLine('2026-11-20T07:01:03Z {"uri":"/x","status":404}');
		expect(notFound).toMatchObject({ level: 'warn', message: ' /x → 404 · s' });
		expect(readLogLine('2026-11-20T07:01:03Z {"method":"GET","uri":"/x","status":200}').level).toBe('');
		expect(readLogLine('restarting')).toMatchObject({ time: '', message: 'restarting', level: '' });
	});
});

describe('the pipeline lane', () => {
	const ev = (seq: number, event: Record<string, unknown>): JobLine => ({ seq, stream: 'out', text: '', event });
	it('marks a stage left half-way as running while the run runs, and stopped after', () => {
		const lines = [ev(1, { stage: 'checks', status: 'started' })];
		const running = stageLane({ status: 'running' } as Job, lines, {});
		expect(running.find((s) => s.stage === 'checks')).toMatchObject({ cls: 'run', time: 'running…' });
		const stopped = stageLane({ status: 'stopped' } as Job, lines, {});
		expect(stopped.find((s) => s.stage === 'checks')).toMatchObject({ cls: 'red', time: 'stopped' });
	});
});

describe('the gate in front of this Mac’s screens', () => {
	it('lets an environment it does not know through, and words a helper that does not answer', async () => {
		const { c } = make(LocalGate, { helper: { reachable: false, message: 'Port 4419 is closed.' } });
		expect(read(c, 'onThisComputer')).toBe(true);
		expect(read<KitBlock[]>(c, 'helperDown')[0]).toMatchObject({ k: 'banner', tone: 'a' });
		await vi.waitFor(() =>
			expect((read<KitBlock[]>(c, 'helperDown')[0] as { t: string }).t).toContain('Port 4419 is closed.'),
		);
		expect((c['elsewhere'] as KitBlock[])[0]).toMatchObject({ tone: 'a' });
		expect((c['apiDown'] as KitBlock[])[0]).toMatchObject({ tone: 'r' });
	});
});

describe('Run › Server (this Mac)', () => {
	const mac = {
		cpu: { used: 26 },
		cpus: 16,
		load: { one: 5.22, five: 6.35, fifteen: 5.64 },
		memory: { used: 1, total: 4, compressed: 1, wired: 1 },
		swapUsed: 0,
		disk: { used: 1, total: 2, free: 1 },
	};
	const series = [
		{
			name: 'cpu',
			points: [
				[Date.UTC(2026, 11, 5, 4), 12.5],
				[Date.UTC(2026, 11, 5, 5), 96],
			],
		},
		{ name: 'mem_used', points: [[1, 2048]] },
		{ name: 'net_rx_rate', points: [[1, 100]] },
	];

	it('names each chart’s icon, draws the history it read, and sums container figures with gaps', async () => {
		const { c, api } = make(ServerScreen, {
			mac,
			docker: { reachable: true, version: '29', cpus: 16, memoryTotal: 4, containers: [], stats: [] },
			history: series,
		});
		expect(call(c, 'chartIcon', 'CPU')).toBe('tabler/cpu');
		expect(call(c, 'chartIcon', 'Memory')).toBe('tabler/device-sd-card');
		expect(call(c, 'chartIcon', 'Network out')).toBe('tabler/upload');
		expect(call(c, 'chartIcon', 'Network in')).toBe('tabler/download');
		await vi.waitFor(() => expect(read<Array<{ values: number[] }>>(c, 'charts')[0]?.values).toEqual([12.5, 96]));
		expect(read<Array<{ tone: string; colour: string }>>(c, 'charts')[0]).toMatchObject({
			tone: 'r',
			colour: '#ff4f6d',
		});
		expect(call(c, 'sum', [{ memoryBytes: 5 }, { cpuPercent: 3 }], 'memoryBytes')).toBe(5);
		(c['minutes'] as WritableSignal<number>).set(1440);
		await vi.waitFor(() => expect(api['history']).toHaveBeenCalledWith('mac', expect.any(Array), 1440));
	});

	it('draws the frame: load and memory beside the rings, Docker beside the history, then a chart per figure', async () => {
		const { c } = make(ServerScreen, {
			mac,
			docker: {
				reachable: true,
				version: '29.10.1',
				cpus: 16,
				memoryTotal: 4,
				containers: [container('saha-textile-api', 'running', 'Up')],
				stats: [stat('saha-textile-api')],
			},
			history: series,
		});
		expect(read(c, 'loadBlocks')).toEqual([]);
		await vi.waitFor(() => expect(read<KitBlock[]>(c, 'loadBlocks')).toHaveLength(1));
		const load = read<Card[]>(c, 'loadBlocks')[0];
		expect(load?.items?.[0]).toMatchObject({ k: 'kv' });
		expect((load?.items?.[0] as { pairs: string[][] }).pairs[0]).toEqual([
			'Load (1, 5, 15 min)',
			'5.22 · 6.35 · 5.64',
		]);
		expect([read(c, 'memPct'), read(c, 'diskPct')]).toEqual([25, 50]);
		await vi.waitFor(() => expect(cards(c)).toHaveLength(5));
		const [docker, history, cpu, memory, netIn] = cards(c);
		expect((docker?.items?.[0] as { pairs: string[][] }).pairs[2]).toEqual([
			'Saha Textile containers',
			'1 running of 1',
		]);
		expect(history?.chips?.map((x) => [x.t, x.tone])).toEqual([
			['15 min', 'm'],
			['1 hour', 'c'],
			['24 hours', 'm'],
			['7 days', 'm'],
		]);
		expect(history?.items?.map((i) => i.k)).toEqual(['stat', 'stat', 'stat', 'stat']);
		history?.chips?.[0]?.run?.();
		expect((c['minutes'] as WritableSignal<number>)()).toBe(15);
		expect([cpu?.title, memory?.title, netIn?.title]).toEqual(['CPU', 'Memory', 'Network in']);
		expect(cpu?.items?.[0]).toMatchObject({ k: 'chart', max: 100 });
		expect((cpu?.items?.[0] as { from: string }).from).toMatch(/5 Dec/);
		expect(memory?.items?.[0]).toMatchObject({ max: 4 });
		expect((netIn?.items?.[0] as { max: number }).max).toBeCloseTo(115);
	});

	it('says the history fills when it has none, reads Docker, and moves the window chips into the card on the phone', async () => {
		const { c } = make(
			ServerScreen,
			{
				mac: { ...mac, load: null, cpus: null, disk: null },
				docker: () => new Promise(() => undefined),
				history: [],
			},
			{ phone: true },
		);
		expect(read(c, 'diskPct')).toBe(0);
		const [docker, history] = cards(c);
		expect(docker?.items).toEqual([{ k: 'note', t: 'Reading Docker…' }]);
		expect(history?.chips).toEqual([]);
		expect(history?.items?.map((i) => i.k)).toEqual(['chips', 'note']);
		await vi.waitFor(() => expect(read<KitBlock[]>(c, 'loadBlocks')).toHaveLength(1));
		const pairs = (read<Card[]>(c, 'loadBlocks')[0]?.items?.[0] as { pairs: string[][] }).pairs;
		expect(pairs[0]?.[1]).toBe('—');
		expect(pairs[1]?.[1]).toBe('—');
		expect(pairs[5]?.[1]).toBe('— of —');
	});

	it('words a Docker that does not run, and a Mac that cannot be read', async () => {
		const down = make(ServerScreen, {
			mac,
			docker: { reachable: false, version: '', cpus: null, memoryTotal: null, containers: [], stats: [] },
			history: [],
		});
		await vi.waitFor(() =>
			expect((cards(down.c)[0]?.items?.[0] as { pairs: string[][] }).pairs[0]).toEqual(['Docker', 'not running']),
		);
		expect((cards(down.c)[0]?.items?.[0] as { pairs: string[][] }).pairs[1]?.[1]).toContain('— CPUs');
		const failed = make(ServerScreen, {
			mac: () => Promise.reject(new Error('The helper could not read this Mac.')),
			docker: null,
			history: [],
		});
		await vi.waitFor(() =>
			expect(read<KitBlock[]>(failed.c, 'failed')[0]).toMatchObject({ t: 'The helper could not read this Mac.' }),
		);
	});
});

describe('Run › Infrastructure (this Mac)', () => {
	const at = (t: string, rx: number) => ({
		at: t,
		reachable: true,
		version: '29',
		cpus: 1,
		memoryTotal: 1,
		containers: [
			container('saha-textile-api', 'running', 'Up (healthy)'),
			container('saha-textile-mongo', 'running', 'Up (unhealthy)'),
			container('saha-textile-edge', 'created', 'Created'),
		],
		stats: [
			stat('saha-textile-api', { netRxBytes: rx }),
			stat('saha-textile-mongo', { cpuPercent: null, pids: null }),
		],
	});

	it('draws the honeycomb, the table and its note, and opens a container’s last hour', async () => {
		const readings = [at('2026-12-05T03:00:00Z', 0), at('2026-12-05T03:00:05Z', 5000)];
		const { c, fixture } = make(InfraScreen, {
			docker: () => readings.shift() ?? at('2026-12-05T03:00:10Z', 5000),
			history: [
				{ name: 'cpu', points: [[Date.UTC(2026, 11, 5, 3), 4]] },
				{ name: 'mem', points: [[1, 2048]] },
			],
		});
		expect(read(c, 'blocks')).toEqual([]);
		expect(read(c, 'rates')).toEqual(new Map());
		await vi.waitFor(() => expect(cards(c)).toHaveLength(1));
		const card = cards(c)[0];
		expect(card?.title).toMatch(/^Containers on this Mac · read .* · every 5 s$/);
		const hex = card?.items?.[0] as { groups: Array<{ cells: Array<{ label: string; value: number }> }> };
		expect(hex.groups[0]?.cells.map((x) => [x.label, x.value])).toEqual([
			['api', 13],
			['mongo', 0],
			['edge', 0],
		]);
		expect(hex.groups[0]?.cells[2]).toMatchObject({ title: 'saha-textile-edge · CPU 0% · memory —' });
		const table = tableOf(card) as Table;
		expect(table.rows.map((r) => r.cells[0])).toEqual([
			{ t: 'saha-textile-api img:1', pill: 'g' },
			{ t: 'saha-textile-mongo img:1', pill: 'r' },
			{ t: 'saha-textile-edge img:1', pill: 'r' },
		]);
		expect(table.rows[2]?.cells[3]?.t).toBe('—');
		expect(table.rows[1]?.cells.map((x) => x.t).slice(2)).toEqual(['—', '2.0 KB', '— · —', '— · —', '—']);
		// A second reading gives the rates.
		await vi.waitFor(async () => {
			await (c['docker'] as { refetch(): Promise<unknown> }).refetch();
			fixture.detectChanges();
			expect((tableOf(cards(c)[0]) as Table).rows[0]?.cells[4]?.t).toBe('1000 B/s · 0 B/s');
		});
		table.open?.(table.rows[0] as KitRow);
		expect((c['open'] as WritableSignal<string | null>)()).toBe('saha-textile-api');
		await vi.waitFor(() => expect(cards(c)).toHaveLength(5));
		await vi.waitFor(() => expect(cards(c)[1]?.chips?.[0]?.t).toBe('now 4%'));
		const [, cpu, mem, net, disk] = cards(c);
		expect(cpu?.title).toBe('api · CPU % · last hour');
		expect(cpu?.items?.[0]).toMatchObject({ k: 'chart', max: 100 });
		expect(mem?.chips?.[0]?.t).toBe('now 2.0 KB');
		expect((mem?.items?.[0] as { max: number }).max).toBeCloseTo(2048 * 1.15);
		expect(net?.chips?.[0]?.t).toBe('now —');
		expect(net?.items?.[0]).toMatchObject({ k: 'note' });
		expect(disk?.title).toBe('api · Disk write · last hour');
		expect((tableOf(cards(c)[0]) as Table).rows[0]?.sel).toBe(true);
		call(c, 'toggle', 'saha-textile-api');
		expect((c['open'] as WritableSignal<string | null>)()).toBeNull();
	});

	it('writes no CPU when the open container has no history yet, and says when Docker cannot be read', async () => {
		const { c } = make(InfraScreen, { docker: at('2026-12-05T03:00:00Z', 0), history: [] });
		await vi.waitFor(() => expect(cards(c)).toHaveLength(1));
		call(c, 'toggle', 'saha-textile-mongo');
		await vi.waitFor(() => expect(cards(c)[1]?.chips?.[0]?.t).toBe('now —'));
		expect(call(c, 'series', 'cpu')).toEqual([]);
		const failed = make(InfraScreen, { docker: () => Promise.reject(new Error('Docker is not running.')) });
		await vi.waitFor(() => expect(blocks(failed.c)[0]).toMatchObject({ k: 'banner', t: 'Docker is not running.' }));
	});
});

describe('Run › Logs', () => {
	const lines = [
		'2026-11-20T07:01:02Z {"level":"error","message":"Payment failed","context":"Orders","requestId":"0123456789abcdef0123456789abcdef"}',
		'2026-11-20T07:01:03Z {"level":"warn","message":"Slow order","context":"Orders"}',
		'2026-11-20T07:01:04Z {"level":"info","message":"Hello","context":"Shop"}',
	];
	it('opens the first container when none is an API, and filters by errors, words and request', async () => {
		const { c, api } = make(
			TailScreen,
			{ docker: { containers: [container('saha-textile-stack-mongo', 'running', 'Up')] }, logs: { lines } },
			{ inputs: { mode: 'errors' } },
		);
		expect(read<unknown[]>(c, 'lines')).toEqual([]);
		await vi.waitFor(() => expect((c['container'] as WritableSignal<string>)()).toBe('saha-textile-stack-mongo'));
		await vi.waitFor(() => expect(read<unknown[]>(c, 'lines')).toHaveLength(3));
		expect(read<unknown[]>(c, 'shown')).toHaveLength(2);
		(c['find'] as WritableSignal<string>).set('payment');
		expect(read<unknown[]>(c, 'shown')).toHaveLength(1);
		(c['find'] as WritableSignal<string>).set('');
		(c['request'] as WritableSignal<string>).set('0123456789abcdef0123456789abcdef');
		expect(read<unknown[]>(c, 'shown')).toHaveLength(1);
		expect(api['logs']).toHaveBeenCalledWith('saha-textile-stack-mongo', 300, '');
		expect(call(c, 'short', 'saha-textile-stack-mongo')).toBe('stack-mongo');
	});

	it('opens the container the address names, from Fleet’s Logs buttons, when it runs', async () => {
		const docker = {
			containers: [
				container('saha-textile-stack-api', 'running', 'Up'),
				container('saha-textile-stack-mongo', 'running', 'Up'),
			],
		};
		const named = make(
			TailScreen,
			{ docker, logs: { lines } },
			{ route: { container: 'saha-textile-stack-mongo' } },
		);
		await vi.waitFor(() =>
			expect((named.c['container'] as WritableSignal<string>)()).toBe('saha-textile-stack-mongo'),
		);
		const gone = make(TailScreen, { docker, logs: { lines } }, { route: { container: 'saha-textile-gone' } });
		await vi.waitFor(() =>
			expect((gone.c['container'] as WritableSignal<string>)()).toBe('saha-textile-stack-api'),
		);
	});

	it('reads once without following in another mode, and opens the API container first', async () => {
		const { c } = make(
			TailScreen,
			{
				docker: {
					containers: [
						container('saha-textile-stack-mongo', 'running', 'Up'),
						container('saha-textile-stack-api', 'running', 'Up'),
					],
				},
				logs: { lines },
			},
			{ inputs: { mode: 'request' } },
		);
		await vi.waitFor(() => expect((c['container'] as WritableSignal<string>)()).toBe('saha-textile-stack-api'));
		await vi.waitFor(() => expect(read<unknown[]>(c, 'shown')).toHaveLength(3));
	});
});

describe('Watch › Health (this Mac)', () => {
	const ok = { status: 200, body: { status: 'ok' } };
	it('sends Docker trouble when Docker does not answer', async () => {
		const { c } = make(HealthScreen, { docker: { reachable: false, containers: [] }, shopHealth: null });
		await vi.waitFor(() => expect(read(c, 'trouble')).toBe('docker'));
	});

	it('says the stack is down when it has no containers, one has stopped, or its API answers badly', async () => {
		const empty = make(HealthScreen, {
			docker: { reachable: true, version: '27', containers: [] },
			shopHealth: null,
		});
		await vi.waitFor(() => expect(read(empty.c, 'trouble')).toBe('stack-down'));
		const stopped = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [container('saha-textile-stack-api', 'exited', 'Exited (1)')],
			},
			shopHealth: null,
		});
		await vi.waitFor(() => expect(read(stopped.c, 'trouble')).toBe('stack-down'));
		const failing = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [container('saha-textile-stack-api', 'running', 'Up')],
			},
			shopHealth: { dev: null, stack: { status: 500, body: 'down' }, stackPort: 4000 },
		});
		await vi.waitFor(() => expect(read(failing.c, 'trouble')).toBe('stack-down'));
		const noAnswer = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [container('saha-textile-stack-api', 'running', 'Up')],
			},
			shopHealth: { dev: null, stack: null, stackPort: 4000 },
		});
		await vi.waitFor(() => expect(read(noAnswer.c, 'trouble')).toBe('stack-down'));
		const noStatus = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [container('saha-textile-stack-api', 'running', 'Up')],
			},
			shopHealth: { dev: null, stack: { body: {} }, stackPort: 4000 },
		});
		await vi.waitFor(() => expect(read(noStatus.c, 'trouble')).toBe('stack-down'));
		expect(read<Array<{ state: string }>>(noStatus.c, 'tiles').map((t) => t.state)).toContain('not running');
		const healthy = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [container('saha-textile-stack-api', 'running', 'Up')],
			},
			shopHealth: { dev: ok, stack: ok, stackPort: 4000 },
		});
		await vi.waitFor(() => expect(read<unknown[]>(healthy.c, 'tiles').length).toBeGreaterThan(2));
		expect(read(healthy.c, 'trouble')).toBeNull();
	});

	it('colours each container and API tile by what it says', async () => {
		const { c } = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [
					container('saha-textile-stack-api', 'running', 'Up (healthy)'),
					container('saha-textile-stack-mongo', 'running', 'Up (unhealthy)'),
					container('saha-textile-stack-redis', 'running', 'Up (health: starting)'),
					container('saha-textile-stack-meili', 'exited', 'Exited'),
				],
			},
			shopHealth: { dev: { status: 200, body: { status: 'degraded' } }, stack: { body: null }, stackPort: 4000 },
		});
		const quiet = make(HealthScreen, {
			docker: { reachable: true, version: '27', containers: [] },
			shopHealth: { dev: { status: 200, body: {} }, stack: null, stackPort: 4000 },
		});
		await vi.waitFor(() => expect(read<Array<{ state: string }>>(quiet.c, 'tiles')[1]?.state).toBe('ok'));
		await vi.waitFor(() => expect(read<unknown[]>(c, 'tiles')).toHaveLength(7));
		const tiles = read<Array<{ name: string; state: string; cls: string }>>(c, 'tiles');
		expect(tiles.map((t) => t.cls)).toEqual(['g', 'g', 'r', 'a', 'r', 'a', 'r']);
		expect(tiles[1]?.name).toBe('stack-api');
		expect(tiles[6]?.state).toBe('answered undefined');
	});

	it('draws the frame’s card: a figure per part, the legend and what to do; rows on the phone', async () => {
		const answers = {
			docker: { reachable: false, version: '', containers: [] },
			shopHealth: { dev: ok, stack: ok, stackPort: 4000 },
		};
		const desk = make(HealthScreen, answers);
		expect(blocks(desk.c)).toEqual([]);
		await vi.waitFor(() => expect(cards(desk.c)).toHaveLength(1));
		const items = cards(desk.c)[0]?.items ?? [];
		expect(items[0]).toEqual({ k: 'stat', label: 'not running', value: 'Docker', tone: 'r' });
		expect(items.map((i) => i.k)).toEqual(['stat', 'stat', 'stat', 'note', 'list']);
		const phone = make(
			HealthScreen,
			{ ...answers, docker: { reachable: true, version: '27', containers: [] } },
			{
				phone: true,
			},
		);
		await vi.waitFor(() => expect(cards(phone.c)).toHaveLength(1));
		const rows = (tableOf(cards(phone.c)[0]) as Table).rows;
		expect(rows[0]?.cells).toEqual([{ t: 'Docker' }, { t: 'running · 27', pill: 'g' }]);
		const healthy = make(HealthScreen, {
			docker: {
				reachable: true,
				version: '27',
				containers: [container('saha-textile-stack-api', 'running', 'Up')],
			},
			shopHealth: { dev: ok, stack: ok, stackPort: 4000 },
		});
		await vi.waitFor(() =>
			expect(
				cards(healthy.c)[0]
					?.items?.map((i) => i.k)
					.at(-1),
			).toBe('note'),
		);
	});
});

describe('Run › Live deploy (this computer)', () => {
	const ev = (seq: number, event: Record<string, unknown>, stream: 'out' | 'err' = 'out'): JobLine => ({
		seq,
		stream,
		text: `line ${seq}`,
		event,
	});
	const job = (lines: JobLine[], over: Partial<Job> = {}): Job =>
		({
			id: 'j1',
			kind: 'pipeline',
			label: 'Local pipeline (only checks)',
			status: 'running',
			startedAt: '2026-11-20T10:00:00Z',
			lines,
			...over,
		}) as Job;

	it('adds only a running job’s new lines, reads its plan from its label, and words its events', async () => {
		const first = job([ev(1, { stage: 'checks', status: 'started', time: '2026-11-20T10:00:01Z' })]);
		const second = job([
			ev(1, { stage: 'checks', status: 'started' }),
			ev(2, { step: 'Lint', time: '2026-11-20T10:00:02Z' }),
			ev(3, { note: 'halfway' }, 'err'),
		]);
		const third = job([]);
		const answers = [first, second, third];
		const { c } = make(DeployScreen, {
			jobs: [{ id: 'j1', status: 'running' }],
			job: () => answers.shift() ?? third,
			helper: { reachable: true, devServers: { storefront: true, admin: false } },
			docker: null,
			shopHealth: null,
		});
		await vi.waitFor(() => expect(read<unknown[]>(c, 'events')).toHaveLength(3));
		expect(read<Array<{ text: string }>>(c, 'events').map((e) => e.text)).toEqual(['started', 'Lint', 'halfway']);
		expect(read(c, 'busyServers')).toBe('storefront');
		expect(read<Array<{ cls: string }>>(c, 'laneView').filter((s) => s.cls !== 'skip')).toHaveLength(1);
		expect(read(c, 'progress')).toBe(0);
		expect(read(c, 'releaseTone')).toBe('v');
		expect(read(c, 'titleTone')).toBe('c');
		expect(read(c, 'releaseLines')).toEqual(['0%', 'Local pipeline (only checks)', 'RUNNING']);
		const log = cards(c, 'systemsBlocks')[0]?.items?.[1] as { text: string };
		expect(log.text.split('\n')).toEqual(['15:30:01 checks started', '15:30:02 Lint', 'halfway']);
		expect(read<JobLine[]>(c, 'output').map((l) => l.seq)).toEqual([1, 2]);
		(c['raw'] as WritableSignal<boolean>).set(true);
		expect(read<JobLine[]>(c, 'output')).toHaveLength(3);
	});

	it('words finished stages with their reason and time, and colours a passed and a failed run', async () => {
		const passed = make(DeployScreen, {
			jobs: [{ id: 'j2', status: 'passed' }],
			job: job(
				[
					ev(1, { stage: 'proof', status: 'passed', seconds: 61.4 }),
					ev(2, { stage: 'checks', status: 'failed', reason: 'lint' }),
				],
				{ id: 'j2', status: 'passed', label: 'Local pipeline (from proof)' },
			),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		await vi.waitFor(() => expect(read<unknown[]>(passed.c, 'events')).toHaveLength(2));
		expect(read<Array<{ text: string; level: string }>>(passed.c, 'events')).toEqual([
			expect.objectContaining({ text: 'passed in 61s', level: 'ok' }),
			expect.objectContaining({ text: 'failed · lint', level: 'err' }),
		]);
		// The run's colour comes with the list of runs, a read of its own that can answer after the run's events.
		await vi.waitFor(() => expect(read(passed.c, 'releaseTone')).toBe('g'));
		expect(read(passed.c, 'titleTone')).toBe('g');
		const failed = make(DeployScreen, {
			jobs: [{ id: 'j3', status: 'failed' }],
			job: job([], { id: 'j3', status: 'failed', kind: 'stack', label: 'Start the stack' }),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		await vi.waitFor(() => expect(read(failed.c, 'releaseTone')).toBe('r'));
		expect(
			call(failed.c, 'failedTrouble', job([{ seq: 1, stream: 'out', text: 'no space left', event: null }])),
		).toBe('disk');
		expect(call(failed.c, 'failedTrouble', job([]))).toBe('run-failed');
		const stopped = make(DeployScreen, {
			jobs: [{ id: 'j4', status: 'stopped' }],
			job: job([], { id: 'j4', status: 'stopped' }),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		await vi.waitFor(() => expect(read(stopped.c, 'title')).toBe('Stopped'));
		expect(read(stopped.c, 'titleTone')).toBe('m');
	});

	it('is ready with no run: the ring empty, its state muted, the lane waiting with its times', async () => {
		const { c } = make(DeployScreen, { jobs: [], helper: null, docker: null, shopHealth: null });
		await vi.waitFor(() => expect(read(c, 'title')).toBe('Ready'));
		expect([read(c, 'runLabel'), read(c, 'titleTone'), read(c, 'releaseTone')]).toEqual(['no run yet', 'm', 'v']);
		const lines = (cards(c, 'phonePipeline')[0]?.items?.[0] as { items: string[] }).items;
		expect(lines[0]).toBe('Checks (lint, tests, builds) not in this run');
		expect(lines[1]).toBe('Production proof (made-up keys)');
		expect((cards(c, 'systemsBlocks')[0]?.items?.[1] as { text: string }).text).toBe(
			'— Events of the run appear here.',
		);
	});
});

describe('Run › Live deploy: systems and actions', () => {
	const job = (over: Partial<Job> = {}): Job =>
		({
			id: 'j1',
			kind: 'pipeline',
			label: 'Local pipeline',
			status: 'running',
			startedAt: '',
			lines: [],
			...over,
		}) as Job;
	const stack = (state: string) => ({ name: 'saha-textile-stack-api', state, status: 'Up', image: '', ports: [] });

	it('words each system: helper, Docker, the stack, both shop APIs and busy dev servers', async () => {
		const { c } = make(DeployScreen, {
			jobs: [],
			helper: { reachable: true, devServers: { storefront: true } },
			docker: { reachable: true, version: '27', containers: [stack('running')] },
			shopHealth: {
				dev: { status: 503, body: 'down' },
				stack: { status: 200, body: { status: 'degraded' } },
				stackPort: 4000,
			},
		});
		await vi.waitFor(() => expect(read<unknown[]>(c, 'systems')[0]).toEqual(['Mac helper', 'answering', 'ok']));
		await vi.waitFor(() => expect(read<string[][]>(c, 'systems').map((r) => r[2])).toContain('amber'));
		const rows = read<string[][]>(c, 'systems');
		expect(rows.find((r) => r[0] === 'Stack containers')).toEqual(['Stack containers', '1 running of 1', 'ok']);
		expect(rows.find((r) => r[0] === 'Dev servers')?.[2]).toBe('amber');
		expect(rows.map((r) => r[1])).toEqual(expect.arrayContaining(['answered 503', 'degraded']));
		expect((cards(c, 'systemsBlocks')[0]?.items?.[0] as { pairs: string[][] }).pairs[0]).toEqual([
			'Mac helper',
			'answering',
		]);
		expect(read(c, 'checksBlocked')).toBe(false);
		(c['plan'] as WritableSignal<object>).set({ only: 'checks' });
		expect(read(c, 'checksBlocked')).toBe(true);
		(c['plan'] as WritableSignal<object>).set({});
		expect(read(c, 'checksBlocked')).toBe(true);
		const quiet = make(DeployScreen, {
			jobs: [],
			helper: { reachable: false, devServers: {} },
			docker: { reachable: true, version: '27', containers: [stack('exited')] },
			shopHealth: { dev: { body: {} }, stack: { status: 200, body: {} }, stackPort: 4000 },
		});
		await vi.waitFor(() => expect(read<string[][]>(quiet.c, 'systems')[0]?.[1]).toBe('not answering'));
		await vi.waitFor(() => expect(read<string[][]>(quiet.c, 'systems').map((r) => r[1])).toContain('ok'));
		const quietRows = read<string[][]>(quiet.c, 'systems');
		expect(quietRows.find((r) => r[0] === 'Stack containers')?.[2]).toBe('amber');
		expect(quietRows.find((r) => r[0] === 'Dev servers')).toEqual(['Dev servers', 'none running', 'ok']);
		(quiet.c['plan'] as WritableSignal<object>).set({ only: 'nowhere' });
		expect(read(quiet.c, 'progress')).toBe(0);
	});

	it('picks up the first lines of a job that started with none', async () => {
		const answers = [job(), job({ lines: [{ seq: 1, stream: 'out', text: 'x', event: { note: 'first' } }] })];
		const { c } = make(DeployScreen, {
			jobs: [{ id: 'j1', status: 'running' }],
			job: () => answers.shift() ?? job(),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		// The job is read again every two seconds.
		await vi.waitFor(() => expect(read<unknown[]>(c, 'events')).toHaveLength(1), { timeout: 5000 });
	});

	it('starts the pipeline with the PIN and a chosen branch, runs stack actions and stops the open job', async () => {
		const { c, api } = make(DeployScreen, {
			jobs: [{ id: 'j1', status: 'running' }],
			job: job(),
			runLocal: job({ id: 'j9', label: 'Local pipeline', status: 'running' }),
			stopJob: job({ status: 'stopping' }),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		(c['pin'] as WritableSignal<string>).set('123456');
		(c['chosenBranch'] as WritableSignal<string>).set('feature');
		const submit = { preventDefault: vi.fn() };
		await call(c, 'start', submit);
		expect(submit.preventDefault).toHaveBeenCalled();
		expect(api['runLocal']).toHaveBeenCalledWith('pipeline', '123456', { from: 'proof', branch: 'feature' });
		expect((c['pin'] as WritableSignal<string>)()).toBe('');
		expect(read(c, 'message')).toBe('Local pipeline: running.');
		(c['chosenBranch'] as WritableSignal<string>).set('');
		await call(c, 'start');
		expect(api['runLocal']).toHaveBeenLastCalledWith('pipeline', '', { from: 'proof' });
		(c['stackPin'] as WritableSignal<string>).set('654321');
		await call(c, 'stackAction', 'stack-up');
		expect(api['runLocal']).toHaveBeenLastCalledWith('stack-up', '654321');
		expect((c['stackPin'] as WritableSignal<string>)()).toBe('');
		(c['pin'] as WritableSignal<string>).set('123456');
		await call(c, 'stop');
		expect(api['stopJob']).toHaveBeenCalledWith('j9', '123456');
		api['runLocal']?.mockRejectedValueOnce(new Error('PIN refused'));
		await call(c, 'stackAction', 'stack-up');
		expect(read(c, 'message')).toBe('PIN refused');
	});

	it('repeats the run’s main button by the title, and draws the local stack card with its runs and actions', async () => {
		const { c, api } = make(DeployScreen, {
			jobs: [
				{ id: 'j1', label: 'Local pipeline', status: 'passed', startedAt: '2026-12-05T03:00:00Z' },
				{ id: 'j2', label: 'Start the stack', status: 'stopped', startedAt: '2026-12-05T03:10:00Z' },
			],
			job: job({ id: 'j2', status: 'stopped', kind: 'stack', label: 'Start the stack' }),
			runLocal: job({ id: 'j9', status: 'running' }),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		const page = TestBed.inject(PageAction);
		await vi.waitFor(() => expect(page.actions()[0]).toMatchObject({ t: 'Start the run', primary: true }));
		(page.actions()[0] as KitButton).run();
		await vi.waitFor(() => expect(api['runLocal']).toHaveBeenCalledWith('pipeline', '', { from: 'proof' }));
		await vi.waitFor(() => expect((tableOf(cards(c, 'stackBlocks')[0]) as Table).rows).toHaveLength(2));
		const card = cards(c, 'stackBlocks')[0] as Card;
		const field = card.items?.[0] as Extract<KitItem, { k: 'field' }>;
		field.field.set?.('111111');
		expect((c['stackPin'] as WritableSignal<string>)()).toBe('111111');
		const table = tableOf(card) as Table;
		expect(table.rows[0]?.cells.map((x) => x.pill)).toEqual([undefined, undefined, 'g', undefined]);
		expect(table.rows[1]?.cells[2]?.pill).toBe('m');
		table.rows[0]?.cells[3]?.act?.();
		expect((c['watching'] as WritableSignal<string | null>)()).toBe('j1');
		table.open?.(table.rows[1] as KitRow);
		expect((c['watching'] as WritableSignal<string | null>)()).toBe('j2');
		expect(card.buttons?.map((b) => [b.t, !!b.primary])).toEqual([
			['Write stack files', true],
			['Start the stack', false],
			['Start shop containers', false],
			['Stop shop containers', false],
		]);
		card.buttons?.[1]?.run();
		await vi.waitFor(() => expect(api['runLocal']).toHaveBeenLastCalledWith('stack-up', '111111'));
	});

	it('says it is reading the runs, and leaves the Show button off the phone’s rows', async () => {
		const reading = make(DeployScreen, {
			jobs: () => new Promise(() => undefined),
			job: job(),
			helper: null,
			docker: null,
			shopHealth: null,
		});
		expect(tableOf(cards(reading.c, 'stackBlocks')[0])?.empty).toBe('Reading the runs on this Mac…');
		await (reading.c['detail'] as { refetch(): Promise<unknown> }).refetch();
		expect(reading.api['job']).toHaveBeenCalledWith('', 0);
		await call(reading.c, 'stop');
		expect(reading.api['stopJob']).not.toHaveBeenCalled();
		const phone = make(
			DeployScreen,
			{
				jobs: [{ id: 'j1', label: 'Local pipeline', status: 'failed', startedAt: '' }],
				job: job({ status: 'failed' }),
				helper: null,
				docker: null,
				shopHealth: null,
			},
			{ phone: true },
		);
		await vi.waitFor(() => expect((tableOf(cards(phone.c, 'stackBlocks')[0]) as Table).rows).toHaveLength(1));
		const row = (tableOf(cards(phone.c, 'stackBlocks')[0]) as Table).rows[0];
		expect(row?.cells).toHaveLength(3);
		expect(row?.cells[2]?.pill).toBe('r');
		expect(tableOf(cards(phone.c, 'stackBlocks')[0])?.empty).toBe('No runs since the helper started.');
	});

	it('reads the GitHub branches for one run, keeps the environment’s own until one is picked, and words a failed read', async () => {
		const repo = {
			sourceCode: { vendor: 'github', repository: 'own/shop' },
			environments: [{ name: 'local', branch: 'dev' }],
		};
		const branches = { defaultBranch: 'main', current: 'feat/x', branches: [] };
		const { c, api } = make(
			DeployScreen,
			{ jobs: [], helper: null, docker: null, shopHealth: null, repositoryBranches: branches },
			{ repo, inputs: { environment: 'local' } },
		);
		await vi.waitFor(() => expect(read(c, 'branchList')).toEqual(branches));
		expect(api['repositoryBranches']).toHaveBeenCalledWith('own/shop', false);
		expect(read(c, 'branch')).toBe('dev');
		await call(c, 'readBranches', 'own/shop', true);
		expect(api['repositoryBranches']).toHaveBeenLastCalledWith('own/shop', true);
		const other = make(
			DeployScreen,
			{
				jobs: [],
				helper: null,
				docker: null,
				shopHealth: null,
				repositoryBranches: () => Promise.reject(new Error('GitHub is not answering.')),
			},
			{ repo, inputs: { environment: 'elsewhere' } },
		);
		await vi.waitFor(() =>
			expect(read<{ note: string }>(other.c, 'branchList')?.note).toBe('GitHub is not answering.'),
		);
		expect(read(other.c, 'fetchingBranches')).toBe(false);
		expect(read(other.c, 'branch')).toBe('');
		(other.c['branchList'] as WritableSignal<object>).set({ ...branches, current: 'feat/y' });
		expect(read(other.c, 'branch')).toBe('feat/y');
	});
});

describe('Run on a server (the server-state screen)', () => {
	const envs = [{ name: 'staging', label: 'Staging', cloudId: 'c1' }];
	const repo = { sourceCode: { vendor: 'github', repository: 'own/shop' }, environments: envs };
	const state = (over: Record<string, unknown> = {}) => ({
		environment: 'staging',
		machine: {
			state: 'ok',
			message: 'Read from DigitalOcean.',
			cpuPercent: 26,
			memoryPercent: 88,
			diskPercent: null,
		},
		shop: {
			state: 'ok',
			message: 'queues empty',
			queues: [
				{ queue: 'email', waiting: 1, active: 0, delayed: 0, failed: 2 },
				{ queue: 'search', waiting: 0, active: 0, delayed: 0, failed: 0 },
			],
		},
		containers: {
			state: 'ok',
			message: '2 containers',
			items: [
				{
					service: 'api',
					name: 'saha-textile-api-1',
					state: 'running',
					health: 'healthy',
					restarts: 0,
					cpuPercent: 3,
					memBytes: 512 * 1024 ** 2,
					memLimitBytes: 2 * 1024 ** 3,
				},
				{
					service: 'worker',
					name: 'saha-textile-worker-1',
					state: 'running',
					health: null,
					restarts: 2,
					cpuPercent: null,
					memBytes: null,
					memLimitBytes: null,
				},
			],
		},
		readAt: '2026-12-05T03:00:00Z',
		...over,
	});

	it('draws the server’s figures, its parts with their state chips, the queues and the containers', async () => {
		const serverLogs = { service: 'api', sinceMinutes: 15, lines: ['up'] };
		const { c, api } = make(ServerStateScreen, { serverState: state(), serverLogs }, { repo, env: 'staging' });
		expect([blocks(c), read(c, 'readNote')]).toEqual([[], []]);
		await vi.waitFor(() => expect(blocks(c)).toHaveLength(7));
		const all = blocks(c);
		expect(all.slice(0, 4)).toEqual([
			{ k: 'stat', label: 'CPU', value: '26%', tone: 'c' },
			{ k: 'stat', label: 'Memory', value: '88%', tone: 'a' },
			{ k: 'stat', label: 'Disk', value: '—', tone: 'c' },
			expect.objectContaining({ label: 'Read' }),
		]);
		const [server, shop, boxes] = cards(c);
		expect(server?.chips).toEqual([{ t: 'ok', tone: 'g' }]);
		expect(shop?.chips).toEqual([{ t: 'ready', tone: 'g' }]);
		expect(shop?.items?.[0]).toEqual({ k: 'note', t: 'ready · queues empty' });
		expect((tableOf(shop) as Table).rows.map((r) => r.cells[4])).toEqual([{ t: '2', pill: 'r' }, { t: '0' }]);
		const containers = tableOf(boxes) as Table;
		expect(containers.rows[0]?.cells.map((x) => x.t)).toEqual(['api', 'healthy', '3%', '512 MB / 2.0 GB', 'Log']);
		expect(containers.rows[1]?.cells[1]).toEqual({ t: 'running · 2 restarts', pill: 'g' });
		expect(containers.rows[1]?.cells[3]?.t).toBe('— / —');
		containers.rows[1]?.cells[4]?.act?.();
		expect((c['logService'] as WritableSignal<string>)()).toBe('worker');
		containers.open?.(containers.rows[0] as KitRow);
		expect((c['logService'] as WritableSignal<string>)()).toBe('api');
		await vi.waitFor(() => expect(api['serverLogs']).toHaveBeenCalledWith('proj_1', 'shop', 'staging', 'api'));
		expect((tableOf(cards(c)[2]) as Table).rows[0]?.sel).toBe(true);
		expect((read<KitBlock[]>(c, 'readNote')[0] as { t: string }).t).toMatch(/for Staging: no new open port/);
	});

	it('words parts that have nothing yet or failed, and a server that could not be read', async () => {
		const unhealthy = {
			service: 'api',
			name: 'a',
			state: 'running',
			health: 'unhealthy',
			restarts: 0,
			cpuPercent: 1,
			memBytes: 1,
			memLimitBytes: 1,
		};
		const { c } = make(
			ServerStateScreen,
			{
				serverState: state({
					machine: {
						state: 'none',
						message: 'No server yet.',
						cpuPercent: null,
						memoryPercent: null,
						diskPercent: null,
					},
					shop: { state: 'error', message: 'The /ops address refused.', queues: [] },
					containers: { state: 'waiting', message: 'Waiting for the observer.', items: [unhealthy] },
				}),
			},
			{ repo: { ...repo, environments: [] }, env: 'staging' },
		);
		await vi.waitFor(() => expect(cards(c)).toHaveLength(3));
		const [server, shop, boxes] = cards(c);
		expect(server?.chips).toEqual([{ t: 'none', tone: 'a' }]);
		expect(shop?.chips).toEqual([{ t: 'error', tone: 'r' }]);
		expect(shop?.items).toEqual([{ k: 'note', t: 'The /ops address refused.' }]);
		expect(boxes?.chips).toEqual([{ t: 'waiting', tone: 'a' }]);
		expect((tableOf(boxes) as Table).rows[0]?.cells[1]?.pill).toBe('r');
		expect((read<KitBlock[]>(c, 'readNote')[0] as { t: string }).t).toMatch(/for staging:/);
		const ready = make(
			ServerStateScreen,
			{
				serverState: state({
					machine: { state: 'ok', message: '', cpuPercent: null, memoryPercent: null, diskPercent: 99 },
					shop: { state: 'ok', message: '3 waiting', queues: [] },
					containers: { state: 'ok', message: 'none', items: [] },
				}),
			},
			{ repo, env: 'staging' },
		);
		await vi.waitFor(() => expect(cards(ready.c)).toHaveLength(3));
		expect(blocks(ready.c)[0]).toMatchObject({ value: '—', tone: 'c' });
		expect(cards(ready.c)[1]?.chips).toEqual([{ t: 'ready', tone: 'a' }]);
		expect(cards(ready.c)[2]?.items).toEqual([{ k: 'note', t: 'none' }]);
		const failed = make(
			ServerStateScreen,
			{ serverState: () => Promise.reject(new Error('DigitalOcean is not answering.')) },
			{ repo, env: 'staging' },
		);
		await vi.waitFor(() =>
			expect(blocks(failed.c)[0]).toMatchObject({
				k: 'banner',
				tone: 'r',
				t: 'The server could not be read. DigitalOcean is not answering.',
			}),
		);
	});

	it('asks with empty names when it has no project yet', async () => {
		const serverLogs = { service: 'api', sinceMinutes: 15, lines: [] };
		const { c, api } = make(
			ServerStateScreen,
			{ serverState: state(), serverLogs },
			{ repo, env: 'staging', projectId: null, repoId: null },
		);
		expect(api['serverState']).not.toHaveBeenCalled();
		await (c['view'] as { refetch(): Promise<unknown> }).refetch();
		expect(api['serverState']).toHaveBeenCalledWith('', '', 'staging');
		await (c['logs'] as { refetch(): Promise<unknown> }).refetch();
		expect(api['serverLogs']).toHaveBeenCalledWith('', '', 'staging', '');
	});
});

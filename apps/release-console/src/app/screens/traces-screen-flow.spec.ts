import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { TracesScreen } from './traces-screen';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';
import { Viewport } from '../kit/viewport';

import type { KitBlock } from '../kit/blocks';
import type { TraceSpan, TracesList } from '@saha-textile/release-console-contracts';

/** The screen's members these tests use (protected on the component). */
interface Screen {
	top: () => KitBlock[];
	body: () => KitBlock[];
	foot: () => KitBlock[];
	waterfall: () => unknown;
	serviceMap: () => unknown;
	reading: () => string;
	envLabel: () => string;
	quiet: () => unknown[];
	sendingWords: () => string;
	asking: WritableSignal<{ action: string; title: string; pinLabel: string } | null>;
	pin: WritableSignal<string>;
	message: () => string;
	raw: WritableSignal<boolean>;
	output: () => unknown[];
	running: () => boolean;
	sw: { data: () => unknown };
	list: { data: () => unknown };
	one: { data: () => unknown };
	job: () => unknown;
	turn(): Promise<void>;
	lineTime(l: unknown): string;
	lineClass(l: unknown): string;
	bar(s: TraceSpan, total: number): number;
	spanTone(s: TraceSpan, total: number): string;
	isStoreName(where: string): boolean;
	nodes(l: TracesList): string[];
	nodeY(l: TracesList, n: string): number;
	mapWidth(l: TracesList): number;
	labelY(l: TracesList, from: string, to: string): number;
	mapHeight(l: TracesList): number;
	edgePath(l: TracesList, from: string, to: string): string;
}
type Card = Extract<KitBlock, { k: 'card' }>;
type Banner = Extract<KitBlock, { k: 'banner' }>;
type Table = Extract<NonNullable<Card['items']>[number], { k: 'table' }>;
const card = (b: KitBlock | undefined) => b as Card;
const banner = (b: KitBlock | undefined) => b as Banner;

const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null, domains: [] },
	{ name: 'staging', label: 'Staging', cloudId: 'c1', domains: [] },
];
const app = (label: string, sending: boolean) => ({
	label,
	service: `saha-textile-${label.toLowerCase()}`,
	sending,
	note: sending ? 'sending · 4 traces in the last hour' : 'not running',
	tone: sending ? 'ok' : 'muted',
});
const SWITCH = { state: 'on', store: true, address: true, apps: [app('API', true), app('Worker', false)] };
const summary = (id: string, status: number | null, error: boolean, ms = 300) => ({
	id,
	name: `GET /${id}`,
	service: 'saha-textile-api',
	ms,
	status,
	error,
	at: '2026-12-05T02:00:00Z',
	spans: 3,
	requestId: null,
	build: null,
});
const LIST = {
	state: 'ok',
	message: 'Read from VictoriaTraces',
	services: ['saha-textile-api'],
	traces: [summary('t1', 200, false, 1800), summary('t2', null, true), summary('t3', null, false)],
	edges: [
		{ from: 'shop', to: 'API', calls: 4, ms: 180 },
		{ from: 'API', to: 'MongoDB', calls: 9, ms: 12 },
		{ from: 'worker', to: 'MongoDB', calls: 2, ms: 20 },
		{ from: 'API', to: 'api.paypal.com', calls: 1, ms: 400 },
		{ from: 'API', to: 'api.msg91.com', calls: 1, ms: 90 },
	],
};
const span = (id: string, parentId: string | null, where: string, startMs: number, ms: number, error = false) => ({
	id,
	parentId,
	name: `${where} call`,
	service: 'saha-textile-api',
	where,
	startMs,
	ms,
	depth: parentId ? 1 : 0,
	error,
	query: null,
});
const TRACE = {
	...summary('t1', 200, false, 1000),
	requestId: 'req-1',
	build: 'b41c9e2',
	spans: [span('a', null, 'API', 0, 1000), span('b', 'a', 'MongoDB', 10, 600), span('c', 'a', 'Redis', 700, 2, true)],
	diagnose: [
		{ rule: 'slowest', text: 'MongoDB call took 60%.', spanId: 'b' },
		{ rule: 'slow-database', text: 'MongoDB call took 600 ms.', spanId: 'b' },
	],
};
const job = (status: string, lines: object[] = []) => ({
	id: 'j1',
	kind: 'stack',
	label: 'Turn tracing on',
	status,
	startedAt: '2026-12-05T02:00:00Z',
	finishedAt: null,
	exitCode: null,
	lines,
});
const line = (text: string, stream = 'out', seq = 1) => ({ seq, text, stream, event: null });

function make(
	options: {
		tab?: string;
		env?: string;
		trace?: string;
		phone?: boolean;
		api?: Record<string, (...args: never[]) => Promise<unknown>>;
	} = {},
) {
	const api = {
		localTracing: vi.fn(async () => SWITCH as unknown),
		traces: vi.fn(async (_view: string) => LIST as unknown),
		trace: vi.fn(async (_id: string) => TRACE as unknown),
		jobs: vi.fn(async () => [] as unknown),
		job: vi.fn(async (_id: string) => job('running') as unknown),
		runLocal: vi.fn(async (_action: string, _pin: string) => ({ id: 'j9' }) as unknown),
		...options.api,
	};
	const router = { navigate: vi.fn(async () => true) };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(queries),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: router },
			{
				provide: ActivatedRoute,
				useValue: {
					queryParamMap: new BehaviorSubject(
						convertToParamMap(options.trace ? { trace: options.trace } : {}),
					),
				},
			},
			{ provide: Viewport, useValue: { phone: signal(options.phone ?? false) } },
			PageAction,
			{
				provide: ConsoleContext,
				useValue: { projectId: () => 'proj_1', repoId: () => 'shop', repo: () => ({ environments: ENVS }) },
			},
		],
	});
	TestBed.overrideComponent(TracesScreen, { set: { imports: [], template: '' } });
	TestBed.inject(ConsoleState).setEnvironment(options.env ?? 'local');
	const fixture = TestBed.createComponent(TracesScreen);
	if (options.tab) fixture.componentRef.setInput('tab', options.tab);
	fixture.detectChanges();
	return {
		c: fixture.componentInstance as unknown as Screen,
		api,
		router,
		queries,
		fixture,
		page: TestBed.inject(PageAction),
	};
}
const switchIn = (state: string, more: object = {}) => ({
	api: { localTracing: async () => ({ ...SWITCH, state, ...more }) },
});

describe('Watch › Traces: the tracing switch on this Mac', () => {
	it('shows tracing off with its steps, and puts Turn tracing on by the title and in the card', async () => {
		const { c, page, fixture } = make(switchIn('off', { store: false }));
		expect(c.reading()).toBe('Reading tracing on this Mac…');
		expect(c.top()).toEqual([]);
		await vi.waitFor(() => expect(c.top()).toHaveLength(2));
		expect(banner(c.top()[0]).t).toBe('Tracing is off on this Mac. Nothing is recorded until you turn it on.');
		const steps = card(c.top()[1]);
		expect(steps.title).toBe('Turn tracing on for this Mac');
		expect((steps.items?.[0] as { items: string[] }).items[0]).not.toContain('already running');
		expect(steps.buttons?.[0]).toMatchObject({ t: 'Turn tracing on', primary: true, disabled: false });
		steps.buttons?.[0]?.run();
		expect(c.asking()?.title).toBe('Turn tracing on');
		fixture.detectChanges();
		expect(page.actions()[0]).toMatchObject({ t: 'Turn tracing on', primary: true });
		c.asking.set(null);
		page.actions()[0]?.run();
		expect(c.asking()?.action).toBe('tracing-on');
		expect([c.body(), c.foot(), c.reading()]).toEqual([[], [], '']);
	});

	it('draws the phone’s button plain, and says when the store already runs', async () => {
		const { c } = make({ ...switchIn('off'), phone: true });
		await vi.waitFor(() => expect(c.top()).toHaveLength(2));
		const steps = card(c.top()[1]);
		expect(steps.buttons?.[0]?.primary).toBe(false);
		expect((steps.items?.[0] as { items: string[] }).items[0]).toContain(' · already running');
	});

	it('offers to start a stopped store again, and says when Docker is off', async () => {
		const stopped = make(switchIn('stopped'));
		await vi.waitFor(() => expect(stopped.c.top()).toHaveLength(1));
		const b = banner(stopped.c.top()[0]);
		expect(b.tone).toBe('a');
		b.act?.run();
		expect(stopped.c.asking()?.title).toBe('Start it again');
		stopped.fixture.detectChanges();
		expect(stopped.page.actions()[0]?.t).toBe('Start it again');
		const docker = make(switchIn('no-docker'));
		await vi.waitFor(() => expect(docker.c.top()).toHaveLength(1));
		expect(banner(docker.c.top()[0])).toMatchObject({ tone: 'r' });
		docker.fixture.detectChanges();
		expect(docker.page.actions()).toEqual([]);
	});

	it('lists who sends while an app is quiet, and nothing once all send', async () => {
		const { c } = make();
		await vi.waitFor(() => expect(c.top()).toHaveLength(1));
		expect(card(c.top()[0]).items).toEqual([
			{
				k: 'kv',
				pairs: [
					['API', 'sending · 4 traces in the last hour'],
					['Worker', 'not running'],
				],
			},
		]);
		expect(card(c.foot()[0]).items).toEqual([{ k: 'note', t: 'API sending · traces kept 7 days' }]);
		const all = make({ api: { localTracing: async () => ({ ...SWITCH, apps: [app('API', true)] }) } });
		await vi.waitFor(() => expect(all.c.sw.data()).toBeTruthy());
		expect(all.c.top()).toEqual([]);
		const none = make({ api: { localTracing: async () => ({ ...SWITCH, apps: [] }) } });
		await vi.waitFor(() => expect(none.c.foot()).toHaveLength(1));
		expect(card(none.c.foot()[0]).items).toEqual([
			{ k: 'note', t: 'no app sending in the last hour · traces kept 7 days' },
		]);
	});

	it('says a server waits for the owner’s yes, and reads nothing there', () => {
		const { c, api, page, fixture } = make({ env: 'staging' });
		fixture.detectChanges();
		expect(banner(c.top()[0]).t).toMatch(/^Tracing on Staging waits for your yes\./);
		expect([c.body(), c.foot(), c.reading(), page.actions()]).toEqual([[], [], '', []]);
		expect(api.localTracing).not.toHaveBeenCalled();
		expect([c.quiet(), c.sendingWords(), c.output()]).toEqual([[], 'no app sending in the last hour', []]);
		c.raw.set(true);
		expect(c.output()).toEqual([]);
		expect(make({ env: 'preview' }).c.envLabel()).toBe('preview');
	});

	it('says the Mac helper did not answer, and still reads the traces', async () => {
		const { c } = make({
			api: {
				localTracing: async () => {
					throw new Error('Helper down.');
				},
			},
		});
		await vi.waitFor(() => expect(c.top()).toEqual([{ k: 'banner', tone: 'r', t: 'Helper down.' }]));
		await vi.waitFor(() => expect(c.body()).toHaveLength(1));
	});

	it('turns tracing off behind the PIN, follows the run, and keeps the question open when the PIN is refused', async () => {
		const { c, api } = make();
		await c.turn();
		expect(api.runLocal).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(c.foot()).toHaveLength(1));
		card(c.foot()[0]).buttons?.[0]?.run();
		expect(c.asking()).toMatchObject({ action: 'tracing-off', title: 'Turn tracing off' });
		c.pin.set('135790');
		await c.turn();
		expect(api.runLocal).toHaveBeenCalledWith('tracing-off', '135790');
		expect(c.asking()).toBeNull();
		await vi.waitFor(() => expect(api.job).toHaveBeenCalledWith('j9'));
		api.runLocal.mockRejectedValueOnce(new Error('Wrong PIN.'));
		card(c.foot()[0]).buttons?.[0]?.run();
		await c.turn();
		expect(c.message()).toBe('Wrong PIN.');
		expect(c.asking()).not.toBeNull();
	});
});

describe('Watch › Traces: the tracing run’s output', () => {
	it('follows a tracing run, tones its lines, and reads the switch again when it ends', async () => {
		const lines = [
			line('02:00:01 Starting the store…'),
			line('02:00:02 Failed to start', 'err', 2),
			line('noise', 'err', 3),
			line('02:00:03 Store started', 'out', 4),
		];
		const { c, queries, fixture } = make({
			api: {
				jobs: async () => [{ ...job('running'), label: 'tracing on' }],
				job: async () => job('running', lines),
			},
		});
		await vi.waitFor(() => expect(c.running()).toBe(true));
		fixture.detectChanges();
		expect(c.output()).toHaveLength(3);
		c.raw.set(true);
		expect(c.output()).toHaveLength(4);
		expect(lines.map((l) => c.lineTime(l))).toEqual(['02:00:01', '02:00:02', '3', '02:00:03']);
		expect(lines.map((l) => c.lineClass(l))).toEqual(['', 'lv-e', 'lv-i', 'k4']);
		const again = vi.spyOn(queries, 'invalidateQueries');
		queries.setQueryData(['job', 'j1'], job('passed', lines));
		await vi.waitFor(() => expect(c.running()).toBe(false));
		fixture.detectChanges();
		expect(again).toHaveBeenCalledWith({ queryKey: ['tracing'] });
		expect(again).toHaveBeenCalledWith({ queryKey: ['traces'] });
	});
});

describe('Watch › Traces: the lists', () => {
	it('lists the slowest requests, each opening its waterfall', async () => {
		const slow = make({ api: { traces: () => new Promise(() => undefined) } });
		await vi.waitFor(() => expect(slow.c.reading()).toBe('Reading the last hour of traces…'));
		expect(slow.c.body()).toEqual([]);
		const { c, router } = make();
		await vi.waitFor(() => expect(c.body()).toHaveLength(1));
		expect(c.reading()).toBe('');
		const list = card(c.body()[0]);
		expect(list.title).toBe('Slowest requests · the last hour');
		const t = list.items?.[0] as Table;
		expect(t.rows.map((r) => r.cells.slice(2, 4).map((x) => [x.t, x.pill]))).toEqual([
			[
				['1.80 s', undefined],
				['200', undefined],
			],
			[
				['300 ms', undefined],
				['error', 'r'],
			],
			[
				['300 ms', undefined],
				['—', undefined],
			],
		]);
		t.rows[1]?.cells[5]?.act?.();
		t.open?.(t.rows[2] as never);
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'waterfall', trace: 't2' },
			queryParamsHandling: 'merge',
		});
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'waterfall', trace: 't3' },
			queryParamsHandling: 'merge',
		});
		expect(list.items?.[1]).toEqual({ k: 'note', t: 'Read from VictoriaTraces · saha-textile-api' });
		expect(c.serviceMap()).toBeNull();
	});

	it('lists the failed requests, and says when there are none and no service sends', async () => {
		const { c, api } = make({
			tab: 'errors',
			api: { traces: async () => ({ ...LIST, traces: [], services: [] }) },
		});
		await vi.waitFor(() => expect(c.body()).toHaveLength(1));
		expect(api.traces).toBeDefined();
		const list = card(c.body()[0]);
		expect(list.title).toBe('Failed requests · the last hour');
		expect((list.items?.[0] as Table).empty).toBe('No failed requests in the last hour.');
		expect(list.items?.[1]).toEqual({ k: 'note', t: 'Read from VictoriaTraces · no services yet' });
	});

	it('says when the store has no traces yet, and when it cannot be read', async () => {
		const off = make({ api: { traces: async () => ({ ...LIST, state: 'off', message: 'Store empty.' }) } });
		await vi.waitFor(() => expect(off.c.body()).toHaveLength(1));
		expect(banner(off.c.body()[0]).t).toBe('No traces to read yet. Store empty.');
		const down = make({
			api: {
				traces: async () => {
					throw new Error('Store down.');
				},
			},
		});
		await vi.waitFor(() => expect(down.c.body()).toEqual([{ k: 'banner', tone: 'r', t: 'Store down.' }]));
		expect(down.c.reading()).toBe('');
	});

	it('draws the service map in columns, the stores apart, each call’s label by the box it reaches', async () => {
		const { c } = make({ tab: 'map' });
		await vi.waitFor(() => expect(c.serviceMap()).toBeTruthy());
		expect(c.body()).toEqual([]);
		const l = LIST as unknown as TracesList;
		expect(c.nodes(l)).toEqual(['shop', 'API', 'worker', 'MongoDB', 'api.msg91.com', 'api.paypal.com']);
		expect([c.nodeY(l, 'API'), c.nodeY(l, 'worker'), c.nodeY(l, 'api.paypal.com')]).toEqual([20, 84, 84]);
		expect([c.labelY(l, 'API', 'MongoDB'), c.labelY(l, 'worker', 'MongoDB')]).toEqual([31, 19]);
		expect(c.mapWidth(l)).toBe(20 + 3 * 190 + 120 + 20);
		expect(c.mapWidth({ ...l, edges: [] })).toBe(160);
		expect(c.mapHeight(l)).toBe(168);
		expect(c.mapHeight({ ...l, edges: [] })).toBe(120);
		expect(c.edgePath(l, 'shop', 'API')).toBe('M 140 37 C 175 37, 175 37, 210 37');
		expect([c.isStoreName('Redis'), c.isStoreName('API')]).toEqual([true, false]);
	});
});

describe('Watch › Traces: one trace', () => {
	it('shows the trace’s figures, Diagnose with its way to the Database monitor, and its spans', async () => {
		const { c, router } = make({ tab: 'waterfall', trace: 't1' });
		await vi.waitFor(() => expect(c.body()).toHaveLength(3));
		const head = card(c.body()[0]);
		expect(head.chips).toEqual([{ t: '200', tone: 'g' }]);
		expect((head.items?.[0] as { pairs: string[][] }).pairs).toEqual([
			['Service', 'saha-textile-api'],
			['Took', '1.00 s'],
			['When', expect.any(String)],
			['Request id', 'req-1'],
			['Build', 'b41c9e2'],
		]);
		head.buttons?.[0]?.run();
		expect(router.navigate).toHaveBeenCalledWith([], {
			queryParams: { tab: 'list', trace: null },
			queryParamsHandling: 'merge',
		});
		expect(banner(c.body()[1]).act).toBeUndefined();
		banner(c.body()[2]).act?.run();
		expect(router.navigate).toHaveBeenCalledWith(['/p', 'proj_1', 'r', 'shop', 'queries'], {
			queryParams: { tab: 'top' },
		});
		expect(c.waterfall()).toBe(c.one.data());
		const [root, slow, failed] = TRACE.spans as TraceSpan[];
		expect([root, slow, failed].map((s) => c.spanTone(s as TraceSpan, 1000))).toEqual(['', 'a', 'r']);
		expect(c.bar(failed as TraceSpan, 1000)).toBe(0.6);
		expect(c.bar(slow as TraceSpan, 1000)).toBe(60);
	});

	it('says nothing stands out on Diagnose, and reads the slowest trace when none was opened', async () => {
		const plain = { ...TRACE, status: null, error: true, requestId: null, build: null, diagnose: [] };
		const { c, api } = make({ tab: 'diagnose', api: { trace: async () => plain } });
		await vi.waitFor(() => expect(c.body()).toHaveLength(2));
		expect(api.trace).toBeDefined();
		const head = card(c.body()[0]);
		expect(head.chips).toEqual([{ t: '—', tone: 'r' }]);
		expect((head.items?.[0] as { pairs: string[][] }).pairs).toHaveLength(3);
		expect(banner(c.body()[1])).toMatchObject({ tone: 'g' });
		expect(c.waterfall()).toBeNull();
		const quiet = make({ tab: 'waterfall', api: { trace: async () => plain } });
		await vi.waitFor(() => expect(quiet.c.body()).toHaveLength(1));
	});

	it('says the trace could not be read, while it is being read, and when the last hour has none', async () => {
		const failed = make({
			tab: 'waterfall',
			trace: 't1',
			api: {
				trace: async () => {
					throw new Error('Trace gone.');
				},
			},
		});
		await vi.waitFor(() => expect(failed.c.body()).toEqual([{ k: 'banner', tone: 'a', t: 'Trace gone.' }]));
		expect(failed.c.reading()).toBe('');
		const reading = make({ tab: 'waterfall', trace: 't1', api: { trace: () => new Promise(() => undefined) } });
		await vi.waitFor(() => expect(reading.c.reading()).toBe('Reading the trace from VictoriaTraces…'));
		expect([reading.c.body(), reading.c.waterfall()]).toEqual([[], null]);
		const empty = make({ tab: 'waterfall', api: { traces: async () => ({ ...LIST, traces: [] }) } });
		await vi.waitFor(() => expect(empty.c.body()).toHaveLength(1));
		expect(card(empty.c.body()[0]).empty?.title).toBe('No traces in the last hour');
		expect(empty.c.reading()).toBe('');
	});
});

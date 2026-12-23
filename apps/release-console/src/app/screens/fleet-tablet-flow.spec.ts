import { type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetScreen } from './fleet-screen';
import { FleetSide } from './fleet-server';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { NARROW_QUERY } from '../kit/viewport';
import { TabletList } from '../shell/tablet-list';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const now = Date.parse('2026-12-05T11:00:00.000Z');
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const pair = (v: number): [number, number][] => [
	[now - 5000, v],
	[now, v],
];
const stat = (name: string, cpu: number | null, mem: number | null, limit: number | null) => ({
	name,
	cpuPercent: cpu,
	memoryBytes: mem,
	memoryLimitBytes: limit,
	netRxBytes: 0,
	netTxBytes: 0,
	blockReadBytes: 0,
	blockWriteBytes: 0,
	pids: 1,
});
const docker = () => ({
	at: iso(0),
	reachable: true,
	version: '29.1',
	cpus: 4,
	memoryTotal: 8 * GIB,
	containers: [
		{ name: 'saha-textile-mongo', image: 'mongo:9', state: 'exited', status: 'Exited (0)', ports: '' },
		{
			name: 'saha-textile-api',
			image: 'api@sha256:91f2c0d4',
			state: 'running',
			status: 'Up (healthy)',
			ports: '',
			restarts: 2,
			startedAt: iso(53 * 60_000),
			health: 'healthy',
			oomKilled: true,
		},
		{
			name: 'saha-textile-edge',
			image: 'docker.io/library/nginx:1.30',
			state: 'running',
			status: 'Up',
			ports: '',
			restarts: 0,
			startedAt: iso(12 * 86_400_000),
			health: 'none',
			oomKilled: false,
		},
		{ name: 'saha-textile-worker', image: 'api', state: 'running', status: 'Up (unhealthy)', ports: '' },
	],
	stats: [
		stat('saha-textile-api', 80, 460 * MIB, 512 * MIB),
		stat('saha-textile-edge', 2, 22 * MIB, 128 * MIB),
		stat('saha-textile-worker', null, null, null),
	],
});
const facts = (over: Record<string, unknown> = {}) => ({
	name: 'saha-textile-api',
	image: 'api',
	started: iso(3 * 60_000),
	status: 'running',
	restarts: 2,
	oomKilled: true,
	health: 'healthy',
	ports: ['4000/tcp → 0.0.0.0:4000', '9229/tcp → not published'],
	networks: ['saha-textile_private 172.30.0.2'],
	mounts: ['bind /run/secrets/api.env (read only)'],
	envNames: ['MONGODB_HOST', 'REDIS_HOST', 'SHOP_ORIGIN', 'X', 'Y'],
	imageId: 'sha256:91f2c0d4aaaabbbbe7',
	finished: iso(60 * 60_000),
	memoryLimit: 512 * MIB,
	cpuLimit: 2,
	...over,
});
const alert = {
	id: 1,
	rule: 'container-down',
	subject: 'saha-textile-api',
	level: 'red',
	title: 'api stopped',
	detail: '',
	firedAt: iso(10 * 60_000),
	resolvedAt: iso(5 * 60_000),
};

function makeApi() {
	return {
		requests: vi.fn(async () => ({
			series: [
				[0, 200, 0.001, 600],
				[1, 210, 0.002, 720],
			],
		})),
		docker: vi.fn(async () => docker()),
		mac: vi.fn(async () => ({
			cpu: { used: 30 },
			memory: { used: 15 * GIB, total: 16 * GIB },
			disk: { total: 100 * GIB, used: 60 * GIB, free: 40 * GIB },
			load: { one: 1.5 },
			cpus: 10,
		})),
		alerts: vi.fn(async () => ({ firing: [], recent: [alert] })),
		jobs: vi.fn(async () => [{ label: 'Deploy', status: 'passed', startedAt: iso(900_000), finishedAt: null }]),
		history: vi.fn(async (source: string, names: string[]) =>
			names.map((name) => ({ source, name, points: pair(name === 'mem' ? 230 * MIB : 2 * MIB) })),
		),
		containersHistory: vi.fn(async (names: string[]) =>
			['saha-textile-api', 'saha-textile-edge'].flatMap((c) =>
				names.map((name) => ({
					source: `container:${c}`,
					name,
					points: pair(name === 'mem' ? 200 * MIB : 1 * MIB),
				})),
			),
		),
		cores: vi.fn(async () => ({ cores: [12, 85] })),
		disk: vi.fn(async () => ({ images: 20 * GIB, containers: 0, volumes: 5 * GIB, buildCache: GIB })),
		container: vi.fn(async () => ({
			facts: facts(),
			processes: [
				{
					pid: 1,
					cpu: 38.2,
					mem: 1,
					rssKb: 612 * 1024,
					elapsed: '3:00',
					command: 'node',
					args: 'node dist/main.js',
				},
				{ pid: 2, cpu: 90, mem: 1, rssKb: 1024, elapsed: '1:00', command: 'ffmpeg', args: '' },
			],
		})),
		logs: vi.fn(async () => ({
			container: 'saha-textile-api',
			lines: [
				'2026-12-05T10:02:11.000Z {"level":"error","message":"job 41 killed"}',
				'2026-12-05T10:02:12.000Z WARN nearing limit',
				'2026-12-05T10:02:14.000Z worker started',
			],
		})),
		links: vi.fn(async () => ({
			links: [
				{ from: 'saha-textile-edge', to: 'saha-textile-api', port: 4000, connections: 3 },
				{ from: 'saha-textile-api', to: 'saha-textile-worker', port: 9000, connections: 1 },
			],
		})),
		traces: vi.fn(async () => ({
			state: 'ok',
			message: '',
			services: [],
			traces: [],
			edges: [{ from: 'API', to: 'worker', calls: 5, ms: 2.4 }],
		})),
		restartContainer: vi.fn(async () => ({ restarted: 'saha-textile-api' })),
	};
}
let api = makeApi();
const TWO = [
	{ name: 'local', label: 'Local' },
	{ name: 'staging', label: 'Staging' },
	{ name: 'production', label: 'Production' },
	{ name: 'dev', label: 'Development' },
];
let envs = TWO;
let navigate = vi.fn(async () => true);
let params = new BehaviorSubject(convertToParamMap({}));

/** Draws a Fleet component at tablet (D3b) or desktop size, at an address with these query parameters. */
function draw<T>(
	type: Type<T>,
	tablet: boolean,
	query: Record<string, string> = {},
	env = 'local',
): ComponentFixture<T> {
	// A tablet is phone-sized for the pieces (under 1,024 px) and not narrow (768 px or more).
	vi.stubGlobal(
		'matchMedia',
		vi.fn((q: string) => ({ matches: tablet && q !== NARROW_QUERY, addEventListener: () => undefined })),
	);
	navigate = vi.fn(async () => true);
	params = new BehaviorSubject(convertToParamMap(query));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			TabletList,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate } },
			{ provide: ActivatedRoute, useValue: { queryParamMap: params } },
			{
				provide: ConsoleContext,
				useValue: {
					project: () => ({ name: 'Saha Textile' }),
					environments: () => envs,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => null,
				},
			},
		],
	});
	TestBed.inject(ConsoleState).setEnvironment(env);
	const fixture = TestBed.createComponent(type);
	fixture.detectChanges();
	return fixture;
}
const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
const texts = (f: ComponentFixture<unknown>, sel: string) =>
	[...el(f).querySelectorAll(sel)].map((x) => x.textContent?.replace(/\s+/g, ' ').trim());
async function settle(f: ComponentFixture<unknown>, check: () => void): Promise<void> {
	await vi.waitFor(
		() => {
			f.detectChanges();
			check();
		},
		{ timeout: 5000 },
	);
}
const click = (f: ComponentFixture<unknown>, x: Element | null | undefined) => {
	x?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	f.detectChanges();
};
const enter = (f: ComponentFixture<unknown>, x: Element | null | undefined) => {
	x?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
	f.detectChanges();
};
const went = () => navigate.mock.calls.at(-1) as unknown[] | undefined;

afterEach(() => {
	vi.unstubAllGlobals();
	api = makeApi();
	envs = TWO;
});

const list = () => TestBed.inject(TabletList);

// Each test draws a whole screen: a busy machine needs more than Vitest's 5 s.
describe('Fleet on a tablet (D3b)', { timeout: 20_000 }, () => {
	it('puts the server’s containers in the list and draws the open container as D3b’s detail', async () => {
		const f = draw(FleetScreen, true, { server: 'mac', container: 'saha-textile-api' });
		await settle(f, () => expect(el(f).querySelector('.xtop .xpill')?.textContent?.trim()).toBe('MEMORY 90%'));
		expect(el(f).querySelector('.xtop .xtitle')?.textContent?.trim()).toBe('api');
		expect(list().part()?.title).toBe('Containers');
		expect(el(f).querySelector('.xtop .xpill')?.className).toContain('ta');
		expect(el(f).querySelectorAll('.xrow.c11 > .xp').length).toBe(2);
		expect(el(f).querySelector('.xrow.c11 > .xp.hot .xh')?.textContent?.trim()).toBe('Memory');
		expect(texts(f, '.xh')).toEqual(['Memory', 'CPU', 'Logs · live']);
		// The tablet reads the log, as the desktop does (the phone does not).
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(3));
		expect(api.logs).toHaveBeenCalledWith('saha-textile-api', 60, '1h');
		click(
			f,
			[...el(f).querySelectorAll('.xtop .xbtn')].find((b) => b.textContent?.trim() === 'Logs'),
		);
		expect(went()?.[0]).toEqual(['/p', 'p1', 'r', 'r1', 'tail']);
		click(f, el(f).querySelector('.xtop .xbtn.w'));
		expect(el(f).querySelector('rc-fleet-restart')).not.toBeNull();
		f.destroy();
		expect(list().part()).toBeNull();
	});

	it('lists a card a running container: its server and memory, its line in its group’s colour, the open one ringed', async () => {
		const base = docker();
		api.docker.mockResolvedValue({
			...base,
			containers: [
				...base.containers,
				{ name: 'saha-textile-redis', image: 'redis:8', state: 'running', status: 'Up', ports: '' },
			],
		} as never);
		api.containersHistory.mockImplementation(async (names: string[]) =>
			['saha-textile-api', 'saha-textile-edge', 'saha-textile-redis'].flatMap((c) =>
				names.map((name) => ({ source: `container:${c}`, name, points: pair(MIB) })),
			),
		);
		const f = draw(FleetSide, true);
		f.componentRef.setInput('open', 'saha-textile-api');
		await settle(f, () => expect(el(f).querySelectorAll('.xcard').length).toBe(4));
		expect(texts(f, '.xcard .nm')).toEqual(['edge', 'api', 'worker', 'redis']);
		expect(texts(f, '.xcard .sub')).toEqual([
			'this Mac · 22 MB',
			'this Mac · 460 MB',
			'this Mac · —',
			'this Mac · —',
		]);
		const cards = [...el(f).querySelectorAll<HTMLElement>('.xcard')];
		expect(cards[1]?.className).toContain('hot');
		expect(cards[1]?.querySelector('.nm')?.className).toContain('ta');
		expect(cards[1]?.style.boxShadow).toContain('var(--a)');
		expect(cards[1]?.getAttribute('aria-current')).toBe('page');
		expect(cards[0]?.style.boxShadow).toBe('');
		expect(cards[2]?.querySelector('.xdot')?.classList.contains('a')).toBe(true);
		expect(cards[0]?.querySelector('.xdot')?.classList.contains('a')).toBe(false);
		expect(cards[3]?.querySelector('rc-k-area')?.innerHTML).toContain('#9b7bff');
		expect(cards[0]?.querySelector('rc-k-area')?.innerHTML).toContain('#5ed6ff');
		expect(cards[1]?.querySelector('rc-k-area')?.innerHTML).toContain('#ffb547');
		const opened: string[] = [];
		f.componentInstance.container.subscribe((name) => opened.push(name));
		click(f, cards[0]);
		enter(f, cards[3]);
		expect(opened).toEqual(['saha-textile-edge', 'saha-textile-redis']);
		f.componentRef.setInput('open', 'saha-textile-edge');
		f.detectChanges();
		expect(el(f).querySelector<HTMLElement>('.xcard')?.style.boxShadow).toContain('var(--c)');
	});

	it('lists nothing of its own on Fleet Command, nor on a desktop; a server’s page has no Containers card', async () => {
		const home = draw(FleetScreen, true);
		await settle(home, () => expect(el(home).querySelector('rc-fleet-home')).not.toBeNull());
		expect(list().part()).toBeNull();
		const server = draw(FleetScreen, true, { server: 'mac', list: 'containers' });
		await settle(server, () => expect(el(server).querySelector('rc-fleet-server .xlt')).not.toBeNull());
		expect(el(server).querySelector('rc-fleet-containers')).toBeNull();
		expect(texts(server, 'rc-fleet-server .xcard .nm')).not.toContain('Containers');
		expect(list().part()?.title).toBe('Containers');
		const desk = draw(FleetScreen, false, { server: 'mac' });
		await settle(desk, () => expect(el(desk).querySelector('rc-fleet-server .xtitle')).not.toBeNull());
		expect(list().part()).toBeNull();
	});
});

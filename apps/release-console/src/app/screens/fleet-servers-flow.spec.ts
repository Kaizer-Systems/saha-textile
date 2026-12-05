import { type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentLink } from './agent-link';
import { FleetMap } from './fleet-map';
import { FleetScreen } from './fleet-screen';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

import type { AgentSeen } from '@saha-textile/release-console-contracts';

/**
 * Fleet on an environment that runs on several servers (D2.1's web-1, app-1, db-1; D2.2; P1), and what
 * it says about agents not linked, not sending yet or silent (agent linking brief D1, P-a).
 */
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const now = Date.parse('2026-12-06T11:00:00.000Z');
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const pair = (v: number): [number, number][] => [
	[now - 5000, v],
	[now, v],
];
const box = (name: string, mem = 200) => ({
	name: `saha-textile-${name}`,
	service: name,
	image: `ghcr.io/x/${name}:1`,
	digest: 'sha256:91f2c0d4aaaabbbbe7',
	state: 'running',
	health: 'healthy',
	restarts: 0,
	startedAt: iso(3_600_000),
	release: null,
	oomKilled: false,
	cpu: 10,
	mem: mem * MIB,
	memLimit: 1024 * MIB,
	netRx: 1,
	netTx: 2,
	blkRead: 3,
	blkWrite: 4,
});
const frame = (
	server: string,
	ram: number,
	names: string[],
	links: { from: string; to: string; port: number; connections: number }[] = [],
) => ({
	v: 1 as const,
	server,
	environment: 'production',
	at: iso(0),
	seq: 3,
	host: {
		cores: [10, 20],
		cpu: 15,
		memTotal: 4 * GIB,
		memUsed: (ram / 100) * 4 * GIB,
		diskTotal: 80 * GIB,
		diskUsed: 20 * GIB,
		netRx: 1,
		netTx: 2,
		load1: 0.3,
		uptimeS: 9,
	},
	containers: names.map((n) => box(n, n === 'worker' ? 990 : 200)),
	links,
});
const agent = (server: string, f: ReturnType<typeof frame> | null, over: Partial<AgentSeen> = {}): AgentSeen => ({
	environment: 'production',
	server,
	enrolledAt: iso(86_400_000),
	lastAt: f ? iso(0) : null,
	silent: false,
	frame: f as AgentSeen['frame'],
	...over,
});
const THREE = [
	agent(
		'web-1',
		frame(
			'web-1',
			41,
			['edge', 'shop-1', 'release-console-agent'],
			[{ from: 'saha-textile-edge', to: 'saha-textile-shop-1', port: 4000, connections: 3 }],
		),
		{ silent: true },
	),
	agent('app-1', frame('app-1', 90, ['api-1', 'worker'])),
	agent('db-1', frame('db-1', 63, ['mongo', 'redis'])),
];
const PRODUCTION = { name: 'production', label: 'Production', cloudId: 'do-1' };

function makeApi(agents: AgentSeen[] | null = THREE) {
	return {
		agents: vi.fn(() => (agents ? Promise.resolve({ agents, everyMs: 2000 }) : new Promise(() => undefined))),
		agentHistory: vi.fn(async (_e: string, server: string, container: string | null, names: string[]) =>
			names.map((name) => ({
				source: container ? `container:${container}` : 'server',
				name,
				points: pair(server.length),
			})),
		),
		agentContainersHistory: vi.fn(async () => []),
		serverState: vi.fn(async () => ({
			environment: 'production',
			machine: {
				state: 'none',
				message: 'No server named saha-textile-production yet.',
				cpuPercent: null,
				memoryPercent: null,
				diskPercent: null,
			},
			shop: { state: 'ok', message: '', queues: [] },
			containers: { state: 'none', message: 'not answering', items: [] },
			readAt: iso(0),
		})),
		serverLogs: vi.fn(async () => ({ service: 'api', sinceMinutes: 60, lines: [] })),
		alerts: vi.fn(async () => ({
			firing: [
				{
					id: 7,
					rule: 'container-memory',
					subject: 'production/app-1/saha-textile-worker',
					level: 'amber',
					title: 'worker at 97%',
					detail: '',
					firedAt: iso(1000),
					resolvedAt: null,
				},
			],
			recent: [],
		})),
		requests: vi.fn(async () => ({ series: [] })),
		docker: vi.fn(async () => null),
		mac: vi.fn(async () => null),
		jobs: vi.fn(async () => []),
		history: vi.fn(async () => []),
		containersHistory: vi.fn(async () => []),
		cores: vi.fn(async () => ({ cores: [] })),
		disk: vi.fn(async () => null),
		links: vi.fn(async () => ({ links: [] })),
		traces: vi.fn(async () => ({ state: 'off', message: '', services: [], traces: [], edges: [] })),
		consoleMode: vi.fn(async () => ({ mode: 'mac', helper: true })),
		helper: vi.fn(async () => ({ reachable: true })),
	};
}
let api = makeApi();
let navigate = vi.fn(async () => true);

function draw<T>(
	type: Type<T>,
	phone: boolean,
	query: Record<string, string> = {},
	envs: object[] = [PRODUCTION],
	env = 'production',
): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	navigate = vi.fn(async () => true);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate } },
			{ provide: ActivatedRoute, useValue: { queryParamMap: new BehaviorSubject(convertToParamMap(query)) } },
			{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => true } },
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
const said = (f: ComponentFixture<unknown>) => el(f).textContent?.replace(/\s+/g, ' ') ?? '';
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
});

describe('Fleet Command on several servers (D2.1, P1)', { timeout: 20_000 }, () => {
	it('draws a card a server, the honeycomb by server, CPU by server, and opens a server or a cell', async () => {
		const f = draw(FleetScreen, false);
		await settle(f, () => expect(texts(f, '.xcard .nm')).toEqual(['app-1', 'db-1', 'web-1 SILENT']));
		expect(el(f).querySelector('.xtitle small')?.textContent).toContain('Saha Textile · Production · 3 servers');
		expect(said(f)).toContain('every container, grouped by server · colour = load');
		expect(said(f)).toContain('their agents · every 2 s');
		expect(texts(f, '.xhexg b')).toEqual(['app-1', 'db-1', 'web-1']);
		expect([...el(f).querySelectorAll('.xcard')].map((c) => c.classList.contains('hot'))).toEqual([
			true,
			false,
			false,
		]);
		expect(el(f).querySelectorAll('.xcard .xdot')[2]?.className).toContain('r');
		expect(texts(f, '.xrow.c5 .xk .n')[3]).toContain('7');
		await settle(f, () => expect(texts(f, '.xh .xm')).toEqual(['● app-1', '● db-1', '● web-1']));
		expect(el(f).querySelector('.xrow.c2:last-child .xh')?.textContent).toContain('CPU by server');
		for (const s of ['app-1', 'db-1', 'web-1'])
			expect(api.agentHistory).toHaveBeenCalledWith('production', s, null, ['cpu'], 60);
		// A card opens its server; a cell opens its container on its server.
		click(f, el(f).querySelectorAll('.xcard')[1]);
		expect(went()?.[1]).toMatchObject({ queryParams: { server: 'db-1' } });
		const cells = el(f).querySelectorAll('.xhexg')[1]?.querySelectorAll('g[role="button"]');
		click(f, cells?.[0]);
		expect(went()?.[1]).toMatchObject({ queryParams: { server: 'db-1', container: 'saha-textile-mongo' } });
		expect(said(f)).not.toContain('Link its agent');
	});

	it('on the phone draws a card a server, with its containers and CPU', async () => {
		const f = draw(FleetScreen, true);
		await settle(f, () => expect(texts(f, '.xcard .nm')).toEqual(['app-1', 'db-1', 'web-1 SILENT']));
		expect(texts(f, '.xcard .sub')).toEqual([
			'2 containers · CPU 15%',
			'2 containers · CPU 15%',
			'3 containers · CPU 15%',
		]);
		enter(f, el(f).querySelectorAll('.xcard')[0]);
		expect(went()?.[1]).toMatchObject({ queryParams: { server: 'app-1' } });
	});

	it('names one server alone, with its agent', async () => {
		api = makeApi([THREE[1] as AgentSeen]);
		// Its history not read yet: no line rather than a made-up one.
		api.agentHistory.mockResolvedValue([]);
		const f = draw(FleetScreen, false);
		await settle(f, () => expect(said(f)).toContain('its agent · every 2 s'));
		await settle(f, () => expect(api.agentHistory).toHaveBeenCalled());
		expect(el(f).querySelector('.xtitle small')?.textContent).toContain('Production · app-1');
		expect(said(f)).toContain('every container on app-1 · colour = load');
	});
});

describe('Fleet’s Servers card while agents are not linked or not sending (D1, P-a)', { timeout: 20_000 }, () => {
	it('offers to link the environment’s server, on a desktop and on the phone', async () => {
		api = makeApi([]);
		const f = draw(FleetScreen, false);
		await settle(f, () => expect(texts(f, '.xcard .nm')).toEqual(['Production server NO AGENT']));
		expect(said(f)).toContain(
			'Its agent is not linked: lines over time, cores, connections and its own alerts start once it sends.',
		);
		click(
			f,
			[...el(f).querySelectorAll('.xbtn.p')].find((b) => b.textContent?.includes('Link its agent')),
		);
		const link = f.debugElement.query(By.directive(AgentLink))?.componentInstance as AgentLink;
		expect(link.environment()).toBe('production');
		link.closed.emit();
		f.detectChanges();
		expect(f.debugElement.query(By.directive(AgentLink))).toBeNull();
		enter(
			f,
			[...el(f).querySelectorAll('.xbtn.p')].find((b) => b.textContent?.includes('Link its agent')),
		);
		expect(f.debugElement.query(By.directive(AgentLink))).not.toBeNull();
		const p = draw(FleetScreen, true);
		await settle(p, () => expect(texts(p, '.xcard .nm')).toEqual(['Production server NO AGENT']));
		expect(said(p)).toContain('Lines over time, cores, connections and its own alerts start once its agent sends.');
		click(
			p,
			[...el(p).querySelectorAll('.xbtn.p')].find((b) => b.textContent?.includes('Link its agent')),
		);
		expect(p.debugElement.query(By.directive(AgentLink))).not.toBeNull();
		enter(
			p,
			[...el(p).querySelectorAll('.xbtn.p')].find((b) => b.textContent?.includes('Link its agent')),
		);
	});

	it('says nothing about agents until they are read', async () => {
		api = makeApi(null);
		const f = draw(FleetScreen, false);
		await settle(f, () => expect(texts(f, '.xcard .nm')).toEqual(['Production server']));
		expect(said(f)).not.toContain('Link its agent');
	});

	it('draws a linked server waiting for its first frame, and one silent, with how it starts', async () => {
		api = makeApi([
			THREE[1] as AgentSeen,
			agent('new', null),
			agent('quiet', null, { lastAt: iso(600_000), silent: true }),
			agent('later', null, { lastAt: iso(60_000) }),
		]);
		const f = draw(FleetScreen, false);
		await settle(f, () =>
			expect(texts(f, '.xcard .nm')).toEqual(['app-1', 'later WAITING', 'new WAITING', 'quiet SILENT']),
		);
		expect(texts(f, '.xcard .sub')).toEqual([
			'RAM 90% · disk 25% · CPU 15%',
			'Linked: waiting for its next frame.',
			'Linked: waiting for its first frame.',
			`Silent since ${new Date(iso(600_000)).toTimeString().slice(0, 8)}.`,
		]);
		expect(said(f)).toContain('It starts with Production’s next deploy, which reads the key from Infisical.');
		expect(el(f).querySelector('.xp .xlog')).toBeNull();
		expect(said(f)).not.toContain('by hand');
		// A server not sending has nothing to open.
		const calls = navigate.mock.calls.length;
		click(f, el(f).querySelectorAll('.xcard')[2]);
		expect(navigate.mock.calls.length).toBe(calls);
		expect(el(f).querySelectorAll('.xcard')[2]?.getAttribute('role')).toBeNull();
		click(
			f,
			[...el(f).querySelectorAll('.xbtn.p')].find((b) => b.textContent?.includes('Open Live deploy')),
		);
		expect(went()).toEqual([['/p', 'p1', 'r', 'r1', 'deploy'], { queryParams: { tab: 'production' } }]);
		const p = draw(FleetScreen, true);
		await settle(p, () => expect(said(p)).toContain('Open Live deploy'));
		enter(
			p,
			[...el(p).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Open Live deploy')),
		);
		expect(went()).toEqual([['/p', 'p1', 'r', 'r1', 'deploy'], { queryParams: { tab: 'production' } }]);
	});
});

describe('Fleet › one server of several, by its name', { timeout: 20_000 }, () => {
	it('opens the server and its container that the address names', async () => {
		const s = draw(FleetScreen, false, { server: 'db-1' });
		await settle(s, () => expect(el(s).querySelector('.xtitle')?.textContent).toContain('db-1'));
		await settle(s, () =>
			expect(api.agentContainersHistory).toHaveBeenCalledWith(
				'production',
				'db-1',
				['cpu', 'mem', 'net_rx_rate', 'net_tx_rate'],
				60,
				60,
			),
		);
		const c = draw(FleetScreen, false, { server: 'app-1', container: 'saha-textile-worker' });
		await settle(c, () => expect(said(c)).toContain('worker at 97%'));
		expect(el(c).querySelector('.xtitle small')?.textContent).toContain('‹ app-1');
		const p4 = draw(FleetScreen, true, { server: 'web-1', list: 'containers' });
		await settle(p4, () => expect(el(p4).querySelector('.xback')?.textContent).toContain('web-1'));
		// A name no server sends as, and no name: the first server.
		const other = draw(FleetScreen, false, { server: 'Not A Name!' });
		await settle(other, () => expect(texts(other, '.xcard .nm')[0]).toBe('app-1'));
		const first = draw(FleetScreen, false, { container: 'saha-textile-redis' });
		await settle(first, () => expect(el(first).querySelector('.xtitle small')?.textContent).toContain('‹ app-1'));
	});
});

describe('Run › Servers › Live map on several servers (D2.2, P2)', { timeout: 20_000 }, () => {
	it('draws a box a server, shows a box’s vitals from its own server, and opens its container there', async () => {
		const m = draw(FleetMap, false);
		await settle(m, () => expect(texts(m, 'svg > text').slice(0, 3)).toEqual(['WEB-1', 'APP-1 · RAM 97%', 'DB-1']));
		click(
			m,
			[...el(m).querySelectorAll('g[role="button"]')].find((g) => g.textContent?.includes('mongo')),
		);
		await settle(m, () =>
			expect(el(m).querySelector('.xrow > .xp:last-child .xh')?.textContent).toContain('mongo'),
		);
		await settle(m, () =>
			expect(api.agentHistory).toHaveBeenCalledWith('production', 'db-1', 'saha-textile-mongo', ['cpu'], 60),
		);
		click(
			m,
			[...el(m).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Open container')),
		);
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'fleet'],
			{ queryParams: { server: 'db-1', container: 'saha-textile-mongo' } },
		]);
		const p = draw(FleetMap, true);
		await settle(p, () => expect(texts(p, '.xhexg b')).toEqual(['app-1', 'db-1', 'web-1']));
		expect(said(p)).toContain('worker');
		click(p, el(p).querySelectorAll('.xhexg')[2]?.querySelectorAll('g[role="button"]')[1]);
		expect(said(p)).toContain('shop-1');
		click(p, el(p).querySelector('.xp b[role="link"]'));
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'fleet'],
			{ queryParams: { server: 'web-1', container: 'saha-textile-shop-1' } },
		]);
	});

	it('keys one server’s boxes by its name, and opens its containers there', async () => {
		api = makeApi([THREE[0] as AgentSeen]);
		const m = draw(FleetMap, false);
		await settle(m, () => expect(texts(m, 'svg > text')).toContain('WEB · WEB-1'));
		await settle(m, () => expect(el(m).querySelector('.xrow > .xp:last-child .xh')?.textContent).toContain('edge'));
		click(
			m,
			[...el(m).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Open container')),
		);
		expect(went()?.[1]).toEqual({ queryParams: { server: 'web-1', container: 'saha-textile-edge' } });
	});
});

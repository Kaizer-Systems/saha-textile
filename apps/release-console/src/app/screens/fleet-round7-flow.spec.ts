import { type Type, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetMap } from './fleet-map';
import { FleetScreen } from './fleet-screen';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleLink } from '../data/console-link';
import { ConsoleState } from '../data/console-state';

import type { AgentSeen, LayoutView } from '@saha-textile/release-console-contracts';

/**
 * The round-7 brief's Fleet, Live map and Server page pieces: the live state (part D), accepted warnings (part B),
 * Tools in the switch (Q11 A), and the Server page's region, system and Docker tags (Q6 A, Q7 A).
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
	environment = 'production',
) => ({
	v: 1 as const,
	server,
	environment,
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
		os: 'Ubuntu 24.04',
		docker: '29.1.2',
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

/** The saved layout: db-1 (or the one server) holds mongo and redis with no volume, accepted in writing on 7 Dec. */
const VOL = (server: string) => `mongo and redis on ${server} would sit on a server with no attached volume.`;
const layoutOf = (servers: Record<string, string[]>, accepted: string[]): LayoutView =>
	({
		plan: {
			layout: { servers: Object.fromEntries(Object.entries(servers).map(([n, parts]) => [n, { parts }])) },
			plan: {
				findings: accepted.map((server, i) => ({
					check: i ? 'server-memory' : 'data-volume',
					level: 'warn',
					wording: i ? `The parts on ${server} would need more memory than it has.` : VOL(server),
					why: '',
					accepted: {
						check: i ? 'server-memory' : 'data-volume',
						by: 'owner',
						date: '2026-12-07',
						reason: 'Staging keeps its data on the droplet until launch.',
						warning: i ? '' : VOL(server),
					},
				})),
			},
		},
	}) as unknown as LayoutView;
let layout: LayoutView | null = layoutOf({ 'web-1': ['shop'], 'app-1': ['api'], 'db-1': ['mongo', 'redis'] }, ['db-1']);
let tools: AgentSeen[] = [];

function makeApi(agents: AgentSeen[] | null = THREE) {
	return {
		agents: vi.fn((env: string) =>
			env === 'tools'
				? Promise.resolve({ agents: tools, everyMs: 2000 })
				: agents
					? Promise.resolve({ agents, everyMs: 2000 })
					: new Promise(() => undefined),
		),
		layout: vi.fn(async () =>
			layout ? { state: 'ok', readAt: iso(0), data: layout } : { state: 'error', message: 'no' },
		),
		droplets: vi.fn(async () => ({
			state: 'ok',
			readAt: iso(0),
			data: [{ name: 'app-1', region: 'blr1' }],
		})),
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
		agentRequests: vi.fn(async () => ({ series: [] })),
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
/** The console's live state, set by each test (round-7 brief part D). */
const link = {
	state: signal<'live' | 'reconnecting' | 'signin'>('live'),
	lastSeenWords: signal('06:01:54'),
	watch: () => () => undefined,
	reload: vi.fn(),
};
let repo: object | null = null;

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
			{ provide: ConsoleLink, useValue: link },
			{
				provide: ConsoleContext,
				useValue: {
					project: () => ({ name: 'Saha Textile' }),
					environments: () => envs,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => repo,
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

const LOCAL = { name: 'local', label: 'Local', cloudId: null };
const STAGING = { name: 'staging', label: 'Staging', cloudId: 'do-1' };
const ONE = [agent('db-1', frame('db-1', 63, ['mongo', 'redis', 'api-1']))];
const TOOLS = agent('saha-textile-tools', frame('saha-textile-tools', 48, ['release-console', 'tunnel'], [], 'tools'), {
	environment: 'tools',
});

afterEach(() => {
	vi.unstubAllGlobals();
	api = makeApi();
	link.state.set('live');
	layout = layoutOf({ 'web-1': ['shop'], 'app-1': ['api'], 'db-1': ['mongo', 'redis'] }, ['db-1']);
	tools = [];
	repo = null;
});

describe('Fleet: accepted warnings stay in sight (round-7 brief B-D2, B-P1)', { timeout: 20_000 }, () => {
	it('the server card’s amber pill with its hover, the containers’ line, and the Events line', async () => {
		const f = draw(FleetScreen, false);
		await settle(f, () =>
			expect(texts(f, '.xcard .nm')).toEqual(['app-1', 'db-1 ACCEPTED WARNING', 'web-1 SILENT']),
		);
		const pill = el(f).querySelector('.xcard .xpill.ta') as HTMLElement;
		expect(pill.getAttribute('title')).toBe('mongo and redis with no attached volume · accepted 7 Dec');
		expect(api.layout).toHaveBeenCalledWith('p1', 'r1', 'production');
		expect(texts(f, '.xrow.c5 .xk .d')[3]).toBe('1 accepted warning');
		await settle(f, () =>
			expect(texts(f, '.xev span:last-child')).toContain(
				'accepted in writing: no attached volume for mongo and redis',
			),
		);
		const line = [...el(f).querySelectorAll('.xev')].find((e) => e.textContent?.includes('accepted in writing'));
		expect(line?.querySelector('.xdot')?.classList.contains('a')).toBe(true);
		// On the day it was accepted, in place of the time.
		expect(line?.querySelector('time')?.textContent).toBe('7 Dec');
		// Two warnings accepted: counted, each in Events.
		layout = layoutOf({ 'db-1': ['mongo', 'redis'], 'app-1': ['api'] }, ['db-1', 'app-1']);
		const two = draw(FleetScreen, false);
		await settle(two, () => expect(texts(two, '.xrow.c5 .xk .d')[3]).toBe('2 accepted warnings'));
		expect(texts(two, '.xcard .nm')).toEqual(['app-1 ACCEPTED WARNING', 'db-1 ACCEPTED WARNING', 'web-1 SILENT']);
		await settle(two, () =>
			expect(texts(two, '.xev span:last-child')).toContain(
				'accepted in writing: the parts on app-1 need more memory than it has',
			),
		);
		// No layout to read, or this Mac: nothing accepted shows.
		layout = null;
		const none = draw(FleetScreen, false);
		await settle(none, () => expect(texts(none, '.xcard .nm')).toEqual(['app-1', 'db-1', 'web-1 SILENT']));
		expect(texts(none, '.xrow.c5 .xk .d')[3]).toBe('all healthy');
	});

	it('on the phone: the orb’s line says 1 accepted in amber, and the card carries the pill', async () => {
		api = makeApi(ONE);
		layout = layoutOf({ 'db-1': ['mongo', 'redis', 'api'] }, ['db-1']);
		const f = draw(FleetScreen, true);
		await settle(f, () => expect(texts(f, '.xcard .nm')).toEqual(['db-1 ACCEPTED WARNING']));
		const words = el(f).querySelectorAll('.xp svg text')[1];
		expect(words?.textContent).toBe('1 accepted');
		expect(words?.getAttribute('fill')).toBe('#ffb547');
		expect(el(f).querySelector('.xcard .xpill.ta')?.getAttribute('title')).toBe(
			'mongo and redis with no attached volume · accepted 7 Dec',
		);
	});
});

describe('Fleet’s live state and Watch mode (round-7 brief D-P1, D-P2, D-D1)', { timeout: 20_000 }, () => {
	it('on a desktop: Watch mode beside the time range; RECONNECTING · LAST SEEN, its line, the figures dimmed', async () => {
		const f = draw(FleetScreen, false);
		await settle(f, () => expect(texts(f, '.xtop .xlive')).toEqual(['LIVE · 2 s']));
		expect(texts(f, '.xtop [role="switch"]')).toEqual(['Watch mode · off']);
		link.state.set('reconnecting');
		f.detectChanges();
		expect(texts(f, '.xtop .xpill.ta')).toEqual(['RECONNECTING · LAST SEEN 06:01:54']);
		expect(el(f).querySelector('.xtop .xlive')).toBeNull();
		expect(texts(f, '.xmain > .xm.ta')).toEqual([
			'The console stopped answering at 06:01:54. These are the figures as they were then; nothing is stored on this device. It tries again by itself.',
		]);
		expect([...el(f).querySelectorAll('.xmain > .xrow')].map((r) => (r as HTMLElement).style.opacity)).toEqual([
			'0.45',
			'0.45',
			'0.45',
		]);
		link.state.set('live');
		f.detectChanges();
		expect(el(f).querySelector('.xmain > .xm.ta')).toBeNull();
		expect((el(f).querySelector('.xmain > .xrow') as HTMLElement).style.opacity).toBe('');
	});

	it('on the phone: the amber pill and its line under the switch while it reconnects, else Watch mode', async () => {
		const f = draw(FleetScreen, true, {}, [PRODUCTION, STAGING]);
		await settle(f, () => expect(texts(f, '.xcard .nm').length).toBe(3));
		expect(texts(f, 'rc-fleet-watch [role="switch"]')).toEqual(['Watch mode · off']);
		link.state.set('reconnecting');
		f.detectChanges();
		expect(texts(f, '.xpill.ta')[0]).toBe('RECONNECTING');
		expect(texts(f, '.xm.ta')).toContain('Reconnecting · last seen 06:01:54 · figures held, not stored');
		expect(el(f).querySelector('rc-fleet-watch [role="switch"]')).toBeNull();
		expect((el(f).querySelector('.xp') as HTMLElement).style.opacity).toBe('0.45');
		expect([...el(f).querySelectorAll('.xcard')].every((c) => (c as HTMLElement).style.opacity === '0.45')).toBe(
			true,
		);
	});
});

describe('Tools in the switch (round-7 brief Q11 A)', { timeout: 20_000 }, () => {
	it('joins the phone’s switch once its agent is linked, four entries each on one line, and reads its agent', async () => {
		tools = [TOOLS];
		const f = draw(FleetScreen, true, {}, [LOCAL, STAGING, PRODUCTION], 'tools');
		await settle(f, () => expect(texts(f, '.xseg span')).toEqual(['Local', 'Staging', 'Prod', 'Tools']));
		expect(
			[...el(f).querySelectorAll('.xseg span')].every((s) => (s as HTMLElement).style.whiteSpace === 'nowrap'),
		).toBe(true);
		expect(el(f).querySelector('.xseg span.on')?.textContent?.trim()).toBe('Tools');
		await settle(f, () => expect(texts(f, '.xcard .nm')).toEqual(['saha-textile-tools']));
		// The tools server has no observer: only its agent.
		expect(api.serverState).not.toHaveBeenCalled();
		const d = draw(FleetScreen, false, {}, [LOCAL, STAGING, PRODUCTION], 'tools');
		await settle(d, () =>
			expect(el(d).querySelector('.xtitle small')?.textContent).toBe('Saha Textile · Tools · saha-textile-tools'),
		);
		// Linked, not sending yet: how it starts, in Tools' own words.
		tools = [{ ...TOOLS, lastAt: null, frame: null }];
		const waiting = draw(FleetScreen, false, {}, [PRODUCTION], 'tools');
		await settle(waiting, () => expect(said(waiting)).toContain('It starts with Tools’s next deploy'));
		// Not linked: three entries, no wrapping rule.
		tools = [];
		const three = draw(FleetScreen, true, {}, [LOCAL, STAGING, PRODUCTION], 'local');
		await settle(three, () => expect(texts(three, '.xseg span')).toEqual(['Local', 'Staging', 'Prod']));
		expect((el(three).querySelector('.xseg span') as HTMLElement).style.whiteSpace).toBe('');
	});
});

describe('the Live map’s accepted warning (round-7 brief B-D3)', { timeout: 20_000 }, () => {
	it('outlines the part’s box in amber with its pill; the pill opens the warning, its reason, how it ends, Open Layout', async () => {
		api = makeApi(ONE);
		layout = layoutOf({ 'db-1': ['mongo', 'redis', 'api'] }, ['db-1', 'db-1']);
		const f = draw(FleetMap, false);
		await settle(f, () =>
			expect(el(f).querySelectorAll('svg g[role="button"][aria-label^="Show the accepted"]').length).toBe(2),
		);
		const pills = [...el(f).querySelectorAll('svg g[aria-label^="Show the accepted"]')];
		expect(pills.map((p) => p.getAttribute('aria-label'))).toEqual([
			'Show the accepted warning on APP · DB-1',
			'Show the accepted warning on DATA · DB-1',
		]);
		expect(pills[1]?.querySelector('text')?.textContent?.trim()).toBe('ACCEPTED WARNING');
		expect(pills[1]?.querySelector('rect')?.getAttribute('stroke')).toBe('#ffb547');
		// The box is 110 wider for its pill (B-D3: 300, not 190), and drawn in amber.
		const boxes = [...el(f).querySelectorAll('svg g[fill="none"] rect')];
		expect(boxes.map((b) => b.getAttribute('width'))).toEqual(['300', '300']);
		expect(boxes.map((b) => b.getAttribute('stroke'))).toEqual(['rgba(255,181,71,.5)', 'rgba(255,181,71,.5)']);
		click(f, pills[1]);
		expect(texts(f, '.xrow > .xp:last-child .xh')).toEqual(['DATA · DB-1 ACCEPTED WARNING']);
		expect(texts(f, '.xrow > .xp:last-child dl.xkv dt')).toEqual([
			'warning',
			'accepted',
			'reason',
			'ends',
			'warning',
			'accepted',
			'reason',
			'ends',
		]);
		expect(texts(f, '.xrow > .xp:last-child dl.xkv dd').slice(0, 4)).toEqual([
			'mongo and redis with no attached volume',
			'7 Dec, in writing',
			'Staging keeps its data on the droplet until launch.',
			'on its own, once a volume is attached',
		]);
		const open = [...el(f).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Open Layout'));
		click(f, open);
		expect(went()).toEqual([['/p', 'p1', 'r', 'r1', 'layout']]);
		enter(f, open);
		expect(navigate).toHaveBeenCalledTimes(2);
		// The app box's pill holds only the warning about its own parts.
		enter(f, pills[0]);
		expect(texts(f, '.xrow > .xp:last-child dl.xkv dt')).toEqual(['warning', 'accepted', 'reason', 'ends']);
		// Choosing a container shows its vitals again.
		click(
			f,
			el(f).querySelector(
				'svg g[aria-label^="Show saha-textile"], svg g[aria-label^="Show api"], svg g[aria-label^="Show "]:not([aria-label^="Show the"])',
			),
		);
		expect(texts(f, '.xrow > .xp:last-child .xh')[0]).not.toContain('ACCEPTED WARNING');
	});

	it('on several servers marks the server’s box; RECONNECTING and Watch mode as on Fleet', async () => {
		const f = draw(FleetMap, false);
		await settle(f, () =>
			expect(
				[...el(f).querySelectorAll('svg g[aria-label^="Show the accepted"]')].map((p) =>
					p.getAttribute('aria-label'),
				),
			).toEqual(['Show the accepted warning on DB-1']),
		);
		click(f, el(f).querySelector('svg g[aria-label^="Show the accepted"]'));
		expect(texts(f, '.xrow > .xp:last-child .xh')).toEqual(['DB-1 ACCEPTED WARNING']);
		expect(texts(f, '.xtop [role="switch"]')).toEqual(['Watch mode · off']);
		link.state.set('reconnecting');
		f.detectChanges();
		expect(texts(f, '.xtop .xpill.ta')).toEqual(['RECONNECTING · LAST SEEN 06:01:54']);
		expect(texts(f, '.xmain > .xm.ta')[0]).toContain('The console stopped answering at 06:01:54.');
		expect((el(f).querySelector('.xmain > .xrow') as HTMLElement).style.opacity).toBe('0.45');
		const phone = draw(FleetMap, true);
		await settle(phone, () => expect(texts(phone, '.row [role="switch"]')).toEqual(['Watch mode · off']));
	});
});

describe('the Server page’s title tags (round-7 brief Q6 A, Q7 A)', { timeout: 20_000 }, () => {
	it('names its region from DigitalOcean, its system and Docker’s major version, from its agent', async () => {
		repo = { cloud: [{ id: 'do-1', vendor: 'digitalocean' }] };
		const f = draw(FleetScreen, false, { server: 'app-1' });
		await settle(f, () => expect(texts(f, '.xtop .xtag')[0]).toBe('blr1'));
		expect(api.droplets).toHaveBeenCalledWith('p1', 'r1', 'do-1');
		expect(texts(f, '.xtop .xtag')).toEqual(expect.arrayContaining(['Ubuntu 24.04', 'Docker 29']));
		// A server with no droplet of its name, or no DigitalOcean answer: its cloud.
		const db = draw(FleetScreen, false, { server: 'db-1' });
		await settle(db, () => expect(texts(db, '.xtop .xtag')).toEqual(expect.arrayContaining(['Docker 29'])));
		expect(texts(db, '.xtop .xtag')[0]).toBe('DigitalOcean');
		api.droplets.mockResolvedValue({ state: 'error', message: 'no' } as never);
		const down = draw(FleetScreen, false, { server: 'app-1' });
		await settle(down, () => expect(texts(down, '.xtop .xtag')).toEqual(expect.arrayContaining(['Ubuntu 24.04'])));
		expect(texts(down, '.xtop .xtag')[0]).toBe('DigitalOcean');
		// No DigitalOcean slot: nothing asked.
		repo = { cloud: [] };
		api = makeApi();
		const bare = draw(FleetScreen, false, { server: 'app-1' });
		await settle(bare, () => expect(texts(bare, '.xtop .xtag')[0]).toBe('DigitalOcean'));
		expect(api.droplets).not.toHaveBeenCalled();
	});
});

describe('an ended Cloudflare Access sign-in on Fleet and the Live map (review R7 L5)', { timeout: 20_000 }, () => {
	it('says so, holds the figures, and offers Reload instead of trying again by itself', async () => {
		const f = draw(FleetScreen, false);
		await settle(f, () => expect(texts(f, '.xtop .xlive')).toEqual(['LIVE · 2 s']));
		link.state.set('signin');
		f.detectChanges();
		expect(texts(f, '.xtop .xpill.ta')).toEqual(['SIGN IN AGAIN · LAST SEEN 06:01:54']);
		expect(said(f)).toContain('Your sign-in to the console’s server (Cloudflare Access) has ended');
		expect(said(f)).not.toContain('It tries again by itself.');
		expect((el(f).querySelector('.xmain > .xrow') as HTMLElement).style.opacity).toBe('0.45');
		const reload = () => [...el(f).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Reload'));
		click(f, reload());
		enter(f, reload());
		expect(link.reload).toHaveBeenCalledTimes(2);
		const phone = draw(FleetScreen, true);
		await settle(phone, () => expect(texts(phone, '.xpill.ta')[0]).toBe('SIGN IN AGAIN'));
		expect(said(phone)).toContain(
			'Signed out of the console’s server · last seen 06:01:54 · figures held, not stored',
		);
		const again = [...el(phone).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Reload'));
		click(phone, again);
		enter(phone, again);
		expect(link.reload).toHaveBeenCalledTimes(4);
		expect(el(phone).querySelector('rc-fleet-watch')).toBeNull();
		const map = draw(FleetMap, false);
		await settle(map, () => expect(texts(map, '.xtop .xpill.ta')).toEqual(['SIGN IN AGAIN · LAST SEEN 06:01:54']));
		const mapReload = [...el(map).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Reload'));
		click(map, mapReload);
		enter(map, mapReload);
		expect(link.reload).toHaveBeenCalledTimes(6);
		link.reload.mockClear();
	});
});

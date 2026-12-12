import { type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FleetMap } from './fleet-map';
import { FleetRestart } from './fleet-restart';
import { FleetScreen } from './fleet-screen';
import { newest } from './fleet-server';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';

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

/** Draws a Fleet component at phone or desktop size, at an address with these query parameters. */
function draw<T>(
	type: Type<T>,
	phone: boolean,
	query: Record<string, string> = {},
	env = 'local',
): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	navigate = vi.fn(async () => true);
	params = new BehaviorSubject(convertToParamMap(query));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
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

// Each test draws a whole screen: a busy machine needs more than Vitest's 5 s.
describe('Fleet Command on this computer (D2.1, P1)', { timeout: 20_000 }, () => {
	it('draws its own title row and ranges, the figures, the honeycomb with Restarts, and opens this Mac and a container', async () => {
		const f = draw(FleetScreen, false);
		// The alerts and run, and Docker's events: each container's last start (D2.1 "Docker and releases").
		await settle(f, () => expect(el(f).querySelectorAll('.xev').length).toBe(5));
		expect(texts(f, '.xev span:last-child')).toContain('api restarted · out of memory');
		expect(texts(f, '.xev span:last-child')).toContain('edge started · image nginx:1.30');
		expect(el(f).querySelector('.xrow.c2:last-child .xp:last-child .xh small')?.textContent).toBe(
			'Docker and releases',
		);
		expect(el(f).querySelector('.xtitle')?.textContent).toContain('Saha Textile · Local · this Mac');
		expect(texts(f, '.xrow.c5 .xk .l')).toEqual([
			'Requests / s',
			'p95 response',
			'Errors',
			'Containers',
			'Open alerts',
		]);
		expect(el(f).querySelector('.xcard.hot .sub.ta')?.textContent).toContain('RAM 94%');
		expect(texts(f, '.xhex text')).toEqual(['api', 'edge', 'worker']);
		// The time range reads the chosen span and compares with it.
		click(
			f,
			[...el(f).querySelectorAll('.xtop .xseg span')].find((s) => s.textContent?.trim() === '24h'),
		);
		await settle(f, () => expect(api.requests).toHaveBeenCalledWith(1440));
		expect(api.history).toHaveBeenCalledWith('mac', ['cpu'], 1440);
		enter(
			f,
			[...el(f).querySelectorAll('.xtop .xseg span')].find((s) => s.textContent?.trim() === '15m'),
		);
		expect(el(f).querySelector('.xh small')?.textContent).toBeTruthy();
		// A range from outside the chips (the components sweep sets any value) reads the last hour.
		const home = f.debugElement.query((d) => d.name === 'rc-fleet-home').componentInstance as {
			range: { set(v: string): void };
		};
		home.range.set('2w');
		await settle(f, () => expect(api.requests).toHaveBeenLastCalledWith(60));
		// The honeycomb's third view: a restarted container is hot.
		const restarts = [...el(f).querySelectorAll('.xh .xseg span')][2] as HTMLElement;
		click(f, restarts);
		expect(restarts.classList).toContain('on');
		enter(f, [...el(f).querySelectorAll('.xh .xseg span')][0]);
		expect(el(f).querySelector('.xhex title')?.textContent).toContain('restarts 2');
		// A cell opens its container; the server card opens this Mac.
		el(f).querySelector('.xhex g')?.dispatchEvent(new MouseEvent('click'));
		expect(went()?.[1]).toMatchObject({ queryParams: { server: 'mac', container: 'saha-textile-api' } });
		click(f, el(f).querySelector('.xcard[role="link"]'));
		expect(went()?.[1]).toMatchObject({ queryParams: { server: 'mac' }, queryParamsHandling: 'merge' });
		enter(f, el(f).querySelector('.xcard[role="link"]'));
		expect(el(f).querySelector('.xev .xdot[style]')?.getAttribute('style')).toContain('var(--v)');
	});

	it('says when nothing has happened, and on the phone draws the orb, the switch, three figures and this Mac', async () => {
		api.alerts.mockResolvedValue({ firing: [], recent: [] });
		api.jobs.mockResolvedValue([]);
		api.mac.mockResolvedValue({
			cpu: { used: 5 },
			memory: { used: GIB, total: 10 * GIB },
			disk: null,
			load: null,
			cpus: null,
		} as never);
		api.docker.mockResolvedValue({ ...docker(), containers: [docker().containers[1] as never] });
		const desk = draw(FleetScreen, false);
		await settle(desk, () => expect(el(desk).textContent).toContain('Nothing has happened yet.'));
		expect(el(desk).querySelector('.xcard.hot')).toBeNull();
		const phone = draw(FleetScreen, true);
		await settle(phone, () => expect(el(phone).querySelector('svg text')?.textContent).toBe('1/1'));
		expect(texts(phone, '.xk .l')).toEqual(['req/s', 'p95 ms', 'errors']);
		expect(texts(phone, '.xcard .sub')).toEqual(['1 container · CPU 5%']);
		expect(texts(phone, '.xseg span')).toEqual(['Local', 'Staging', 'Prod', 'Dev']);
		const staging = [...el(phone).querySelectorAll('.xseg span')][1] as HTMLElement;
		click(phone, staging);
		expect(TestBed.inject(ConsoleState).environment()).toBe('staging');
		enter(phone, [...el(phone).querySelectorAll('.xseg span')][0]);
		expect(TestBed.inject(ConsoleState).environment()).toBe('local');
		click(phone, el(phone).querySelector('.xcard'));
		expect(went()?.[1]).toMatchObject({ queryParams: { server: 'mac' } });
		enter(phone, el(phone).querySelector('.xcard'));
	});

	it('on the phone, names the containers in the plural and leaves the switch out with one environment', async () => {
		envs = [TWO[0] as (typeof TWO)[number]];
		const phone = draw(FleetScreen, true);
		await settle(phone, () => expect(texts(phone, '.xcard .sub')).toEqual(['3 containers · CPU 30%']));
		expect(el(phone).querySelector('.xcard.hot .sub.ta')).not.toBeNull();
		expect(el(phone).querySelector('.xseg')).toBeNull();
	});
});

describe('Fleet › this Mac (D2.3, P3) and its containers (P4)', { timeout: 20_000 }, () => {
	it('draws the cores, memory by container, network, the disk and the container table, and opens a row', async () => {
		const f = draw(FleetScreen, false, { server: 'mac' });
		await settle(f, () => expect(el(f).querySelectorAll('.xtbl tbody tr').length).toBe(4));
		expect(el(f).querySelector('.xtitle')?.textContent).toContain('this Mac');
		expect(el(f).querySelector('.xpill.ta')?.textContent).toBe('RAM HIGH');
		await settle(f, () =>
			expect(texts(f, '.xtop .xtag')).toEqual([
				'this computer',
				'10 cores · 16 GB',
				'Docker 29',
				'3 of 4 running',
				'load 1.50',
			]),
		);
		await settle(f, () => expect(texts(f, 'rc-k-bars text')).toEqual(['core 1 · 12%', 'core 2 · 85%']));
		await settle(f, () =>
			expect(el(f).querySelector('rc-k-donut svg')?.getAttribute('aria-label')).toBe('60% of 100 GB'),
		);
		// In the layout's order: front ends, the API and worker, then the data parts.
		expect(texts(f, '.xtbl tbody tr td:nth-child(2)')).toEqual(['edge', 'api', 'worker', 'mongo']);
		// Images as D2.3 writes them: without their registry path.
		expect(texts(f, '.xtbl tbody tr td:nth-child(3)')[0]).toBe('nginx:1.30');
		const api1 = el(f).querySelectorAll('.xtbl tbody tr')[1] as HTMLElement;
		expect(api1.classList).toContain('hot');
		expect(api1.textContent).toContain('91f2…');
		expect(api1.textContent).toContain('460 / 512 MB');
		expect(texts(f, '.xtbl tbody tr td:last-child')).toEqual(['12 d', '53 min', '—', 'exited']);
		click(f, api1);
		expect(went()?.[1]).toMatchObject({ queryParams: { container: 'saha-textile-api' } });
		enter(f, api1);
		click(
			f,
			[...el(f).querySelectorAll('.xbtn')].find((b) => b.textContent?.includes('Logs for all')),
		);
		expect(went()?.[0]).toEqual(['/p', 'p1', 'r', 'r1', 'tail']);
		enter(f, el(f).querySelector('.xbtn'));
		click(f, el(f).querySelector('.xtitle small'));
		expect(went()?.[1]).toMatchObject({ queryParams: { server: null, list: null } });
		enter(f, el(f).querySelector('.xtitle small'));
	});

	it('leaves out what it cannot read', async () => {
		api.mac.mockResolvedValue({
			cpu: null,
			memory: { used: 1, total: 10 },
			disk: null,
			load: null,
			cpus: null,
		} as never);
		api.docker.mockResolvedValue({ ...docker(), version: null, memoryTotal: null });
		api.cores.mockRejectedValue(new Error('no'));
		const f = draw(FleetScreen, false, { server: 'mac' });
		await settle(f, () => expect(el(f).querySelectorAll('.xtbl tbody tr').length).toBe(4));
		expect(texts(f, '.xtop .xtag')).toEqual(['this computer', '— cores · 0.0 GB', '3 of 4 running']);
		expect(el(f).querySelector('.xpill')).toBeNull();
		expect(el(f).querySelector('rc-k-donut')).toBeNull();
	});

	it('on the phone draws P3 and opens Containers (P4), where a swipe shows Logs and Restart', async () => {
		const p3 = draw(FleetScreen, true, { server: 'mac' });
		await settle(p3, () => expect(el(p3).querySelector('.xm.tm')?.textContent).toContain('60 of 100 GB'));
		expect(texts(p3, '.xtag')).toEqual(['this computer', '16 GB', '3 running']);
		await settle(p3, () =>
			expect(el(p3).querySelector('.xcard .sub')?.textContent).toContain('3 of 4 running · 3 warnings'),
		);
		click(p3, el(p3).querySelector('.xcard'));
		expect(went()?.[1]).toMatchObject({ queryParams: { list: 'containers' } });
		enter(p3, el(p3).querySelector('.xcard'));
		click(p3, el(p3).querySelector('.xback'));
		enter(p3, el(p3).querySelector('.xback'));

		const p4 = draw(FleetScreen, true, { server: 'mac', list: 'containers' });
		await settle(p4, () => expect(texts(p4, '.xcard .nm')).toEqual(['edge', 'api', 'worker']));
		const row = el(p4).querySelectorAll('.xpb > div')[1] as HTMLElement;
		const card = row.querySelector('.xcard') as HTMLElement;
		// A short drag is not a swipe; a release with no press is ignored.
		row.dispatchEvent(new PointerEvent('pointerup', { clientX: 10 }));
		row.dispatchEvent(new PointerEvent('pointerdown', { clientX: 200 }));
		row.dispatchEvent(new PointerEvent('pointerup', { clientX: 180 }));
		p4.detectChanges();
		expect(row.style.gridTemplateColumns).toBe('minmax(0, 1fr) 0 0');
		row.dispatchEvent(new PointerEvent('pointerdown', { clientX: 200 }));
		row.dispatchEvent(new PointerEvent('pointerup', { clientX: 100 }));
		p4.detectChanges();
		expect(row.style.gridTemplateColumns).toContain('62px 70px');
		expect(card.style.borderRadius).toMatch(/^0(px)?$/);
		// P4's opened row: no line, and its memory with its share in place of its image.
		expect(card.querySelector('rc-k-area')).toBeNull();
		expect(card.querySelector('.sub')?.textContent).toMatch(/^\d+ MB · \d+%$/);
		// The tap that ends a swipe does not open the page; the next tap closes the actions.
		click(p4, card);
		expect(navigate).not.toHaveBeenCalled();
		click(p4, card);
		expect(row.style.gridTemplateColumns).toBe('minmax(0, 1fr) 0 0');
		enter(p4, card);
		expect(went()?.[1]).toMatchObject({ queryParams: { container: 'saha-textile-api' } });
		card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
		p4.detectChanges();
		const [logs, restart] = [...row.querySelectorAll('span[role="button"]')] as HTMLElement[];
		expect(logs?.getAttribute('tabindex')).toBe('0');
		click(p4, logs);
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'tail'],
			{ queryParams: { tab: 'follow', container: 'saha-textile-api' } },
		]);
		enter(p4, logs);
		click(p4, restart);
		expect(el(p4).querySelector('rc-fleet-restart')).not.toBeNull();
		const dialog = p4.debugElement.query(By.directive(FleetRestart));
		click(p4, el(p4).querySelector('rc-fleet-restart .btn'));
		expect(el(p4).querySelector('rc-fleet-restart')).toBeNull();
		enter(p4, restart);
		expect(dialog).toBeTruthy();
		card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
		p4.detectChanges();
		expect(row.style.gridTemplateColumns).toBe('minmax(0, 1fr) 0 0');
		click(p4, el(p4).querySelector('.xback'));
		expect(went()?.[1]).toMatchObject({ queryParams: { list: null } });
		// A swipe right closes a row's actions.
		row.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100 }));
		row.dispatchEvent(new PointerEvent('pointerup', { clientX: 200 }));
		p4.detectChanges();
		expect(row.style.gridTemplateColumns).toBe('minmax(0, 1fr) 0 0');
	});

	it('counts one warning in the singular, and finds the newest reading', async () => {
		api.docker.mockResolvedValue({ ...docker(), containers: docker().containers.slice(1, 3) });
		const p3 = draw(FleetScreen, true, { server: 'mac' });
		await settle(p3, () =>
			expect(el(p3).querySelector('.xcard .sub')?.textContent).toContain('2 of 2 running · 1 warning'),
		);
		expect(newest([{ source: 'mac', name: 'cpu', points: [] }], { at: iso(0) } as never)).toBe(now);
		expect(newest([], null)).toBe(0);
		expect(newest([{ source: 'mac', name: 'cpu', points: pair(1) }], null)).toBe(now);
	});

	it('restarts a container after the PIN, and says why when it is refused', async () => {
		const f = draw(FleetScreen, true, { server: 'mac', list: 'containers' });
		await settle(f, () => expect(texts(f, '.xcard .nm').length).toBe(3));
		const restart = (el(f).querySelectorAll('.xpb > div')[1] as HTMLElement).querySelectorAll(
			'span[role="button"]',
		)[1];
		click(f, restart);
		const c = f.debugElement.query(By.directive(FleetRestart)).componentInstance as unknown as {
			pin: { set(v: string): void };
		};
		expect(el(f).querySelector('rc-fleet-restart')?.textContent).toContain('Restart api');
		api.restartContainer.mockRejectedValueOnce(new Error('Wrong PIN.'));
		c.pin.set('135790');
		f.detectChanges();
		el(f).querySelector('rc-fleet-restart form')?.dispatchEvent(new Event('submit'));
		await settle(f, () => expect(el(f).querySelector('rc-fleet-restart .err')?.textContent).toBe('Wrong PIN.'));
		c.pin.set('135790');
		f.detectChanges();
		el(f).querySelector('rc-fleet-restart form')?.dispatchEvent(new Event('submit'));
		await settle(f, () => expect(el(f).querySelector('rc-fleet-restart')).toBeNull());
		expect(api.restartContainer).toHaveBeenLastCalledWith('saha-textile-api', '135790');
	});
});

describe('Fleet › a container (D2.4, P5)', { timeout: 20_000 }, () => {
	it('draws its pills, four figures, processes, life, facts with names only, and its log; acts from its title row', async () => {
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api' });
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(3));
		expect(el(f).querySelector('.xtitle.ta')?.textContent).toContain('api');
		expect(texts(f, '.xpill')).toEqual(['RUNNING · MEMORY 90%', '2 RESTARTS', 'LAST STOP: OUT OF MEMORY']);
		expect(texts(f, '.xrow.c4 .xk .n')).toEqual(['460', '40', '2.0', '2.0']);
		expect(texts(f, '.xrow.c4 .xk .d')).toEqual(['of 512 limit', 'capped at 2 cores', 'out 2.0', 'read 2.0']);
		expect(texts(f, '.xtbl td:first-child')).toEqual(['ffmpeg', 'node dist/main.js']);
		expect(el(f).querySelector('.xtbl td.ta')?.textContent?.trim()).toBe('90%');
		expect(texts(f, '.xev span:last-child')).toEqual([
			'started again · restart 2',
			'api stopped · ended',
			'api stopped · alert raised',
			'killed · out of memory',
		]);
		const kv = texts(f, '.xkv dd');
		expect(kv[1]).toBe('sha256:91f2c0d4…e7');
		expect(kv[3]).toBe('2 CPUs · 512 MB');
		expect(kv[4]).toBe('saha-textile_private · 4000/tcp → 0.0.0.0:4000');
		expect(kv[5]).toBe('/run/secrets/api.env (read only)');
		expect(kv[6]).toBe('5 names · values never shown');
		expect(texts(f, '.xtags .xtag')).toEqual(['MONGODB_HOST', 'REDIS_HOST', 'SHOP_ORIGIN', '+2']);
		expect(texts(f, '.xlog span')).toEqual(['ERR', 'WARN', 'INFO']);
		expect(el(f).querySelector('.xlog > div')?.className).toBe('e');
		const [logs, traces, restart] = [...el(f).querySelectorAll('.xtop .xbtn')] as HTMLElement[];
		click(f, logs);
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'tail'],
			{ queryParams: { tab: 'follow', container: 'saha-textile-api' } },
		]);
		enter(f, logs);
		click(f, traces);
		expect(went()?.[0]).toEqual(['/p', 'p1', 'r', 'r1', 'traces']);
		enter(f, traces);
		click(f, restart);
		expect(el(f).querySelector('rc-fleet-restart')).not.toBeNull();
		click(f, el(f).querySelector('rc-fleet-restart .btn'));
		enter(f, restart);
		click(f, el(f).querySelector('.xtitle small'));
		expect(went()?.[1]).toMatchObject({ queryParams: { container: null, list: null } });
		enter(f, el(f).querySelector('.xtitle small'));
	});

	it('reads a stopped container with no caps, no ports, no mounts and no log', async () => {
		api.container.mockResolvedValue({
			facts: facts({
				name: 'saha-textile-worker',
				restarts: 1,
				oomKilled: false,
				health: 'unhealthy',
				started: null,
				finished: iso(60_000),
				ports: ['9229/tcp → not published'],
				networks: [],
				mounts: [],
				envNames: [],
				imageId: '',
				memoryLimit: null,
				cpuLimit: null,
			}),
			processes: [],
		});
		api.logs.mockResolvedValue({ container: 'saha-textile-worker', lines: [] });
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-worker' });
		await settle(f, () => expect(el(f).querySelectorAll('.xkv dd').length).toBe(7));
		await settle(f, () => expect(texts(f, '.xpill')).toEqual(['RUNNING · MEMORY 0%', '1 RESTART']));
		expect(el(f).textContent).toContain('No processes: it is not running.');
		expect(el(f).querySelector('.xpill')?.className).toContain('tr');
		expect(texts(f, '.xkv dd')).toEqual([
			'api',
			'—',
			'—',
			'every CPU · no memory cap',
			'none · no ports open',
			'none',
			'0 names · values never shown',
		]);
		expect(el(f).querySelector('.xtags')).toBeNull();
		expect(texts(f, '.xev span:last-child')).toContain('stopped');
		expect(el(f).querySelector('.xlog')?.textContent).toContain('nothing logged in the last hour');
		expect(texts(f, '.xrow.c4 .xk .d')[1]).toBe('no cap');
	});

	it('says a container that never restarted simply started', async () => {
		api.container.mockResolvedValue({ facts: facts({ restarts: 0, finished: null }), processes: [] });
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api' });
		await settle(f, () => expect(texts(f, '.xev span:last-child')).toContain('started'));
		expect(texts(f, '.xev span:last-child')).not.toContain('killed · out of memory');
	});

	it('draws a container with no limit of its own against the machine’s memory, or no share when that is unknown', async () => {
		api.docker.mockResolvedValue({ ...docker(), stats: [stat('saha-textile-api', 80, 2 * GIB, null)] });
		api.container.mockResolvedValue({ facts: facts({ memoryLimit: null }), processes: [] });
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api' });
		await settle(f, () => expect(texts(f, '.xpill')[0]).toBe('RUNNING · MEMORY 25%'));
		expect(texts(f, '.xrow.c4 .xk .d')[0]).toBe('of 8,192 on this Mac · no limit');
		expect([...el(f).querySelectorAll('rc-k-area text')].map((t) => t.textContent)).toContain('machine');
		api.docker.mockResolvedValue({
			...docker(),
			memoryTotal: null,
			stats: [stat('saha-textile-api', 80, 2 * GIB, null)],
		});
		const g = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api' });
		await settle(g, () => expect(texts(g, '.xpill')[0]).toBe('RUNNING · MEMORY —'));
		expect(texts(g, '.xrow.c4 .xk .d')[0]).toBe('no limit');
	});

	it('before its facts arrive, and for a container Docker no longer lists', async () => {
		api.container.mockReturnValue(new Promise(() => undefined));
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-gone' });
		await settle(f, () => expect(texts(f, '.xpill')).toEqual(['UNKNOWN · MEMORY 0%']));
		expect(el(f).querySelectorAll('.xkv dd').length).toBe(0);
		expect(el(f).querySelector('.xpill')?.className).toContain('tg');
	});

	it('on the phone draws P5 and goes back to the Containers list', async () => {
		const f = draw(FleetScreen, true, { server: 'mac', container: 'saha-textile-api' });
		await settle(f, () => expect(texts(f, '.xk .n')).toEqual(['460', '40', '2']));
		expect(el(f).querySelector('.xlt')?.textContent?.trim()).toBe('api');
		expect(el(f).querySelector('.xlt.ta')).not.toBeNull();
		expect(texts(f, '.xk .l')).toEqual(['Memory MB', 'CPU', 'Restarts']);
		expect(texts(f, '.xk .n')).toEqual(['460', '40', '2']);
		expect(el(f).querySelector('.xpill')?.textContent).toBe('90%');
		expect(el(f).querySelectorAll('rc-k-beats i').length).toBe(30);
		expect(api.logs).not.toHaveBeenCalled();
		click(f, el(f).querySelector('.xback'));
		expect(went()?.[1]).toMatchObject({ queryParams: { container: null, list: 'containers' } });
		enter(f, el(f).querySelector('.xback'));
	});

	it('ignores an address that names no stack container', async () => {
		const f = draw(FleetScreen, false, { server: 'mac', container: '../etc' });
		await settle(f, () => expect(el(f).querySelector('.xtitle')?.textContent).toContain('this Mac'));
		const g = draw(FleetScreen, false, { list: 'containers' });
		expect(el(g).querySelector('.xtitle')?.textContent).toContain('Fleet');
		const h = draw(FleetScreen, false, { server: 'mac', list: 'containers' });
		expect(el(h).querySelector('.xtitle')?.textContent).toContain('this Mac');
	});
});

describe('Run › Servers › Live map (D2.2, P2)', { timeout: 20_000 }, () => {
	it('draws the boxes, the lines and the visitors, shows a box’s vitals, and switches the words', async () => {
		const f = draw(FleetMap, false);
		await settle(f, () =>
			expect(texts(f, 'svg g[role="button"] text:first-of-type')).toEqual(['edge', 'api', 'worker']),
		);
		expect(texts(f, 'svg > text').slice(0, 2)).toEqual(['WEB · THIS MAC', 'APP · THIS MAC · RAM 90%']);
		await settle(f, () => expect(el(f).querySelectorAll('path.xflow').length).toBe(3));
		await settle(f, () => expect(texts(f, 'svg > text')).toContain('12 req/s'));
		// The API shows at the right first; a box click shows that one.
		expect(el(f).querySelector('.xrow > .xp:last-child .xh')?.textContent).toContain('api');
		expect(texts(f, '.xkv dt')).toEqual(['image', 'calls in', 'to worker', 'CPU', 'memory']);
		const edge = el(f).querySelector('svg g[role="button"]') as SVGGElement;
		edge.dispatchEvent(new MouseEvent('click'));
		f.detectChanges();
		expect(texts(f, '.xkv dt')).toEqual(['image', 'calls in', 'to api', 'CPU', 'memory', 'errors']);
		edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		// Latency reads the traces; Errors names the edge's errors.
		const [, latency, errors] = [...el(f).querySelectorAll('.xtop .xseg span')] as HTMLElement[];
		click(f, latency);
		await settle(f, () => expect(api.traces).toHaveBeenCalled());
		click(f, el(f).querySelectorAll('svg g[role="button"]')[1]);
		await settle(f, () => expect(texts(f, '.xkv dd')).toContain('2 ms a call'));
		enter(f, errors);
		expect(texts(f, 'svg > text')).toContain('0.20% errors');
		click(f, [...el(f).querySelectorAll('.xrow .xbtn')][0]);
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'fleet'],
			{ queryParams: { server: 'mac', container: 'saha-textile-api' } },
		]);
		enter(f, [...el(f).querySelectorAll('.xrow .xbtn')][0]);
		click(f, [...el(f).querySelectorAll('.xrow .xbtn')][1]);
		expect(went()?.[0]).toEqual(['/p', 'p1', 'r', 'r1', 'traces']);
		enter(f, [...el(f).querySelectorAll('.xrow .xbtn')][1]);
	});

	it('draws an unhealthy box, tracing that is off, and a map with nothing running', async () => {
		api.traces.mockResolvedValue({ state: 'off', message: 'off', services: [], traces: [], edges: [] });
		const f = draw(FleetMap, false);
		await settle(f, () => expect(el(f).querySelectorAll('svg g[role="button"]').length).toBe(3));
		click(f, el(f).querySelectorAll('svg g[role="button"]')[2]);
		expect(el(f).querySelector('.xrow .xpill')?.textContent).toBe('UNHEALTHY');
		click(f, [...el(f).querySelectorAll('.xtop .xseg span')][1]);
		click(f, el(f).querySelectorAll('svg g[role="button"]')[1]);
		await settle(f, () => expect(texts(f, '.xkv dd')).toContain('1 open'));
		expect(el(f).querySelector('.xrow .xpill')?.textContent).toBe('HEALTHY');
		api.docker.mockResolvedValue({ ...docker(), containers: [], stats: [] });
		const empty = draw(FleetMap, false);
		await settle(empty, () => expect(el(empty).textContent).toContain('nothing talks to anything yet'));
		expect(el(empty).textContent).toContain('Click a box for its vitals.');
	});

	it('draws the edge’s errors red above 1%, and a box with no connections read yet', async () => {
		api.requests.mockResolvedValue({ series: [[0, 200, 0.02, 600]] });
		api.links.mockRejectedValue(new Error('no helper'));
		const f = draw(FleetMap, false);
		await settle(f, () => expect(el(f).querySelectorAll('svg g[role="button"]').length).toBe(3));
		click(f, el(f).querySelector('svg g[role="button"]'));
		await settle(f, () => expect(el(f).querySelector('.xkv dd.tr')?.textContent).toBe('2.00%'));
		expect(texts(f, '.xkv dd')[1]).toBe('0 open');
	});

	it('draws a stopped box’s state', async () => {
		api.docker.mockResolvedValue({
			...docker(),
			containers: [
				{ name: 'saha-textile-api', image: 'api', state: 'running', status: 'Up', ports: '', health: 'none' },
			],
		});
		const f = draw(FleetMap, false);
		await settle(f, () => expect(el(f).querySelector('.xrow .xpill')?.textContent).toBe('RUNNING'));
	});

	it('on the phone draws the honeycomb with its switch and names the cell tapped', async () => {
		const f = draw(FleetMap, true);
		await settle(f, () => expect(texts(f, '.xhex text')).toEqual(['api', 'edge', 'worker']));
		expect(el(f).querySelector('.xp .xm')?.textContent?.replace(/\s+/g, ' ')).toContain(
			'api · CPU 20% · RAM 90% · 2 restarts',
		);
		expect(el(f).querySelector('.xp b.ta')).not.toBeNull();
		expect(api.links).not.toHaveBeenCalled();
		const cells = el(f).querySelectorAll('.xhex g');
		cells[1]?.dispatchEvent(new MouseEvent('click'));
		f.detectChanges();
		expect(el(f).querySelector('.xp .xm')?.textContent?.replace(/\s+/g, ' ')).toContain(
			'edge · CPU 1% · RAM 17% · 0 restarts',
		);
		click(f, el(f).querySelector('.xp b'));
		expect(went()?.[1]).toEqual({ queryParams: { server: 'mac', container: 'saha-textile-edge' } });
		enter(f, el(f).querySelector('.xp b'));
		const memory = [...el(f).querySelectorAll('.xseg span')][1] as HTMLElement;
		click(f, memory);
		expect(memory.classList).toContain('on');
		enter(f, [...el(f).querySelectorAll('.xseg span')][2]);
		expect(texts(f, '.xp .xm')[0]).toContain('restart');
		api.docker.mockResolvedValue({ ...docker(), containers: [], stats: [] });
		const empty = draw(FleetMap, true);
		await settle(empty, () => expect(el(empty).textContent).toContain('Tap a cell for its figures.'));
	});
});

describe('Fleet on a server’s environment (owner, 5 Dec: "on an actual server")', { timeout: 20_000 }, () => {
	const STAGING = { name: 'staging', label: 'Staging', cloudId: 'do-1' };
	const state = {
		environment: 'staging',
		machine: { state: 'ok', message: '', cpuPercent: 31, memoryPercent: 87, diskPercent: 45 },
		shop: { state: 'ok', message: '', queues: [] },
		containers: {
			state: 'ok',
			message: '',
			items: [
				{
					service: 'api',
					name: 'saha-textile-api-1',
					state: 'running',
					health: 'healthy',
					restarts: 0,
					cpuPercent: 46,
					memBytes: 400 * MIB,
					memLimitBytes: 768 * MIB,
				},
				{
					service: 'worker',
					name: 'saha-textile-worker-1',
					state: 'exited',
					health: null,
					restarts: 2,
					cpuPercent: null,
					memBytes: null,
					memLimitBytes: null,
				},
			],
		},
		readAt: iso(0),
	};
	const server = () => {
		envs = [STAGING as never];
		const a = api as unknown as Record<string, unknown>;
		a['serverState'] = vi.fn(async () => state);
		a['serverLogs'] = vi.fn(async () => ({
			service: 'api',
			sinceMinutes: 60,
			lines: [`${iso(0)} {"level":"warn","message":"slow"}`],
		}));
		a['links'] = vi.fn(async () => ({ links: [] }));
		a['agents'] = vi.fn(async () => ({ agents: [], everyMs: 30_000 }));
	};
	const said = (f: ComponentFixture<unknown>) => el(f).textContent?.replace(/\s+/g, ' ') ?? '';
	/** The server's agent sends (brief D1): its frame, its history, and an alert it raised. */
	const box = (name: string, over: Record<string, unknown>) => ({
		name,
		service: name.split('-')[2],
		image: 'ghcr.io/x/api:1',
		digest: 'sha256:91f2c0d4aaaabbbbe7',
		state: 'running',
		health: 'healthy',
		restarts: 1,
		startedAt: iso(53 * 60_000),
		release: 'staging-20261205-1000-4b1c9e2a',
		oomKilled: false,
		cpu: 46,
		mem: 400 * MIB,
		memLimit: 768 * MIB,
		netRx: 1,
		netTx: 2,
		blkRead: 3,
		blkWrite: 4,
		...over,
	});
	const frame = {
		v: 1,
		server: 'app-1',
		environment: 'staging',
		at: iso(0),
		seq: 9,
		host: {
			cores: [10, 30],
			cpu: 20,
			memTotal: 4 * GIB,
			memUsed: 3 * GIB,
			diskTotal: 100 * GIB,
			diskUsed: 40 * GIB,
			netRx: 1,
			netTx: 2,
			load1: 0.4,
			uptimeS: 9,
		},
		containers: [
			// Its busiest processes, read by its agent from the host's /proc (owner msg 53, decision 7).
			box('saha-textile-api-1', {
				processes: [
					{
						pid: 7,
						command: 'node',
						args: 'node dist/main.js',
						cpu: 12.4,
						rssKb: 409_600,
						threads: 11,
						elapsedS: 60,
					},
					// Two started since the last frame: no CPU figure yet (and one no memory figure), listed after it.
					{ pid: 8, command: 'sh', args: 'sh', cpu: null, rssKb: 2048, threads: 1, elapsedS: 1 },
					{ pid: 9, command: 'tail', args: 'tail -f x', cpu: null, rssKb: null, threads: 1, elapsedS: 1 },
				],
			}),
			box('saha-textile-edge-1', {
				image: 'nginx',
				digest: '',
				release: null,
				startedAt: null,
				restarts: 0,
				cpu: 2,
				mem: 20 * MIB,
				memLimit: 4 * GIB,
			}),
		],
		links: [{ from: 'saha-textile-edge-1', to: 'saha-textile-api-1', port: 4000, connections: 3 }],
	};
	const agent = () => {
		server();
		const a = api as unknown as Record<string, unknown>;
		a['agents'] = vi.fn(async () => ({
			agents: [
				{ environment: 'staging', server: 'app-1', enrolledAt: 'x', lastAt: iso(0), silent: false, frame },
			],
			everyMs: 2000,
		}));
		a['agentHistory'] = vi.fn(async (_e: string, _s: string, container: string | null, names: string[]) =>
			names.map((name) => ({
				source: container ? `container:${container}` : 'server',
				name,
				points: pair(name === 'mem' ? 230 * MIB : 2 * MIB),
			})),
		);
		// The edge's requests, read by the server's agent (owner msg 53, decision 7).
		a['agentRequests'] = vi.fn(async () => ({
			series: [
				[0, 212, 0.001, 600],
				[1, 220, 0.002, 720],
			],
		}));
		a['agentContainersHistory'] = vi.fn(async (_e: string, _s: string, names: string[]) =>
			['saha-textile-api-1', 'saha-textile-edge-1'].flatMap((c) =>
				names.map((name) => ({
					source: `container:${c}`,
					name,
					points: pair(name === 'mem' ? 200 * MIB : MIB),
				})),
			),
		);
		api.alerts = vi.fn(async () => ({
			firing: [
				{
					id: 7,
					rule: 'container-memory',
					subject: 'staging/app-1/saha-textile-api-1',
					level: 'amber',
					title: 'api at 92%',
					detail: '',
					firedAt: iso(60_000),
					resolvedAt: null,
				},
			],
			recent: [alert],
		})) as never;
		return a as Record<string, ReturnType<typeof vi.fn>>;
	};

	it('draws Fleet Command and the server page from the server’s agent', async () => {
		const a = agent();
		const f = draw(FleetScreen, false, {}, 'staging');
		await settle(f, () => expect(el(f).querySelector('.xtitle small')?.textContent).toContain('app-1'));
		await settle(f, () => expect(texts(f, '.xhex text').sort()).toEqual(['api-1', 'edge-1']));
		// Requests, p95 and errors from the edge's log, read by its agent.
		await settle(f, () =>
			expect(texts(f, '.xrow.c5 .xk .d').slice(0, 3)).toEqual([
				'▲ 20% vs last hour',
				'▲ 4% vs last hour',
				'budget 1%',
			]),
		);
		expect(a['agentRequests']).toHaveBeenCalledWith('staging', 60);
		expect(texts(f, '.xrow.c5 .xk .d')[4]).not.toBe('comes with the server agent');
		expect(el(f).querySelector('.xcard .sub')?.textContent).toContain('RAM 75% · disk 40% · CPU 20%');
		expect(said(f)).toContain('its agent · every 2 s');
		expect(texts(f, '.xtop .xlive')).toEqual(['LIVE · 2 s']);
		await settle(f, () => expect(a['agentHistory']).toHaveBeenCalledWith('staging', 'app-1', null, ['cpu'], 60));
		const p = draw(FleetScreen, false, { server: 'mac' }, 'staging');
		await settle(p, () => expect(el(p).querySelectorAll('.xtbl tbody tr').length).toBe(2));
		// D2.3's tags from the agent: the release its containers run and how long the server has been up.
		expect(texts(p, '.xtop .xtag')).toEqual(['DigitalOcean', '2 cores · 4.0 GB', 'release 4b1c9e2a', 'up 0 min']);
		expect(texts(p, '.xh small')).not.toContain('comes with the server agent');
		expect(a['agentContainersHistory']).toHaveBeenCalledWith(
			'staging',
			'app-1',
			['cpu', 'mem', 'net_rx_rate', 'net_tx_rate'],
			60,
			60,
		);
		expect(a['agentHistory']).toHaveBeenCalledWith(
			'staging',
			'app-1',
			null,
			['cpu', 'net_rx_rate', 'net_tx_rate'],
			60,
		);
		expect(api.cores).not.toHaveBeenCalled();
		const p3 = draw(FleetScreen, true, { server: 'mac' }, 'staging');
		await settle(p3, () => expect(texts(p3, '.xtag')).toEqual(['DigitalOcean', '4.0 GB', 'up 0 min']));
		const p4 = draw(FleetScreen, true, { server: 'mac', list: 'containers' }, 'staging');
		await settle(p4, () => expect(texts(p4, '.xcard .nm').sort()).toEqual(['api-1', 'edge-1']));
		expect(el(p4).querySelector('.xback')?.textContent).toContain('app-1');
	});

	it('opens a server’s container with its agent’s facts, lines and alerts', async () => {
		const a = agent();
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api-1' }, 'staging');
		await settle(f, () => expect(texts(f, '.xkv dd')[0]).toBe('ghcr.io/x/api:1'));
		expect(texts(f, '.xkv dd').slice(1)).toEqual([
			'sha256:91f2c0d4…e7',
			'staging-20261205-1000-4b1c9e2a',
			expect.stringMatching(/^\d\d:\d\d:\d\d \(/),
			'768 MB memory',
		]);
		// Its processes come in its agent's frame.
		expect(texts(f, '.xtbl tbody tr td')).toEqual([
			'node dist/main.js',
			'12%',
			'400 MB',
			'sh',
			'—',
			'2 MB',
			'tail -f x',
			'—',
			'—',
		]);
		expect(said(f)).toContain('started again · restart 1');
		expect(said(f)).toContain('api at 92%');
		expect(a['agentHistory']).toHaveBeenCalledWith(
			'staging',
			'app-1',
			'saha-textile-api-1',
			['cpu', 'mem', 'net_rx_rate', 'net_tx_rate', 'block_read_rate', 'block_write_rate'],
			60,
		);
		// Restart on a server too, through the Deploy workflow (owner, 7 Dec 2026).
		expect(said(f)).toContain('Restart · device check');
		// R3 #3: a server named in the address with no reading of its own shows another's: then no Restart.
		const other = draw(FleetScreen, false, { server: 'app-9', container: 'saha-textile-api-1' }, 'staging');
		await settle(other, () => expect(texts(other, '.xkv dd')[0]).toBe('ghcr.io/x/api:1'));
		expect(said(other)).not.toContain('Restart · device check');
		const edge = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-edge-1' }, 'staging');
		await settle(edge, () => expect(texts(edge, '.xkv dd')).toEqual(['nginx', '—', '—', 'no memory cap']));
		// Running, but its agent sent no processes for it (an agent from before they were read).
		expect(said(edge)).toContain('Processes: comes with the server agent.');
		const gone = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-gone' }, 'staging');
		// Not in its agent's frame: nothing runs, so nothing to list.
		await settle(gone, () => expect(said(gone)).toContain('No processes: it is not running.'));
		expect(texts(gone, '.xkv dd')).toEqual([]);
	});

	it('draws who calls whom on a server from its agent', async () => {
		const a = agent();
		const m = draw(FleetMap, false, {}, 'staging');
		await settle(m, () => expect(texts(m, 'svg > text')).toContain('APP · APP-1'));
		expect(said(m)).not.toContain('comes with the server agent');
		await settle(m, () =>
			expect(a['agentHistory']).toHaveBeenCalledWith('staging', 'app-1', 'saha-textile-api-1', ['cpu'], 60),
		);
		expect(api.links).not.toHaveBeenCalled();
	});

	it('drops this Mac’s readings when the environment switches to a server', async () => {
		agent();
		envs = [{ name: 'local', label: 'Local' }, STAGING] as never;
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api-1' }, 'local');
		await settle(f, () => expect(said(f)).toContain('ffmpeg'));
		TestBed.inject(ConsoleState).setEnvironment('staging');
		await settle(f, () => expect(texts(f, '.xkv dd')[0]).toBe('ghcr.io/x/api:1'));
		expect(said(f)).not.toContain('ffmpeg');
		const home = draw(FleetScreen, false, {}, 'local');
		await settle(home, () => expect(said(home)).toContain('Deploy'));
		TestBed.inject(ConsoleState).setEnvironment('staging');
		await settle(home, () => expect(said(home)).toContain('its agent · every 2 s'));
		expect(said(home)).not.toContain('Deploy');
	});

	it('says what it does not know when the agent cannot read the machine’s memory', async () => {
		const a = agent();
		const blind = { ...frame, host: { ...frame.host, memTotal: null } };
		a['agents'] = vi.fn(async () => ({
			agents: [
				{
					environment: 'staging',
					server: 'app-1',
					enrolledAt: 'x',
					lastAt: iso(0),
					silent: false,
					frame: blind,
				},
			],
			everyMs: 2000,
		}));
		const p = draw(FleetScreen, false, { server: 'mac' }, 'staging');
		await settle(p, () => expect(texts(p, '.xtop .xtag')[1]).toBe('2 cores · — GB'));
		const c = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-edge-1' }, 'staging');
		await settle(c, () => expect(texts(c, '.xkv dd').at(-1)).toBe('4,096 MB memory'));
	});

	it('draws Fleet Command, the server and its rows from its observer, and leaves this Mac alone', async () => {
		server();
		const f = draw(FleetScreen, false, {}, 'staging');
		await settle(f, () => expect(texts(f, '.xhex text')).toEqual(['api-1', 'worker-1']));
		expect(el(f).querySelector('.xtitle small')?.textContent).toContain('Staging server');
		// The edge's request figures and the alerts come once an agent is linked.
		expect(texts(f, '.xrow.c5 .xk .d')[0]).toBe('comes with the server agent');
		expect(texts(f, '.xrow.c5 .xk .d')[4]).toBe('comes with the server agent');
		expect(el(f).querySelector('.xcard .sub')?.textContent).toContain('RAM 87% · disk 45% · CPU 31%');
		expect(said(f)).toContain('its observer · every 15 s');
		expect(api.docker).not.toHaveBeenCalled();
		expect(api.requests).not.toHaveBeenCalled();
		const p = draw(FleetScreen, false, { server: 'mac' }, 'staging');
		await settle(p, () => expect(el(p).querySelectorAll('.xtbl tbody tr').length).toBe(2));
		expect(el(p).querySelector('.xtitle')?.textContent).toContain('Staging server');
		expect(texts(p, '.xtop .xtag').slice(0, 2)).toEqual(['DigitalOcean', 'RAM 87% · CPU 31%']);
		expect(el(p).querySelector('rc-k-donut svg')?.getAttribute('aria-label')).toBe('45% of its disk');
		expect(said(p)).toContain('Containers on Staging server');
		expect(texts(p, '.xtbl tbody tr td:nth-child(6)')).toEqual(['—', '—']);
		expect(texts(p, '.xh small')).toContain('comes with the server agent');
		expect(api.cores).not.toHaveBeenCalled();
	});

	it('says when the environment has no server yet, instead of drawing it healthy', async () => {
		server();
		const none = {
			...state,
			machine: { ...state.machine, state: 'none', message: 'No server named saha-textile-staging yet.' },
			containers: { state: 'none', message: 'The observer login did not answer.', items: [] },
		};
		(api as unknown as Record<string, unknown>)['serverState'] = vi.fn(async () => none);
		const f = draw(FleetScreen, false, {}, 'staging');
		await settle(f, () =>
			expect(el(f).querySelector('.xcard .sub')?.textContent).toContain(
				'No server named saha-textile-staging yet.',
			),
		);
		expect(el(f).querySelector('.xcard .xdot')?.className).toBe('xdot a');
		expect(texts(f, '.xrow.c5 .xk .d')[3]).toBe('not answering');
		const p = draw(FleetScreen, false, { server: 'mac' }, 'staging');
		await settle(p, () => expect(texts(p, '.xtop .xtag')[1]).toBe('No server named saha-textile-staging yet.'));
		const phone = draw(FleetScreen, true, {}, 'staging');
		await settle(phone, () => expect(said(phone)).toContain('No server named saha-textile-staging yet.'));
		expect(said(phone)).toContain('not answering');
		expect(said(phone)).not.toContain('all healthy');
	});

	it('opens a server’s container with its logs through the observer, and no restart until its agent reads it', async () => {
		server();
		const f = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-api-1' }, 'staging');
		await settle(f, () =>
			expect((api as unknown as Record<string, ReturnType<typeof vi.fn>>)['serverLogs']).toHaveBeenCalledWith(
				'p1',
				'r1',
				'staging',
				'api',
			),
		);
		await settle(f, () => expect(el(f).querySelector('.xlog')?.textContent).toContain('slow'));
		expect(el(f).querySelector('.xtitle small')?.textContent).toContain('‹ Staging server');
		// R3 #3: no server's own reading, no Restart (never a guessed server name).
		expect(said(f)).not.toContain('Restart · device check');
		expect(said(f)).toContain('comes with the server agent');
		expect(api.container).not.toHaveBeenCalled();
		const gone = draw(FleetScreen, false, { server: 'mac', container: 'saha-textile-gone' }, 'staging');
		await settle(gone, () => expect(texts(gone, '.xpill')[0]).toContain('UNKNOWN'));
	});

	it('draws the server’s map with its note, and the phone’s pages', async () => {
		server();
		const m = draw(FleetMap, false, {}, 'staging');
		await settle(m, () => expect(texts(m, 'svg > text')[0]).toBe('APP · STAGING SERVER'));
		expect(said(m)).toContain('Who calls whom on a server comes with the server agent.');
		expect(api.links).not.toHaveBeenCalled();
		const p1 = draw(FleetScreen, true, {}, 'staging');
		await settle(p1, () => expect(texts(p1, '.xcard .nm')).toEqual(['Staging server']));
		const p3 = draw(FleetScreen, true, { server: 'mac' }, 'staging');
		await settle(p3, () => expect(texts(p3, '.xtag')).toEqual(['DigitalOcean', '1 running']));
		expect(el(p3).querySelector('.xm.tm')?.textContent).toBe('45% of its disk used');
		const p4 = draw(FleetScreen, true, { server: 'mac', list: 'containers' }, 'staging');
		await settle(p4, () => expect(texts(p4, '.xcard .nm')).toEqual(['api-1']));
		expect(el(p4).querySelector('.xback')?.textContent).toContain('Staging server');
		// R3 #3: an observer-only server has no reading of its own: no swipe Restart.
		expect(said(p4)).not.toContain('Restart');
	});
});

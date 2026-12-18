import { ApplicationRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { resolveScaling } from '@saha-textile/release-console-contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FleetCopies, FleetCopiesPage, layoutOr } from './fleet-copies';
import { FleetScreen } from './fleet-screen';
import { type ScaleAsk, ScaleDialog } from './scale-dialog';
import { ScalingScreen, readPath, writePath } from './scaling-screen';
import { FOLLOW_MS } from './server-restart';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { Viewport } from '../kit/viewport';

import type {
	AgentFrame,
	LayoutFile,
	ScalingActivityRow,
	ServerRestartRun,
} from '@saha-textile/release-console-contracts';

/**
 * Scaling in the Release Console (droplet brief Part 1, pictures 2 to 5): the Copies panel on Fleet › the server, the
 * Scale dialog that runs GitHub's Scale workflow and follows it like Restart, and Run › Servers › Scaling's Settings
 * (saved as a pull request that keeps the layout file's servers, `neverLeads` included) and Activity.
 */
// 20:00 IST: every "today" on screen is today, whenever the tests run.
const NOW = Date.parse('2026-12-16T14:30:00.000Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const MB = 1024 ** 2;
const GB = 1024 ** 3;
type Box = AgentFrame['containers'][number];
const box = (name: string, service: string, over: Partial<Box> = {}): Box => ({
	name: `saha-textile-${name}`,
	service,
	image: 'x',
	digest: 'sha256:ab',
	state: 'running',
	health: 'healthy',
	restarts: 0,
	startedAt: iso(3_600_000),
	oomKilled: false,
	cpu: 28,
	mem: 300 * MB,
	memLimit: 768 * MB,
	netRx: 1,
	netTx: 1,
	blkRead: 1,
	blkWrite: 1,
	...over,
});
const BOXES = [
	box('storefront-1', 'storefront'),
	box('storefront-2', 'storefront'),
	box('api-1', 'api'),
	box('api-2', 'api', { cpu: null }),
	box('worker-1', 'worker', { memLimit: 1536 * MB }),
	box('mongo-1', 'mongo'),
];
function frame(over: Partial<AgentFrame> = {}, containers: Box[] = BOXES): AgentFrame {
	return {
		v: 1,
		server: 'saha-textile-production',
		environment: 'production',
		at: iso(0),
		seq: 1,
		host: {
			cores: [64, 58, 49, 41],
			cpu: 53,
			memTotal: 8 * GB,
			memUsed: 8 * GB - 3.2 * GB,
			diskTotal: 1,
			diskUsed: 1,
			netRx: 1,
			netTx: 1,
			load1: 1,
			uptimeS: 1,
		},
		containers,
		links: [],
		requests: {
			seconds: 2,
			count: 1600,
			e5: 1,
			e4: 0,
			p95: 690,
			errorShare: 0,
			buckets: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			services: [],
		},
		scaler: {
			at: iso(0),
			busy: false,
			parts: {
				shop: { mode: 'watch', running: 2, inTraffic: 2, lastDecision: null },
				api: { mode: 'watch', running: 2, inTraffic: 2, lastDecision: null },
				admin: { mode: 'off', running: 0, inTraffic: 0, lastDecision: null },
				worker: { mode: 'off', running: 1, inTraffic: 1, lastDecision: null },
			},
			out: [],
			alerts: [],
			queueWaiting: 12,
		},
		upstreamP95Ms: { shop: 1240, api: 160, admin: null, worker: null },
		cpuPressurePct: 12,
		...over,
	};
}
const run = (over: Partial<ServerRestartRun> = {}): ServerRestartRun => ({
	id: 9,
	url: 'https://github.com/o/r/actions/runs/9',
	status: 'in_progress',
	conclusion: null,
	createdAt: iso(0),
	waiting: [],
	job: null,
	failure: null,
	...over,
});
const FILE = 'docker/production/layouts/production.yaml';
const LAYOUT: LayoutFile = {
	version: 1,
	environment: 'production',
	servers: {
		'saha-textile-production': {
			region: 'blr1',
			size: 's-4vcpu-8gb',
			parts: ['mongo', 'redis', 'search', 'api', 'worker', 'shop', 'admin'],
		},
		'saha-textile-db-3': { region: 'blr1', size: 's-1vcpu-2gb', parts: ['mongo'], neverLeads: true },
	},
	copies: { api: 2, shop: 2 },
	scaling: { parts: { shop: { mode: 'watch' }, api: { mode: 'watch' } } },
} as LayoutFile;
const view = (layout: LayoutFile | null = LAYOUT) => ({
	state: 'ok',
	readAt: iso(0),
	data: { environment: 'production', source: 'file', branch: 'main', file: FILE, layout, problems: [] },
});
const ROWS: ScalingActivityRow[] = [
	{
		at: iso(600_000),
		kind: 'change',
		part: 'shop',
		change: '3 → 2',
		why: '“Sale over”',
		by: 'owner · console · request 3f9a0c21b7de',
		result: { text: '● done · stopped in 31 s', tone: 'g' },
		url: 'https://github.com/o/r/actions/runs/3',
	},
	{
		at: iso(2_700_000),
		kind: 'watch',
		part: 'shop',
		change: 'would 3 → 2',
		why: 'p95 350 ms',
		by: 'scaler',
		result: { text: 'watch only', tone: 'c' },
		url: null,
	},
	{
		at: iso(6_840_000),
		kind: 'refused',
		part: 'shop',
		change: 'would 3 → 4',
		why: 'server CPU 91 %',
		by: 'scaler',
		result: { text: '● refused · server full · alert sent', tone: 'a' },
		url: null,
	},
	{
		at: iso(8_220_000),
		kind: 'change',
		part: 'shop',
		change: '2 → 3',
		why: 'auto',
		by: 'scaler',
		result: { text: '● done', tone: 'g' },
		url: null,
	},
	{
		at: iso(6 * 86_400_000),
		kind: 'change',
		part: 'shop · api',
		change: 'kept 2 · 2',
		why: 'deploy',
		by: 'Deploy #41',
		result: { text: '● done', tone: 'g' },
		url: null,
	},
	{
		at: iso(20 * 86_400_000),
		kind: 'change',
		part: 'shop',
		change: '1 → 2',
		why: 'old',
		by: 'owner',
		result: { text: '● done', tone: 'g' },
		url: null,
	},
];
const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null },
	{ name: 'staging', label: 'Staging', cloudId: 'do' },
	{ name: 'production', label: 'Production', cloudId: 'do' },
];
let modeNow = 'mac';
function makeApi(over: Record<string, unknown> = {}) {
	return {
		scaling: vi.fn(async () => view()),
		scalingActivity: vi.fn(async () => ({ rows: ROWS })),
		agentRequests: vi.fn(async () => ({
			series: [
				[NOW - 600_000, 900, 0, 1],
				[NOW - 300_000, null, 0, 1],
				[NOW - 60_000, 1240, 0, 1],
			],
		})),
		agents: vi.fn(async () => ({
			agents: [
				{
					environment: 'production',
					server: 'saha-textile-production',
					enrolledAt: iso(1e9),
					lastAt: iso(0),
					silent: false,
					frame: frame(),
				},
			],
			everyMs: 2000,
		})),
		serverState: vi.fn(async () => ({
			environment: 'production',
			machine: { state: 'none', message: '', cpuPercent: null, memoryPercent: null, diskPercent: null },
			shop: { state: 'ok', message: '', queues: [] },
			containers: { state: 'none', message: '', items: [] },
			readAt: iso(0),
		})),
		saveLayout: vi.fn(async () => ({ message: 'Pull request #12 opened.', url: 'https://github.com/o/r/pull/12' })),
		startServerChange: vi.fn(async () => ({ request: '0123456789ab' })),
		serverChange: vi.fn(async () => ({ run: null })),
		reviewServerChange: vi.fn(async () => ({ ok: true })),
		consoleMode: vi.fn(async () => ({ mode: modeNow, helper: true })),
		cloudChange: vi.fn(async () => ({
			applies: true,
			token: 'a'.repeat(64),
			waitMs: 0,
			rows: [{ label: 'shop', now: { text: '2 copies', chip: 'g' }, after: { text: '3 copies', chip: 'a' } }],
			phoneRows: null,
			where: 'GitHub › Scale on main',
			means: 'A third copy starts beside the two.',
			askedFrom: 'MacBook Pro',
			title: null,
		})),
		...over,
	};
}
let api = makeApi();
let navigate = vi.fn(async () => true);
function mount<T>(
	type: new (...a: never[]) => T,
	env = 'production',
	phone = false,
	query: Record<string, string> = {},
): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: false, addEventListener: () => undefined })),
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
					environments: () => ENVS,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => null,
				},
			},
		],
	});
	TestBed.inject(ConsoleState).setEnvironment(env);
	TestBed.inject(Viewport).phone.set(phone);
	return TestBed.createComponent(type);
}
const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
const said = (f: ComponentFixture<unknown>) => el(f).textContent?.replace(/\s+/g, ' ') ?? '';
/** The text with no spaces at all, for words the template sets side by side (a figure and its small words). */
const glued = (f: ComponentFixture<unknown>) => said(f).replace(/\s/g, '');
const nospace = (t: string) => t.replace(/\s/g, '');
const tick = (f: ComponentFixture<unknown>) => {
	f.detectChanges();
	TestBed.inject(ApplicationRef).tick();
};
async function settle(f: ComponentFixture<unknown>, check: () => void): Promise<void> {
	await vi.waitFor(
		() => {
			tick(f);
			check();
		},
		{ timeout: 5000 },
	);
}
const click = (x: Element | null | undefined) => x?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
const enter = (x: Element | null | undefined) =>
	x?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
const byText = (root: HTMLElement, selector: string, text: string) =>
	[...root.querySelectorAll(selector)].find((x) => x.textContent?.trim() === text) as HTMLElement | undefined;
const typePin = (f: ComponentFixture<unknown>, pin: string) => {
	const first = el(f).querySelector('.pinbox input') as HTMLInputElement;
	first.value = pin;
	first.dispatchEvent(new Event('input'));
	tick(f);
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	api = makeApi();
	modeNow = 'mac';
});

/* ---------------------------------------------------------------------------------------- the Scale dialog -- */

const ASK: ScaleAsk = {
	environment: 'production',
	server: 'saha-textile-production',
	part: 'shop',
	from: 2,
	copies: 3,
	branch: 'main',
	room: { cores: 4, idle: 1.9, totalMb: 8192, freeMb: 3277 },
	eachMb: 768,
	others: ['api 2'],
	guards: resolveScaling(LAYOUT).guards,
};
function dialog(ask: Partial<ScaleAsk> = {}, phone = false) {
	const f = mount(ScaleDialog, 'production', phone);
	f.componentRef.setInput('ask', { ...ASK, ...ask });
	const closed = vi.fn();
	f.componentInstance.closed.subscribe(closed);
	tick(f);
	return { f, closed };
}

describe('the Scale dialog (picture 3)', () => {
	it('its words, why and the PIN, Scale, then production waits for the second check, and the scale is done', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const views = [
			null,
			run({ status: 'waiting', waiting: [41] }),
			run({ status: 'completed', conclusion: 'success' }),
		];
		api.serverChange = vi.fn(async () => ({
			run: views.length > 1 ? (views.shift() ?? null) : (views[0] ?? null),
		}));
		const { f, closed } = dialog();
		expect(el(f).querySelector('.ch')?.textContent?.trim()).toBe('Scale shop on saha-textile-production: 2 → 3');
		expect(said(f)).toContain(
			'A third copy of the shop starts beside the two that run. Nginx sends it visitors once it passes its health check, about 20 seconds later',
		);
		expect(said(f)).toContain('GitHub › Scale on main');
		expect(said(f)).toContain('production waits for you: a second check here approves it');
		expect(said(f)).toContain('1.9 idle cores and 3.2 GB free; a shop copy needs 1 core and up to 768 MB');
		expect(said(f)).toContain('shop 3 · api 2 · about 2.5 GB free at worst');
		const submit = () => el(f).querySelector('button.btn.p') as HTMLButtonElement;
		typePin(f, '135790');
		expect(submit().disabled).toBe(true);
		const why = el(f).querySelector('#rc-scale-why') as HTMLInputElement;
		why.value = '  Sale evening, shop pages slow ';
		why.dispatchEvent(new Event('input'));
		tick(f);
		expect(submit().disabled).toBe(false);
		submit().click();
		await vi.waitFor(() =>
			expect(api.startServerChange).toHaveBeenCalledWith('p1', 'r1', 'production', 'scaling/scale', {
				server: 'saha-textile-production',
				part: 'shop',
				copies: 3,
				why: 'Sale evening, shop pages slow',
				pin: '135790',
			}),
		);
		tick(f);
		expect(submit().textContent?.trim()).toBe('Scaling…');
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		tick(f);
		expect(el(f).querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		expect(said(f)).toContain('production · shop 2 → 3 on saha-textile-production');
		expect(said(f)).toContain('request 0123456789ab');
		expect(submit().textContent?.trim()).toBe('Approve');
		typePin(f, '135790');
		submit().click();
		await vi.waitFor(() =>
			expect(api.reviewServerChange).toHaveBeenCalledWith('p1', 'r1', 'production', 'scaling/scale', {
				server: 'saha-textile-production',
				part: 'shop',
				copies: 3,
				why: 'Sale evening, shop pages slow',
				pin: '135790',
				runId: 9,
				approve: true,
				request: '0123456789ab',
			}),
		);
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		await vi.waitFor(() => expect(closed).toHaveBeenCalled());
		// Cancel closes it; pressing Scale with nothing typed does nothing.
		const again = dialog();
		(el(again.f).querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		expect(api.startServerChange).toHaveBeenCalledTimes(1);
		(el(again.f).querySelector('button.btn:not(.p)') as HTMLButtonElement).click();
		expect(again.closed).toHaveBeenCalled();
	});

	it('on the console’s server: what changes, a 5-second wait, then a failed run with its link', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
		modeNow = 'server';
		api.serverChange = vi.fn(async () => ({
			run: run({ status: 'completed', conclusion: 'failure', failure: 'No room: 1.1 GB free' }),
		}));
		const { f } = dialog({ copies: 4 });
		await settle(f, () => expect(el(f).querySelector('table.tb')).not.toBeNull());
		expect(api.cloudChange).toHaveBeenCalledWith({
			method: 'POST',
			path: '/api/projects/p1/repos/r1/scaling/production/scale',
			body: { server: 'saha-textile-production', part: 'shop', copies: 4, why: '' },
		});
		expect(said(f)).toContain(
			'2 more copies of the shop start beside the two that run. Nginx sends them visitors once each passes its',
		);
		const why = el(f).querySelector('#rc-scale-why') as HTMLInputElement;
		why.value = 'Sale';
		why.dispatchEvent(new Event('input'));
		typePin(f, '135790');
		tick(f);
		expect((el(f).querySelector('button.btn.p') as HTMLButtonElement).textContent?.trim()).toBe('Scale · 5 s');
		await vi.advanceTimersByTimeAsync(5100);
		tick(f);
		(el(f).querySelector('button.btn.p') as HTMLButtonElement).click();
		await settle(f, () => expect(el(f).querySelector('.err')?.textContent).toBe('No room: 1.1 GB free'));
		expect(el(f).querySelector('a.tc')?.getAttribute('href')).toBe('https://github.com/o/r/actions/runs/9');
	});

	it('on the console’s server the approval’s wait reads the very body the approval sends, its why too', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
		modeNow = 'server';
		api.serverChange = vi.fn(async () => ({ run: run({ status: 'waiting', waiting: [41] }) }));
		const { f } = dialog();
		await settle(f, () => expect(el(f).querySelector('table.tb')).not.toBeNull());
		const why = el(f).querySelector('#rc-scale-why') as HTMLInputElement;
		why.value = 'Sale evening';
		why.dispatchEvent(new Event('input'));
		typePin(f, '135790');
		await vi.advanceTimersByTimeAsync(5100);
		tick(f);
		(el(f).querySelector('button.btn.p') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(api.startServerChange).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		await settle(f, () =>
			expect(api.cloudChange).toHaveBeenLastCalledWith({
				method: 'POST',
				path: '/api/projects/p1/repos/r1/scaling/production/scale/review',
				body: {
					server: 'saha-textile-production',
					part: 'shop',
					copies: 3,
					why: 'Sale evening',
					runId: 9,
					approve: true,
					request: '0123456789ab',
				},
			}),
		);
	});

	it('a scale down, staging, one copy to two, unknown figures, and closing while it works', async () => {
		const down = dialog({
			from: 3,
			copies: 2,
			environment: 'staging',
			room: { cores: 0, idle: null, totalMb: null, freeMb: null },
		});
		expect(said(down.f)).toContain(
			"The highest-numbered copies of the shop leave Nginx's list first, finish their requests (up to 30 s) and stop",
		);
		expect(said(down.f)).toContain('staging goes ahead after the check');
		expect(said(down.f)).toContain('— idle cores and — free; a shop copy needs 1 core and up to 768 MB');
		expect(said(down.f)).toContain('shop 2 · api 2');
		expect(said(down.f)).not.toContain('free at worst');
		const one = dialog({ part: 'api', from: 1, copies: 2, eachMb: null, others: [] });
		expect(said(one.f)).toContain('A second copy of the API starts beside the one that runs.');
		expect(said(one.f)).toContain('up to —');
		const three = dialog({ part: 'worker', from: 3, copies: 4 });
		expect(said(three.f)).toContain('A fourth copy of the worker starts beside the 3 that run.');
		// Closing while the start is on its way stops following it.
		let finish: (v: { request: string }) => void = () => undefined;
		api.startServerChange = vi.fn(() => new Promise<{ request: string }>((ok) => (finish = ok)));
		const busy = dialog();
		const why = el(busy.f).querySelector('#rc-scale-why') as HTMLInputElement;
		why.value = 'Sale';
		why.dispatchEvent(new Event('input'));
		typePin(busy.f, '135790');
		(el(busy.f).querySelector('button.btn.p') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(api.startServerChange).toHaveBeenCalled());
		busy.f.destroy();
		finish({ request: '0123456789ab' });
		await Promise.resolve();
	});
});

/* --------------------------------------------------------------------------------------- the Copies panel -- */

function panel(f0: AgentFrame = frame(), opts: { silent?: boolean; env?: string; phone?: boolean } = {}) {
	const f = mount(FleetCopies, 'production', opts.phone ?? false);
	f.componentRef.setInput('environment', opts.env ?? 'production');
	f.componentRef.setInput('server', 'saha-textile-production');
	f.componentRef.setInput('frame', f0);
	f.componentRef.setInput('silent', opts.silent ?? false);
	tick(f);
	return f;
}

describe('the Copies panel on Fleet › the server (round 2, picture 2)', () => {
	it('every part with its picker; a refused number does nothing; 3 opens the Scale dialog; the links open Scaling', async () => {
		const f = panel();
		await settle(f, () => expect(said(f)).toContain('AUTO-SCALING · WATCH ONLY'));
		expect(said(f)).toContain(`standing count from copies: in ${FILE}`);
		expect([...el(f).querySelectorAll('.xp .xp > .xh')].map((h) => h.childNodes[0]?.textContent?.trim())).toEqual([
			'shop',
			'api',
			'worker',
			'MongoDB',
		]);
		const shop = () => el(f).querySelector('[aria-label="shop copies"]') as HTMLElement;
		const four = byText(shop(), '[role="radio"]', '4') as HTMLElement;
		expect(four.getAttribute('aria-disabled')).toBe('true');
		click(four);
		tick(f);
		expect(byText(shop(), '[role="radio"]', '2 · now')?.getAttribute('aria-checked')).toBe('true');
		expect(said(f)).toContain('Pick a number to scale the shop');
		enter(byText(shop(), '[role="radio"]', '3'));
		tick(f);
		expect(said(f)).toContain('1.9 of 4 · needs 1');
		expect(said(f)).toContain('GitHub › Scale on main · production waits for your approval');
		const go = byText(el(f), '.xbtn.p', 'Scale shop to 3 · PIN') as HTMLElement;
		enter(go);
		tick(f);
		expect(el(f).querySelector('rc-scale-dialog')).not.toBeNull();
		expect(said(f)).toContain('Scale shop on saha-textile-production: 2 → 3');
		expect(said(f)).toContain('shop 3 · api 2 · worker 1');
		(el(f).querySelector('rc-scale-dialog button.btn:not(.p)') as HTMLButtonElement).click();
		tick(f);
		expect(el(f).querySelector('rc-scale-dialog')).toBeNull();
		click(go);
		tick(f);
		expect(el(f).querySelector('rc-scale-dialog')).not.toBeNull();
		click(byText(el(f), '.xbtn', 'Scaling settings'));
		enter(byText(el(f), '.xbtn', 'Activity'));
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'scaling'], { queryParams: { tab: 'settings' } });
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'scaling'], { queryParams: { tab: 'activity' } });
	});

	it('a silent agent, a server busy with a deploy, staging, an unread layout and unknown figures', async () => {
		api.scaling = vi.fn(async () => ({ state: 'error', message: 'GitHub said no.' }));
		const quiet = panel(frame(), { silent: true });
		await settle(quiet, () => expect(said(quiet)).toContain('Agent silent'));
		expect(said(quiet)).toContain('standing count from copies: in docker/production/layouts/production.yaml');
		expect((el(quiet).querySelector('.xp') as HTMLElement).style.opacity).toBe('0.45');
		const busy = panel(
			frame({ scaler: { ...(frame().scaler as NonNullable<AgentFrame['scaler']>), busy: true } }),
			{
				env: 'staging',
			},
		);
		await settle(busy, () => expect(said(busy)).toContain('docker/production/layouts/staging.yaml'));
		enter(byText(el(busy).querySelector('[aria-label="shop copies"]') as HTMLElement, '[role="radio"]', '3'));
		tick(busy);
		expect(said(busy)).toContain('Waiting for the server');
		expect(said(busy)).toContain('A deploy, a move or a restart holds the server');
		const bare = panel(frame({ host: { ...frame().host, cores: [], memTotal: null, memUsed: null } }), {
			env: 'staging',
		});
		await settle(bare, () => expect(said(bare)).toContain('— of 0'));
		enter(byText(el(bare).querySelector('[aria-label="api copies"]') as HTMLElement, '[role="radio"]', '3'));
		tick(bare);
		expect(said(bare)).toContain('GitHub › Scale on its branch · it goes ahead after your check');
	});

	it('the layout it reads when the environment’s own cannot be read', () => {
		expect(layoutOr('production', LAYOUT)).toBe(LAYOUT);
		expect(layoutOr('saha-textile-staging', null)).toEqual({
			environment: 'staging',
			copies: undefined,
			scaling: undefined,
		});
		expect(layoutOr('elsewhere', null).environment).toBe('production');
	});
});

/* --------------------------------------------------------------------------------- Run › Servers › Scaling -- */

function screen(tab = 'settings', env = 'production', phone = false) {
	const f = mount(ScalingScreen, env, phone);
	f.componentRef.setInput('tab', tab);
	tick(f);
	return f;
}
const input = (f: ComponentFixture<unknown>, label: string) =>
	el(f).querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
const typeIn = (f: ComponentFixture<unknown>, label: string, value: string) => {
	const i = input(f, label);
	i.value = value;
	i.dispatchEvent(new Event('input'));
	tick(f);
};

describe('Run › Servers › Scaling › Settings (picture 4)', () => {
	it('the layout’s scaling as a form, the live signals, and Save as a pull request that keeps the servers and neverLeads', async () => {
		const f = screen();
		await settle(f, () => expect(said(f)).toContain('Room on this server'));
		await settle(f, () => expect(said(f)).toContain('room for 1 more copy'));
		expect(said(f)).toContain('Scaling ‹ Fleet');
		expect([...el(f).querySelectorAll('.xtop .xtag')].map((t) => t.textContent?.trim())).toEqual([
			'production',
			'saha-textile-production · 4 cores · 8.0 GB',
			'shop ×2 · api ×2',
		]);
		expect(el(f).querySelector('.xtop .xpill')?.textContent?.trim()).toBe('WATCH ONLY');
		expect(glued(f)).toContain(nospace('2range 2 to 3'));
		expect(glued(f)).toContain(nospace('1.9idle cores · 3.2 GB free'));
		expect(input(f, 'shop maximum').value).toBe('3');
		expect(input(f, 'shop up p95').value).toBe('1000');
		expect(input(f, 'quiet from').value).toBe('01:30');
		expect(said(f)).toContain('1 core · up to 768 MB');
		expect(said(f)).toContain('2 cores · up to 1.5 GB');
		expect(said(f)).toContain('shop 1,240 ms · api 160 ms');
		expect(el(f).querySelector('td .ta')?.textContent).toBe('shop 1,240 ms');
		expect(said(f)).toContain('0.06 %');
		expect(said(f)).toContain('53 % · busiest core 64 %');
		expect(said(f)).toContain('api 28 % · 0 % of a core');
		expect(said(f)).toContain('12 waiting');
		expect(said(f)).toContain('12 %');
		expect(said(f)).toContain('IST');
		expect(said(f)).toContain(FILE);
		const save = () => byText(el(f), '.xbtn', 'Save · opens a pull request · PIN') as HTMLElement;
		expect(save().getAttribute('aria-disabled')).toBe('true');
		click(save());
		tick(f);
		expect(el(f).querySelector('rc-k-dialog')).toBeNull();
		// A change: the shop's maximum to 4 and the mode to On.
		typeIn(f, 'shop maximum', '4');
		enter(byText(el(f), '[role="radio"]', 'On'));
		tick(f);
		expect(el(f).querySelector('.xtop .xpill')?.textContent?.trim()).toBe('ON');
		expect(save().className).toBe('xbtn p');
		enter(save());
		tick(f);
		expect(said(f)).toContain(`Opens a pull request on ${FILE} into main with the new scaling block.`);
		api.saveLayout.mockRejectedValueOnce(new Error('Wrong PIN or password.'));
		typePin(f, '135790');
		(el(f).querySelector('rc-k-dialog button.btn.p') as HTMLButtonElement).click();
		await settle(f, () =>
			expect(el(f).querySelector('rc-k-dialog .err')?.textContent).toBe('Wrong PIN or password.'),
		);
		typePin(f, '135790');
		(el(f).querySelector('rc-k-dialog button.btn.p') as HTMLButtonElement).click();
		await settle(f, () => expect(el(f).querySelector('rc-k-dialog')).toBeNull());
		const sent = api.saveLayout.mock.calls[1] as unknown as [string, string, string, string, LayoutFile];
		expect(sent.slice(0, 4)).toEqual(['p1', 'r1', 'production', '135790']);
		expect(sent[4].servers).toEqual(LAYOUT.servers);
		expect(sent[4].servers['saha-textile-db-3']?.neverLeads).toBe(true);
		expect(sent[4].copies).toEqual(LAYOUT.copies);
		expect(sent[4].scaling).toEqual({ parts: { shop: { max: 4 } } });
		expect(said(f)).toContain('Pull request #12 opened.');
		expect(el(f).querySelector('a.tc')?.getAttribute('href')).toBe('https://github.com/o/r/pull/12');
	});

	it('a number the file does not take, Discard, the defaults written as no block, and the dialog’s Cancel', async () => {
		api.saveLayout = vi.fn(async () => ({ message: 'Saved.', url: null }));
		const f = screen();
		await settle(f, () => expect(said(f)).toContain(FILE));
		typeIn(f, 'shop maximum', 'x');
		expect(input(f, 'shop maximum').value).toBe('');
		expect(said(f)).toContain('A number is outside what the layout file takes');
		click(byText(el(f), '.xbtn', 'Discard'));
		tick(f);
		expect(input(f, 'shop maximum').value).toBe('3');
		typeIn(f, 'quiet from', '01:00');
		enter(byText(el(f), '.xbtn', 'Discard'));
		tick(f);
		// Back to the defaults (On, up to 3): the file keeps no scaling block at all.
		enter(byText(el(f), '[role="radio"]', 'On'));
		tick(f);
		click(byText(el(f), '.xbtn', 'Save · opens a pull request · PIN'));
		tick(f);
		(el(f).querySelector('rc-k-dialog button.btn:not(.p)') as HTMLButtonElement).click();
		tick(f);
		expect(el(f).querySelector('rc-k-dialog')).toBeNull();
		click(byText(el(f), '.xbtn', 'Save · opens a pull request · PIN'));
		tick(f);
		// Pressing Save before the PIN is in does nothing.
		(el(f).querySelector('rc-k-dialog form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		expect(api.saveLayout).not.toHaveBeenCalled();
		typePin(f, '135790');
		(el(f).querySelector('rc-k-dialog form') as HTMLFormElement).dispatchEvent(new Event('submit'));
		await settle(f, () => expect(said(f)).toContain('Saved.'));
		const sent = api.saveLayout.mock.calls[0] as unknown as [string, string, string, string, LayoutFile];
		expect('scaling' in sent[4]).toBe(false);
		expect(el(f).querySelector('a.tc')).toBeNull();
		// The mode switch, the tabs and the way back to Fleet.
		enter(byText(el(f), '[role="radio"]', 'Off'));
		click(byText(el(f), '[role="tab"]', 'Activity'));
		enter(byText(el(f), '[role="tab"]', 'Settings'));
		enter(el(f).querySelector('.xtitle small'));
		click(el(f).querySelector('.xtitle small'));
		expect(navigate).toHaveBeenCalledWith([], { queryParams: { tab: 'activity' }, queryParamsHandling: 'merge' });
		expect(navigate).toHaveBeenCalledWith([], { queryParams: { tab: 'settings' }, queryParamsHandling: 'merge' });
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'fleet']);
	});

	it('this Mac, a layout GitHub would not give, no agent yet, and a frame without the newer figures', async () => {
		const mac = screen('settings', 'local');
		expect(said(mac)).toContain('Scaling runs on an environment on a server: pick Staging or Production.');
		expect(el(mac).querySelector('.xtop .xpill')).toBeNull();
		api.scaling = vi.fn(async () => ({ state: 'error', message: 'GitHub said no.' }));
		const refused = screen();
		await settle(refused, () => expect(said(refused)).toContain('GitHub said no.'));
		api = makeApi({ agents: vi.fn(async () => ({ agents: [], everyMs: 2000 })) });
		const none = screen();
		await settle(none, () => expect(said(none)).toContain('its agent has not sent yet'));
		expect(said(none)).toContain('1 core · up to —');
		expect(said(none)).toContain('shop — · api —');
		expect(said(none)).toContain('not read yet');
		const old = frame(
			{
				upstreamP95Ms: undefined,
				cpuPressurePct: undefined,
				requests: undefined,
				scaler: undefined,
				host: { ...frame().host, cpu: null, memTotal: null, memUsed: null, cores: [] },
			},
			[box('api-1', 'api', { state: 'exited' })],
		);
		api = makeApi({
			agents: vi.fn(async () => ({
				agents: [
					{
						environment: 'production',
						server: 'saha-textile-production',
						enrolledAt: iso(0),
						lastAt: iso(0),
						silent: false,
						frame: old,
					},
				],
				everyMs: 2000,
			})),
			scaling: vi.fn(async () =>
				view({
					...LAYOUT,
					scaling: {
						parts: { shop: { mode: 'watch' }, api: { mode: 'off' } },
						quiet: { zone: 'Europe/London' },
					},
				} as LayoutFile),
			),
		});
		const bare = screen();
		await settle(bare, () => expect(said(bare)).toContain('no shop on this server'));
		expect(glued(bare)).toContain(nospace('—idle cores · — free'));
		expect(said(bare)).toContain('saha-textile-production · 0 cores · —');
		expect(said(bare)).toContain('Europe/London');
		expect(el(bare).querySelector('.xtop .xpill')?.textContent?.trim()).toBe('ON');
		const full = frame({ host: { ...frame().host, cores: [99, 99, 99, 99] } }, [box('storefront-1', 'storefront')]);
		api = makeApi({
			agents: vi.fn(async () => ({
				agents: [
					{
						environment: 'production',
						server: 'saha-textile-production',
						enrolledAt: iso(0),
						lastAt: iso(0),
						silent: false,
						frame: full,
					},
				],
				everyMs: 2000,
			})),
		});
		const packed = screen();
		await settle(packed, () => expect(said(packed)).toContain('no room for another copy'));
		const many = frame({ host: { ...frame().host, cores: [0, 0, 0, 0], memUsed: 0 } }, [
			box('storefront-1', 'storefront'),
		]);
		api = makeApi({
			agents: vi.fn(async () => ({
				agents: [
					{
						environment: 'production',
						server: 'saha-textile-production',
						enrolledAt: iso(0),
						lastAt: iso(0),
						silent: false,
						frame: many,
					},
				],
				everyMs: 2000,
			})),
		});
		const roomy = screen();
		await settle(roomy, () => expect(said(roomy)).toContain('room for 3 more copies'));
	});

	it('reads and writes a setting by its path', () => {
		const s = resolveScaling(LAYOUT);
		expect(readPath(s, 'parts.shop.up.p95Ms')).toBe(1000);
		expect(readPath(writePath(s, 'quiet.from', '01:00'), 'quiet.from')).toBe('01:00');
		expect(readPath(writePath(s, 'parts.shop.max', ' 4 '), 'parts.shop.max')).toBe(4);
		expect(readPath(writePath(s, 'parts.shop.max', '4.5'), 'parts.shop.max')).toBeNaN();
		expect(s.parts.shop.max).toBe(3);
	});
});

describe('Run › Servers › Scaling › Activity (picture 5)', () => {
	it('the week’s figures, the chart, and every change and decision, filtered', async () => {
		const f = screen('activity');
		await settle(f, () => expect(el(f).querySelectorAll('tbody tr')).toHaveLength(6));
		expect(glued(f)).toContain(nospace('Changes · 7 days31 manual · 1 by deploys · 1 automatic'));
		expect(glued(f)).toContain(nospace('Would have changed1watch only'));
		expect(el(f).querySelector('.xp.hot')?.textContent).toMatch(/Refused · server full\s*1\s*today \d\d:\d\d/);
		expect(glued(f)).toContain(nospace('Now2 · 2shop · api'));
		expect(said(f)).toMatch(/today \d\d:\d\d to \d\d:\d\d · p95 · copies/);
		expect(el(f).querySelector('svg.xsvg')).not.toBeNull();
		expect(said(f)).toContain('When (IST)');
		expect(el(f).querySelector('tbody tr td')?.textContent?.trim()).toMatch(/^Today \d\d:\d\d$/);
		expect(el(f).querySelector('tbody a.chipg.g')?.getAttribute('href')).toBe(
			'https://github.com/o/r/actions/runs/3',
		);
		click(byText(el(f), '[role="tab"]', 'Changes'));
		tick(f);
		expect(el(f).querySelectorAll('tbody tr')).toHaveLength(4);
		enter(byText(el(f), '[role="tab"]', 'Watch only'));
		tick(f);
		expect(el(f).querySelectorAll('tbody tr')).toHaveLength(1);
		click(byText(el(f), '[role="tab"]', 'Refused'));
		tick(f);
		expect(el(f).querySelectorAll('tbody tr')).toHaveLength(1);
		click(byText(el(f), '[role="tab"]', 'All'));
		tick(f);
		expect(el(f).querySelectorAll('tbody tr')).toHaveLength(6);
	});

	it('nothing in 90 days, and no agent', async () => {
		api = makeApi({
			scalingActivity: vi.fn(async () => ({ rows: [] })),
			agents: vi.fn(async () => ({ agents: [], everyMs: 2000 })),
		});
		const f = screen('activity');
		await settle(f, () => expect(said(f)).toContain('No changes or decisions in the last 90 days.'));
		expect(glued(f)).toContain(nospace('Changes · 7 days00 manual · 0 by deploys'));
		expect(said(f)).toContain('none this week');
		expect(glued(f)).toContain(nospace('— · —shop · api'));
		expect(el(f).querySelector('.xp.hot')).toBeNull();
	});
});

/* ------------------------------------------------------------- tablet and phone (droplet brief Part 8) -- */

describe('Scaling on a tablet and a phone (Part 8)', () => {
	it('the Scale sheet: its question and shorter words, the PIN once why is given, then the approval, Escape and Cancel', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const views = [
			null,
			run({ status: 'waiting', waiting: [41] }),
			run({ status: 'completed', conclusion: 'success' }),
		];
		api.serverChange = vi.fn(async () => ({
			run: views.length > 1 ? (views.shift() ?? null) : (views[0] ?? null),
		}));
		const { f, closed } = dialog({}, true);
		const sheet = el(f).querySelector('form.xsheet') as HTMLElement;
		expect(sheet.getAttribute('style')).toContain('zoom: 1.41305; max-height: calc(88dvh / 1.41305)');
		expect(sheet.querySelector('b')?.textContent?.trim()).toBe('Scale shop: 2 → 3?');
		expect(said(f)).toContain('about 20 seconds later; nothing stops and no page fails. The next deploy keeps 3.');
		expect(said(f)).not.toContain('It keeps running');
		expect(said(f)).toContain('1.9 idle cores · 3.2 GB free; a copy needs 1 core and up to 768 MB');
		expect(said(f)).toContain('The scale starts when the sixth number is in.');
		// The boxes wait for why.
		expect((el(f).querySelector('.pinbox input') as HTMLInputElement).disabled).toBe(true);
		const why = el(f).querySelector('#rc-scale-why') as HTMLInputElement;
		why.value = 'Sale evening';
		why.dispatchEvent(new Event('input'));
		tick(f);
		typePin(f, '135790');
		await vi.waitFor(() =>
			expect(api.startServerChange).toHaveBeenCalledWith('p1', 'r1', 'production', 'scaling/scale', {
				server: 'saha-textile-production',
				part: 'shop',
				copies: 3,
				why: 'Sale evening',
				pin: '135790',
			}),
		);
		tick(f);
		expect(said(f)).toContain('Scaling…');
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		tick(f);
		expect(el(f).querySelector('.xpill.tv')?.textContent).toBe('APPROVAL');
		expect(said(f)).toContain('production · shop 2 → 3');
		expect(said(f)).toContain('The approval goes ahead when the sixth number is in.');
		typePin(f, '135790');
		await vi.waitFor(() => expect(api.reviewServerChange).toHaveBeenCalled());
		await vi.advanceTimersByTimeAsync(FOLLOW_MS);
		await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
		// Escape, a tap outside, Cancel by tap and by Enter close it; a tap on the sheet does not.
		const again = dialog({}, true);
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		(el(again.f).querySelector('.xov') as HTMLElement).click();
		const cancel = el(again.f).querySelector('form.xsheet > .xbtn') as HTMLElement;
		cancel.click();
		enter(cancel);
		(el(again.f).querySelector('form.xsheet') as HTMLElement).click();
		expect(again.closed).toHaveBeenCalledTimes(4);
		// On a desktop Escape is the kit dialog's own.
		const desk = dialog();
		document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		expect(desk.closed).toHaveBeenCalledTimes(1);
	});

	it('the Scale sheet when the run fails, with unknown figures', async () => {
		api.serverChange = vi.fn(async () => ({
			run: run({ status: 'completed', conclusion: 'failure', failure: 'No room: 1.1 GB free' }),
		}));
		const { f } = dialog({ room: { cores: 0, idle: null, totalMb: null, freeMb: null }, eachMb: null }, true);
		expect(said(f)).toContain('— idle cores · — free; a copy needs 1 core and up to —');
		const why = el(f).querySelector('#rc-scale-why') as HTMLInputElement;
		why.value = 'Sale';
		why.dispatchEvent(new Event('input'));
		tick(f);
		typePin(f, '135790');
		await settle(f, () => expect(el(f).querySelector('.err')?.textContent).toBe('No room: 1.1 GB free'));
		expect(el(f).querySelector('a.tc')?.getAttribute('href')).toBe('https://github.com/o/r/actions/runs/9');
	});

	it('the Copies cards one under another: the phone’s words, the figures, the room once a number is picked, and Scale asked of the page', async () => {
		const f = panel(frame(), { phone: true });
		const asked = vi.fn();
		f.componentInstance.asked.subscribe(asked);
		await settle(f, () => expect(said(f)).toContain('AUTO-SCALING · WATCH ONLY'));
		expect(said(f)).toContain('page server');
		expect(said(f)).toContain('2 · storefront-1, storefront-2');
		expect(said(f)).toContain('2 · auto range 2 to 3');
		expect(said(f)).toContain('Copies · now 2');
		expect(glued(f)).toContain(nospace('idle cores 1.9 free GB 3.2 parts 4'));
		// The worker's room shows once a number other than its count is picked.
		expect(el(f).querySelectorAll('.xmeter')).toHaveLength(4);
		const worker = el(f).querySelector('[aria-label="worker copies"]') as HTMLElement;
		expect([...worker.querySelectorAll('[role="radio"]')].map((r) => r.textContent?.trim())).toEqual([
			'1',
			'2',
			'3',
			'4',
		]);
		enter(byText(worker, '[role="radio"]', '2'));
		tick(f);
		expect(el(f).querySelectorAll('.xmeter')).toHaveLength(6);
		expect(said(f)).toContain('Scale worker to 2 · PIN');
		const shop = el(f).querySelector('[aria-label="shop copies"]') as HTMLElement;
		click(byText(shop, '[role="radio"]', '3'));
		tick(f);
		const go = byText(el(f), '.xbtn.p', 'Scale shop to 3 · PIN') as HTMLElement;
		click(go);
		enter(go);
		expect(asked).toHaveBeenCalledTimes(2);
		expect(asked.mock.calls[0]?.[0]).toMatchObject({ part: 'shop', from: 2, copies: 3 });
		expect(el(f).querySelector('rc-scale-dialog')).toBeNull();
		click(byText(el(f), '.xbtn', 'Scaling settings'));
		enter(byText(el(f), '.xbtn', 'Activity'));
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'scaling'], { queryParams: { tab: 'activity' } });
	});

	it('the Copies cards while the agent is silent, the server is busy, and with unknown figures', async () => {
		const quiet = panel(frame(), { phone: true, silent: true });
		await settle(quiet, () => expect(said(quiet)).toContain('Agent silent'));
		const busy = panel(
			frame({ scaler: { ...(frame().scaler as NonNullable<AgentFrame['scaler']>), busy: true } }),
			{
				phone: true,
			},
		);
		await settle(busy, () => expect(said(busy)).toContain('No change'));
		enter(byText(el(busy).querySelector('[aria-label="api copies"]') as HTMLElement, '[role="radio"]', '3'));
		tick(busy);
		expect(said(busy)).toContain('Waiting for the server');
		expect(said(busy)).toContain('A deploy, a move or a restart holds the server');
		const bare = panel(frame({ host: { ...frame().host, cores: [], memTotal: null, memUsed: null } }), {
			phone: true,
		});
		await settle(bare, () => expect(glued(bare)).toContain(nospace('idle cores — free GB —')));
	});

	it('the Copies page: the way back, its tags, the cards, the Scale sheet over them; and before the agent, and on this Mac', async () => {
		const f = mount(FleetCopiesPage, 'production', true);
		f.componentRef.setInput('server', 'saha-textile-production');
		const back = vi.fn();
		f.componentInstance.back.subscribe(back);
		tick(f);
		await settle(f, () => expect(said(f)).toContain('AUTO-SCALING · WATCH ONLY'));
		expect(el(f).querySelector('.xback')?.textContent?.trim()).toBe('‹ saha-textile-production');
		expect(el(f).querySelector('.xlt')?.textContent?.trim()).toBe('Copies');
		expect([...el(f).querySelectorAll('.xtags .xtag')].map((t) => t.textContent?.trim())).toEqual([
			'production',
			'shop ×2 · api ×2',
		]);
		click(byText(el(f).querySelector('[aria-label="shop copies"]') as HTMLElement, '[role="radio"]', '3'));
		tick(f);
		click(byText(el(f), '.xbtn.p', 'Scale shop to 3 · PIN'));
		tick(f);
		expect(el(f).querySelector('form.xsheet b')?.textContent?.trim()).toBe('Scale shop: 2 → 3?');
		(el(f).querySelector('form.xsheet > .xbtn') as HTMLElement).click();
		tick(f);
		expect(el(f).querySelector('form.xsheet')).toBeNull();
		click(el(f).querySelector('.xback'));
		enter(el(f).querySelector('.xback'));
		expect(back).toHaveBeenCalledTimes(2);
		// `mac`: the environment's first server; one copy each: no tag.
		api = makeApi({
			agents: vi.fn(async () => ({
				agents: [
					{
						environment: 'production',
						server: 'saha-textile-production',
						enrolledAt: iso(0),
						lastAt: iso(0),
						silent: false,
						frame: frame({}, [box('storefront-1', 'storefront')]),
					},
				],
				everyMs: 2000,
			})),
		});
		const mac = mount(FleetCopiesPage, 'production', true);
		mac.componentRef.setInput('server', 'mac');
		tick(mac);
		await settle(mac, () =>
			expect(el(mac).querySelector('.xback')?.textContent?.trim()).toBe('‹ saha-textile-production'),
		);
		expect(el(mac).querySelectorAll('.xtags .xtag')).toHaveLength(1);
		api = makeApi({ agents: vi.fn(async () => ({ agents: [], everyMs: 2000 })) });
		const none = mount(FleetCopiesPage, 'production', true);
		none.componentRef.setInput('server', 'app-1');
		tick(none);
		await settle(none, () =>
			expect(said(none)).toContain('The copies on app-1 come with its agent: it has not sent yet.'),
		);
		expect(el(none).querySelector('.xback')?.textContent?.trim()).toBe('‹ app-1');
		const local = mount(FleetCopiesPage, 'local', true);
		local.componentRef.setInput('server', 'mac');
		tick(local);
		expect(said(local)).toContain('Copies run on an environment on a server: pick Staging or Production.');
	});

	it(
		'Fleet › the server shows the Copies card, which opens the Copies page; an unread layout still gives the card',
		{ timeout: 20_000 },
		async () => {
			const f = mount(FleetScreen, 'production', true, { server: 'saha-textile-production' });
			tick(f);
			await settle(f, () =>
				expect(said(f)).toContain('Copiesshop 2 · api 2 · shop busy · auto-scaling watch only'),
			);
			const card = [...el(f).querySelectorAll('.xcard')].find((c) =>
				c.textContent?.includes('Copies'),
			) as HTMLElement;
			expect(card.classList.contains('hot')).toBe(true);
			click(card);
			enter(card);
			expect(navigate).toHaveBeenCalledWith([], {
				queryParams: { list: 'copies' },
				queryParamsHandling: 'merge',
			});
			const page = mount(FleetScreen, 'production', true, { server: 'saha-textile-production', list: 'copies' });
			tick(page);
			await settle(page, () => expect(el(page).querySelector('.xlt')?.textContent?.trim()).toBe('Copies'));
			click(el(page).querySelector('.xback'));
			expect(navigate).toHaveBeenCalledWith([], { queryParams: { list: null }, queryParamsHandling: 'merge' });
			api.scaling = vi.fn(async () => ({ state: 'error', message: 'GitHub said no.' }));
			const calm = frame({ upstreamP95Ms: { shop: 300, api: 160, admin: null, worker: null } });
			api.agents = vi.fn(async () => ({
				agents: [
					{
						environment: 'production',
						server: 'saha-textile-production',
						enrolledAt: iso(0),
						lastAt: iso(0),
						silent: false,
						frame: calm,
					},
				],
				everyMs: 2000,
			}));
			const unread = mount(FleetScreen, 'production', true, { server: 'saha-textile-production' });
			tick(unread);
			await settle(unread, () => expect(said(unread)).toContain('Copiesshop 2 · api 2 · auto-scaling on'));
			expect(
				(
					[...el(unread).querySelectorAll('.xcard')].find((c) =>
						c.textContent?.includes('Copies'),
					) as HTMLElement
				).className,
			).not.toContain('hot');
		},
	);

	it('Scaling › Settings as panels: the switches, the figures, the ranges, the signals, and Save once something changed', async () => {
		const f = screen('settings', 'production', true);
		await settle(f, () => expect(said(f)).toContain(FILE));
		expect(el(f).querySelector('.xlt')?.textContent?.trim()).toBe('Scaling');
		expect(el(f).querySelector('.xback')?.textContent?.trim()).toBe('‹ Fleet');
		const envs = el(f).querySelector('[aria-label="Environment"]') as HTMLElement;
		expect([...envs.querySelectorAll('[role="tab"]')].map((t) => t.textContent?.trim())).toEqual([
			'Local',
			'Staging',
			'Prod',
		]);
		expect(el(f).querySelector('.xtag.c')?.textContent?.trim()).toBe('saha-textile-production · 4 cores · 8.0 GB');
		expect(glued(f)).toContain(nospace('shop 2 api 2 idle cores 1.9'));
		expect(said(f)).toContain('range 2 to 3 each · 3.2 GB free · room for 1 more copy');
		expect(said(f)).toContain('1 core · up to 768 MB');
		expect(said(f)).toContain('1 · stays one copy; its queue only alerts (below)');
		expect(said(f)).toContain('the edge’s request log (Nginx) · starts a scale up or down · api 160 ms');
		expect(said(f)).toContain('the edge’s request log · a shop scale up over 1 % for 1 min');
		expect(said(f)).toContain('53 %');
		expect(said(f)).toContain('api 28 · 0 %');
		expect(said(f)).toContain('12 waiting');
		expect(said(f)).toContain(
			`In ${FILE} (copies: and the scaling: block): a change is a pull request like Save layout.`,
		);
		expect(input(f, 'shop up errors').value).toBe('1');
		expect(input(f, 'CPU guard').value).toBe('85');
		expect(input(f, 'queue alert').value).toBe('500');
		const save = () => byText(el(f), '.xbtn', 'Save · opens a pull request · PIN') as HTMLElement;
		expect(save().getAttribute('aria-disabled')).toBe('true');
		click(save());
		tick(f);
		expect(el(f).querySelector('rc-k-dialog')).toBeNull();
		typeIn(f, 'api maximum', '4');
		expect(said(f)).toContain('shop 2 to 3 · api 2 to 4 · 3.2 GB free');
		enter(save());
		tick(f);
		expect(el(f).querySelector('.xpb rc-k-dialog')).not.toBeNull();
		(el(f).querySelector('rc-k-dialog button.btn:not(.p)') as HTMLButtonElement).click();
		tick(f);
		click(byText(el(f), '.xbtn', 'Discard'));
		enter(byText(el(f), '.xbtn', 'Discard'));
		tick(f);
		expect(input(f, 'api maximum').value).toBe('3');
		enter(byText(el(f), '[role="radio"]', 'On'));
		click(byText(el(f), '[role="radio"]', 'Off'));
		tick(f);
		expect(el(f).querySelector('.xpill')?.textContent?.trim()).toBe('OFF');
		click(byText(envs, '[role="tab"]', 'Staging'));
		enter(byText(envs, '[role="tab"]', 'Prod'));
		expect(TestBed.inject(ConsoleState).environment()).toBe('production');
		const tabs = el(f).querySelector('[aria-label="Scaling"]') as HTMLElement;
		click(byText(tabs, '[role="tab"]', 'Activity'));
		enter(byText(tabs, '[role="tab"]', 'Settings'));
		click(el(f).querySelector('.xback'));
		enter(el(f).querySelector('.xback'));
		expect(navigate).toHaveBeenCalledWith(['/p', 'p1', 'r', 'r1', 'fleet']);
	});

	it('Scaling on this Mac, and with no agent yet, on a phone', async () => {
		const mac = screen('settings', 'local', true);
		expect(said(mac)).toContain('Scaling runs on an environment on a server: pick Staging or Production.');
		expect(el(mac).querySelector('.xpill')).toBeNull();
		api = makeApi({ agents: vi.fn(async () => ({ agents: [], everyMs: 2000 })) });
		const none = screen('settings', 'production', true);
		await settle(none, () => expect(said(none)).toContain('its agent has not sent yet'));
		expect(el(none).querySelector('.xtag.c')).toBeNull();
		expect(said(none)).toContain('not read yet');
		expect(said(none)).toContain('—');
	});

	it('Scaling › Activity on a phone: the week, the small chart and its legend, and the rows, filtered', async () => {
		const f = screen('activity', 'production', true);
		await settle(f, () => expect(said(f)).toContain('Today'));
		expect(glued(f)).toContain(nospace('changes 3 would have 1 refused 1'));
		expect(said(f)).toMatch(
			/the last 7 days · 1 manual · 1 by deploys · 1 automatic · refused today \d\d:\d\d · now shop 2 · api 2/,
		);
		expect(el(f).querySelector('svg.xsvg')?.getAttribute('viewBox')).toBe('0 0 276 120');
		expect(said(f)).toContain('- - up line 1,000 ms');
		expect(said(f)).toMatch(
			/shop · 3 → 2 ● done · stopped in 31 s Today \d\d:\d\d · “Sale over” · owner · console/,
		);
		expect(el(f).querySelector('a.chipg.g')?.getAttribute('href')).toBe('https://github.com/o/r/actions/runs/3');
		const filter = el(f).querySelector('[aria-label="Activity"]') as HTMLElement;
		click(byText(filter, '[role="tab"]', 'Refused'));
		tick(f);
		expect(said(f)).toContain('shop · would 3 → 4');
		expect(said(f)).not.toContain('shop · 3 → 2');
		enter(byText(filter, '[role="tab"]', 'All'));
		api = makeApi({ scalingActivity: vi.fn(async () => ({ rows: [] })) });
		const empty = screen('activity', 'production', true);
		await settle(empty, () =>
			expect(said(empty)).toContain('the last 7 days · 0 manual · 0 by deploys · now shop 2 · api 2'),
		);
		expect(said(empty)).toContain('No changes or decisions in the last 90 days.');
		expect(el(empty).querySelector('.n.ta')).toBeNull();
	});
});

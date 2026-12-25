import { type Type } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	AlertLine,
	alertPlace,
	FleetAlerts,
	alertCard,
	alertMarks,
	alertMetric,
	alertSpan,
	alertState,
	alertTimeline,
} from './fleet-alerts';
import { FleetLogs, STARTER_VIEWS, levelOf, logBins, matches, mergeLines, readViews } from './fleet-logs';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { KitLogHist } from '../kit/loghist';

import type { Alert } from '@saha-textile/release-console-contracts';

const now = Date.parse('2026-12-05T11:00:00.000Z');
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
const alert = (over: Partial<Alert> = {}): Alert => ({
	id: 1,
	rule: 'disk',
	subject: 'start-up disk',
	level: 'amber',
	title: 'Start-up disk 88% full',
	detail: '100 GB free.',
	firedAt: iso(60 * 60_000),
	resolvedAt: null,
	acknowledgedAt: null,
	snoozedUntil: null,
	...over,
});

describe('the merged log stream (D2.5)', () => {
	it('merges streams by their own time, keeps untimed lines after the line before, and colours each stream', () => {
		const lines = mergeLines([
			{
				name: 'saha-textile-api',
				lines: ['2026-12-05T10:00:02Z {"level":"error","message":"boom","requestId":"r1"}', 'untimed'],
			},
			{ name: 'saha-textile-edge', lines: ['2026-12-05T10:00:01Z GET / 200', '2026-12-05T10:00:03Z WARN slow'] },
		]);
		expect(lines.map((l) => [l.label.trim(), l.key, l.message])).toEqual([
			['edge', 'k2', 'GET / 200'],
			['api', 'k1', 'boom'],
			['api', 'k1', 'untimed'],
			['edge', 'k2', 'WARN slow'],
		]);
		expect(lines.map(levelOf)).toEqual(['info', 'err', 'info', 'warn']);
		expect(mergeLines([{ name: 'x', lines: ['a'] }])[0]?.at).toBeNull();
	});

	it('finds a request id, /a regex/, or words; a broken regex finds its words', () => {
		const [l] = mergeLines([
			{
				name: 'saha-textile-api',
				lines: ['2026-12-05T10:00:00Z {"message":"Payment refused","requestId":"abc"}'],
			},
		]);
		const line = l as NonNullable<typeof l>;
		expect([matches(line, ''), matches(line, 'abc'), matches(line, 'payment'), matches(line, 'nope')]).toEqual([
			true,
			true,
			true,
			false,
		]);
		expect([matches(line, '/refused$/'), matches(line, '/^x/'), matches(line, '/api/')]).toEqual([
			true,
			false,
			true,
		]);
		expect([matches(line, '/(/'), matches({ ...line, message: 'a /(/ b' }, '/(/')]).toEqual([false, true]);
	});

	it('counts lines and errors a minute over the hour, and reads saved views safely', () => {
		const lines = mergeLines([
			{
				name: 'a',
				lines: [
					'2026-12-05T10:59:10Z {"level":"error","message":"x"}',
					'2026-12-05T10:59:20Z ok',
					'2026-12-05T09:00:00Z too old',
				],
			},
		]);
		const bins = logBins(lines, now);
		expect(bins).toHaveLength(60);
		expect(bins.at(-1)).toEqual({ lines: 2, errors: 1 });
		localStorage.removeItem('rc-log-views');
		expect(readViews()).toBe(STARTER_VIEWS);
		localStorage.setItem('rc-log-views', '[{"name":"Mine","find":"x","levels":["err"]}]');
		expect(readViews().map((v) => v.name)).toEqual(['Mine']);
		localStorage.setItem('rc-log-views', 'not json');
		expect(readViews()).toBe(STARTER_VIEWS);
		localStorage.setItem('rc-log-views', '[]');
		expect(readViews()).toBe(STARTER_VIEWS);
		localStorage.removeItem('rc-log-views');
	});
});

describe('an alert’s words, figure and timeline (D2.6)', () => {
	it('is open, seen (acknowledged or snoozed) or closed, with its stripe, pill and words', () => {
		expect(alertState(alert(), now)).toBe('open');
		expect(alertState(alert({ acknowledgedAt: iso(1) }), now)).toBe('seen');
		expect(alertState(alert({ snoozedUntil: iso(-60_000) }), now)).toBe('seen');
		expect(alertState(alert({ snoozedUntil: iso(60_000) }), now)).toBe('open');
		expect(alertState(alert({ resolvedAt: iso(1) }), now)).toBe('closed');
		expect(alertCard(alert({ level: 'red' }), now)).toMatchObject({ stripe: 'r', tone: 'tr', pill: 'tr' });
		expect(alertCard(alert(), now)).toMatchObject({ stripe: 'a', sub: 'start-up disk · this Mac · 1 h' });
		expect(alertCard(alert({ acknowledgedAt: iso(1) }), now)).toMatchObject({ stripe: 'g', tone: '', pill: 'tg' });
		// A server's alert says where: its server, or its environment for the server itself.
		expect(alertPlace(alert({ subject: 'staging/app-1/saha-textile-api-1' }))).toEqual({
			environment: 'staging',
			server: 'app-1',
			container: 'saha-textile-api-1',
		});
		expect(alertPlace(alert())).toBeNull();
		expect(alertCard(alert({ subject: 'staging/app-1/saha-textile-api-1' }), now).sub).toBe('api-1 · app-1 · 1 h');
		expect(alertCard(alert({ subject: 'staging/app-1' }), now).sub).toBe('app-1 · staging · 1 h');
		expect(alertCard(alert({ resolvedAt: iso(120 * 60_000), subject: 'saha-textile-api' }), now)).toMatchObject({
			stripe: 'm',
			pill: 'tm',
			sub: 'api · ended 2 h ago',
		});
	});

	it('draws the disk, a container’s memory or the errors, over the alert’s time with its flags', () => {
		expect(alertMetric(alert())?.limit?.at).toBe(85);
		expect(alertMetric(alert({ rule: 'errors-rising' }))?.limit?.at).toBe(5);
		expect(alertMetric(alert({ rule: 'container-down' }))?.limit).toBeNull();
		expect(alertMetric(alert({ rule: 'helper-down' }))).toBeNull();
		// A server's own rules (its agent's history draws them).
		expect(alertMetric(alert({ rule: 'server-disk' }))?.limit?.at).toBe(85);
		expect(alertMetric(alert({ rule: 'container-memory' }))?.limit?.at).toBe(90);
		expect(alertMetric(alert({ rule: 'container-restarting' }))?.limit).toBeNull();
		expect(alertMetric(alert({ rule: 'container-unhealthy' }))?.kind).toBe('container');
		expect(alertMetric(alert({ rule: 'agent-silent' }))).toBeNull();
		expect(alertSpan(alert(), now)).toBe(90);
		expect(alertSpan(alert({ firedAt: iso(0), resolvedAt: iso(0) }), now)).toBe(40);
		expect(alertSpan(alert({ firedAt: iso(5 * 86_400_000) }), now)).toBe(1440);
		expect(alertSpan(alert({ firedAt: iso(-3_600_000) }), now)).toBe(30);
		const times = [now - 70 * 60_000, now - 60 * 60_000, now - 10 * 60_000, now];
		expect(alertMarks(alert({ acknowledgedAt: iso(9 * 60_000), resolvedAt: iso(0) }), times)).toEqual([
			{ at: 1, label: 'raised' },
			{ at: 2, label: 'seen' },
			{ at: 3, label: 'ended' },
		]);
		expect(alertMarks(alert(), [now])).toEqual([]);
		expect(
			alertTimeline(
				alert({
					acknowledgedAt: iso(50 * 60_000),
					snoozedUntil: iso(-600_000),
					resolvedAt: iso(0),
					detail: '',
				}),
			).map((e) => [e.tone, e.text]),
		).toEqual([
			['a', 'raised · Start-up disk 88% full'],
			['v', 'acknowledged in the console'],
			['g', 'ended'],
			['c', 'snoozed until this time'],
		]);
		expect(alertTimeline(alert({ level: 'red' }))[0]?.tone).toBe('r');
	});
});

function makeApi() {
	const logs = (name: string) => ({
		container: name,
		lines: [
			`${iso(120_000)} {"level":"error","message":"payment refused","requestId":"req-1"}`,
			`${iso(60_000)} WARN slow query`,
			`${iso(30_000)} hello from ${name}`,
		],
	});
	return {
		docker: vi.fn(async () => ({
			at: iso(0),
			cpus: 4,
			containers: [
				{ name: 'saha-textile-mongo', image: 'm', state: 'running', status: 'Up', ports: '' },
				{ name: 'saha-textile-api', image: 'a', state: 'running', status: 'Up', ports: '' },
				{ name: 'saha-textile-edge', image: 'e', state: 'running', status: 'Up', ports: '' },
				{ name: 'saha-textile-old', image: 'o', state: 'exited', status: 'Exited', ports: '' },
			],
			stats: [
				{
					name: 'saha-textile-api',
					cpuPercent: 1,
					memoryBytes: 50,
					memoryLimitBytes: 100,
					netRxBytes: 0,
					netTxBytes: 0,
					blockReadBytes: 0,
					blockWriteBytes: 0,
					pids: 1,
				},
			],
		})),
		logs: vi.fn(async (name: string) => logs(name)),
		// No trace carries a request (tracing off): a request id shows only its lines.
		traceOfRequest: vi.fn(async () => ({ id: null as string | null })),
		serverState: vi.fn(async () => ({
			containers: {
				items: [
					{ service: 'api', name: 'shop-api-1', state: 'running' },
					{ service: 'worker', name: 'shop-worker-1', state: 'exited' },
				],
			},
		})),
		serverLogs: vi.fn(async (_p: string, _r: string, _e: string, service: string) => logs(service)),
		alerts: vi.fn(async () => ({
			checkedAt: iso(0),
			rules: [
				{
					rule: 'disk',
					label: 'Start-up disk filling',
					watches: 'this Mac',
					firesWhen: 'over 85%',
					sendsTo: 'Attention',
					state: 'firing',
					note: null,
				},
			],
			firing: [
				alert(),
				alert({
					id: 2,
					rule: 'container-down',
					subject: 'saha-textile-api',
					level: 'red',
					title: 'api is exited',
					acknowledgedAt: iso(1),
				}),
				alert({
					id: 3,
					rule: 'helper-down',
					subject: 'Mac helper',
					title: 'helper silent',
					snoozedUntil: iso(-600_000),
				}),
			],
			recent: [
				alert({
					id: 4,
					rule: 'errors-rising',
					subject: 'local stack',
					title: 'errors',
					resolvedAt: iso(60_000),
				}),
			],
		})),
		history: vi.fn(async (source: string, names: string[]) =>
			names.map((name) => ({
				source,
				name,
				points: [
					[now - 120_000, name === 'disk_total' ? 100 : 88],
					[now, name === 'disk_total' ? 100 : 89],
				],
			})),
		),
		requests: vi.fn(async () => ({ series: [[now, 10, 0.06, 100]] })),
		acknowledgeAlert: vi.fn(async () => alert()),
		snoozeAlert: vi.fn(async () => alert()),
		restartContainer: vi.fn(async () => ({ restarted: 'x' })),
		// The chosen container alert's container: killed by its memory limit 5 minutes ago, back 3 seconds later.
		container: vi.fn(async () => ({
			facts: { started: iso(297_000), finished: iso(300_000), oomKilled: true, restarts: 1 },
		})),
		agents: vi.fn(async () => ({ agents: [], everyMs: 30_000 })),
		pushInbox: vi.fn(async () => ({
			items: [
				{
					id: 'deploy-1-finished',
					kind: 'deploy-finished',
					where: 'Staging',
					what: 'deploy finished',
					body: 'A deploy finished.',
					url: '/p/p1/r/r1/deploy',
					at: iso(120_000),
				},
				{
					id: 'weekly-2026-12-07',
					kind: 'accepted-warnings',
					where: 'Layouts',
					what: 'weekly accepted-warnings list',
					body: 'This week’s accepted warnings.',
					url: '/p/p1/r/r1/layout',
					at: iso(60_000),
				},
			],
		})),
	};
}
let api = makeApi();
let navigate = vi.fn(async () => true);
let ids: [string | null, string | null] = ['p1', 'r1'];
let envs = [
	{ name: 'local', label: 'Local', cloudId: null },
	{ name: 'staging', label: 'Staging', cloudId: 'do-1' },
];

function draw<T>(
	type: Type<T>,
	phone: boolean,
	query: Record<string, string> = {},
	inputs: Record<string, unknown> = {},
	env = 'local',
): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	navigate = vi.fn(async () => true);
	const map = convertToParamMap(query);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ConsoleApi, useValue: api },
			{ provide: Router, useValue: { navigate, navigateByUrl: navigate } },
			{
				provide: ActivatedRoute,
				useValue: { queryParamMap: new BehaviorSubject(map), snapshot: { queryParamMap: map } },
			},
			{
				provide: ConsoleContext,
				useValue: { environments: () => envs, projectId: () => ids[0], repoId: () => ids[1] },
			},
		],
	});
	TestBed.inject(ConsoleState).setEnvironment(env);
	const f = TestBed.createComponent(type);
	for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
	f.detectChanges();
	return f;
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
	envs = [
		{ name: 'local', label: 'Local', cloudId: null },
		{ name: 'staging', label: 'Staging', cloudId: 'do-1' },
	];
	localStorage.removeItem('rc-log-views');
	ids = ['p1', 'r1'];
});

// Each test draws a whole screen: a busy machine needs more than Vitest's 5 s.
describe('Run › Live logs (D2.5, P6)', { timeout: 20_000 }, () => {
	it('merges the front ends and the API, counts levels, finds, pauses, filters a request and saves a view', async () => {
		const f = draw(FleetLogs, false);
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(6));
		expect(texts(f, '.xp .xm[aria-pressed="true"]')).toEqual(['edge', 'api']);
		// The counts are of the last hour's lines, a read of its own that can answer after the lines on screen.
		await settle(f, () => expect(texts(f, '.xtop .xpill')).toEqual(['ERR 2', 'WARN 2', 'INFO 2']));
		expect(el(f).querySelector('.xtitle small')?.textContent).toBe('this Mac');
		// Levels: errors off, then back.
		const [err] = [...el(f).querySelectorAll('.xtop .xpill')] as HTMLElement[];
		click(f, err);
		expect(el(f).querySelectorAll('.xlog > div').length).toBe(4);
		enter(f, err);
		// Find, a request id, and a saved view.
		const input = el(f).querySelector('input') as HTMLInputElement;
		input.value = 'slow';
		input.dispatchEvent(new Event('input'));
		f.detectChanges();
		expect(el(f).querySelectorAll('.xlog > div').length).toBe(2);
		click(
			f,
			[...el(f).querySelectorAll('span')].find((s) => s.textContent?.trim() === '+ Save this view'),
		);
		expect(JSON.parse(localStorage.getItem('rc-log-views') ?? '[]').at(-1)).toMatchObject({ name: 'slow' });
		input.value = '';
		input.dispatchEvent(new Event('input'));
		f.detectChanges();
		click(f, el(f).querySelector('.xlog span[role="link"]'));
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(2));
		enter(f, el(f).querySelector('.xlog span[role="link"]'));
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(6));
		click(
			f,
			[...el(f).querySelectorAll('.xp .xm')].find((s) => s.textContent?.includes('Errors and warnings')),
		);
		expect(el(f).querySelectorAll('.xlog > div').length).toBe(4);
		click(f, el(f).querySelector('.xtop .xbtn[role="button"]'));
		expect(el(f).querySelector('.xtop .xbtn[role="button"]')?.textContent).toContain('Resume · 0 new');
		enter(f, el(f).querySelector('.xtop .xbtn[role="button"]'));
		// A stream switched on and off.
		const mongo = [...el(f).querySelectorAll('[aria-pressed="false"]')].find((s) =>
			s.textContent?.includes('mongo'),
		);
		click(f, mongo);
		await settle(f, () => expect(texts(f, '.xp .xm[aria-pressed="true"]')).toEqual(['edge', 'api', 'mongo']));
		enter(f, [...el(f).querySelectorAll('.xp .xm[aria-pressed="true"]')][2]);
		expect(texts(f, '.xp .xm[aria-pressed="true"]')).toEqual(['edge', 'api']);
		expect(el(f).querySelector('rc-k-loghist')?.getAttribute('aria-label')).toContain('lines in 60 minutes');
	});

	it('opens on an address’s container and errors, says when nothing matches, and saves levels alone', async () => {
		const f = draw(FleetLogs, false, { container: 'saha-textile-mongo' }, { mode: 'errors' });
		// The stream chip and its lines arrive separately; on a busy machine the lines come later.
		await settle(f, () => {
			expect(texts(f, '.xp .xm[aria-pressed="true"]')).toEqual(['mongo']);
			expect(el(f).querySelectorAll('.xlog > div').length).toBe(2);
		});
		expect(el(f).textContent).not.toContain('+ Save this view');
		click(f, [...el(f).querySelectorAll('.xtop .xpill')][1]);
		click(
			f,
			[...el(f).querySelectorAll('span')].find((s) => s.textContent?.trim() === '+ Save this view'),
		);
		expect(JSON.parse(localStorage.getItem('rc-log-views') ?? '[]').at(-1)).toMatchObject({ name: 'Errors' });
		click(f, [...el(f).querySelectorAll('.xtop .xpill')][0]);
		expect(el(f).textContent).toContain('No line matches.');
		click(f, el(f).querySelector('.xp .xm[aria-pressed="true"]'));
		expect(el(f).textContent).toContain('Choose a stream to follow.');
		const g = draw(FleetLogs, false, { request: 'req-1' }, { mode: 'request' });
		await settle(g, () => expect(el(g).querySelectorAll('.xlog > div').length).toBe(2));
	});

	it('opens a request’s trace from its id, where this computer keeps one; a server’s shows its lines', async () => {
		api.traceOfRequest.mockResolvedValue({ id: 'abcdef0123456789' });
		const f = draw(FleetLogs, false);
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(6));
		expect(el(f).textContent).toContain('click a request id to open its trace');
		click(f, el(f).querySelector('.xlog span[role="link"]'));
		await settle(f, () =>
			expect(went()).toEqual([
				['/p', 'p1', 'r', 'r1', 'traces'],
				{ queryParams: { tab: 'waterfall', trace: 'abcdef0123456789' } },
			]),
		);
		// A failed read shows only the request's lines.
		api.traceOfRequest.mockRejectedValue(new Error('helper down'));
		click(f, el(f).querySelector('.xlog span[role="link"]'));
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(2));
		const server = draw(FleetLogs, false, {}, {}, 'staging');
		await settle(server, () => expect(el(server).querySelectorAll('.xlog > div').length).toBe(3));
		api.traceOfRequest.mockClear();
		click(server, el(server).querySelector('.xlog span[role="link"]'));
		expect(api.traceOfRequest).not.toHaveBeenCalled();
	});

	it('reads a server’s streams through its observer', async () => {
		const f = draw(FleetLogs, false, {}, {}, 'staging');
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(3));
		expect(api.serverLogs).toHaveBeenCalledWith('p1', 'r1', 'staging', 'api');
		expect(el(f).querySelector('.xtitle small')?.textContent).toContain('staging · through its read-only observer');
		expect(el(f).textContent).toContain('masked on the server');
		expect(api.docker).not.toHaveBeenCalled();
		ids = [null, null];
		const bare = draw(FleetLogs, false, {}, {}, 'staging');
		await settle(bare, () => expect(api.serverLogs).toHaveBeenCalledWith('', '', 'staging', 'api'));
		expect(api.serverState).toHaveBeenCalledWith('', '', 'staging');
	});

	it('on the phone: stream chips, the errors chip, a line opened, and pause', async () => {
		const f = draw(FleetLogs, true);
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(6));
		expect(texts(f, '.xtags .xtag')).toEqual(['edge', 'api', 'mongo', 'errors']);
		const errors = [...el(f).querySelectorAll('.xtags .xtag')].at(-1) as HTMLElement;
		click(f, errors);
		expect(errors.getAttribute('style')).toContain('rgba(255, 79, 109');
		expect(el(f).querySelectorAll('.xlog > div').length).toBe(4);
		enter(f, errors);
		click(f, [...el(f).querySelectorAll('.xtags .xtag')][0]);
		enter(f, [...el(f).querySelectorAll('.xtags .xtag')][0]);
		const line = el(f).querySelector('.xlog > div') as HTMLElement;
		click(f, line);
		expect(line.style.whiteSpace).toBe('normal');
		const req = line.querySelector('span[role="link"]') as HTMLElement;
		click(f, req);
		await settle(f, () => expect(el(f).querySelectorAll('.xlog > div').length).toBe(2));
		enter(f, el(f).querySelector('.xlog span[role="link"]'));
		enter(f, el(f).querySelector('.xlog > div'));
		click(f, el(f).querySelector('.xpb > .xbtn'));
		expect(el(f).querySelector('.xpb > .xbtn')?.textContent).toContain('Resume · 0 new');
		enter(f, el(f).querySelector('.xpb > .xbtn'));
	});

	it('draws the minutes with errors stacked in red, at its box’s width', () => {
		let fire: () => void = () => undefined;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(cb: () => void) {
					fire = cb;
				}
				observe = vi.fn();
				disconnect = vi.fn();
			},
		);
		TestBed.resetTestingModule();
		const f = TestBed.createComponent(KitLogHist);
		f.componentRef.setInput('bins', [
			{ lines: 4, errors: 1 },
			{ lines: 2, errors: 0 },
		]);
		f.detectChanges();
		fire();
		f.detectChanges();
		expect((f.nativeElement as HTMLElement).querySelectorAll('rect').length).toBe(3);
		expect((f.nativeElement as HTMLElement).getAttribute('aria-label')).toBe('6 lines in 2 minutes, 1 errors');
		vi.stubGlobal('ResizeObserver', undefined);
		const g = TestBed.createComponent(KitLogHist);
		g.componentRef.setInput('bins', []);
		g.detectChanges();
		expect((g.nativeElement as HTMLElement).querySelector('svg')?.getAttribute('width')).toBe('600');
	});
});

// Each test draws a whole screen: a busy machine needs more than Vitest's 5 s.
describe('Watch › Alerts (D2.6, P7, P8)', { timeout: 20_000 }, () => {
	it('lists open, seen and closed alerts, opens the first, and acts on it', async () => {
		const f = draw(FleetAlerts, false);
		await settle(f, () => expect(el(f).querySelectorAll('.xrow.c12 .xcard').length).toBe(4));
		expect(texts(f, '.xcard .xpill')).toEqual(['OPEN', 'SEEN', 'SEEN', 'CLOSED']);
		expect(el(f).querySelector('.xp.hot .xh')?.textContent).toContain('A-1 · Start-up disk 88% full');
		// D2.6's heading names the environment the top switch picks.
		expect(el(f).querySelector('.xh small')?.textContent).toBe('local');
		const [snooze, ack] = [...el(f).querySelectorAll('.xp.hot .xh .xbtn')] as HTMLElement[];
		click(f, ack);
		await settle(f, () => expect(api.acknowledgeAlert).toHaveBeenCalledWith(1));
		enter(f, ack);
		click(f, snooze);
		await settle(f, () => expect(api.snoozeAlert).toHaveBeenCalledWith(1, 60));
		enter(f, snooze);
		expect(texts(f, '.xm')).toContain('Empty the Trash; files moved there still take space.');
		click(f, [...el(f).querySelectorAll('.xrow.c11 .xbtn')][0]);
		expect(went()).toEqual([['/p', 'p1', 'r', 'r1', 'fleet'], { queryParams: { server: 'mac' } }]);
		enter(f, [...el(f).querySelectorAll('.xrow.c11 .xbtn')][0]);
		click(f, el(f).querySelectorAll('.xrow.c12 .xcard')[1]);
		expect(went()?.[1]).toEqual({ queryParams: { alert: 2 }, queryParamsHandling: 'merge' });
		enter(f, el(f).querySelectorAll('.xrow.c12 .xcard')[1]);
		expect(texts(f, 'rc-k-blocks .ch, rc-k-blocks .pgh').join(' ')).toContain('Rules');
	});

	it('shows a chosen alert’s state, links and figure, and a quiet week', async () => {
		const pages = [
			['2', 'SEEN', ['Open container', 'Open logs']],
			['3', undefined, []],
			['4', 'CLOSED', ['Open logs', 'Open traces']],
		] as const;
		for (const [id, pill, links] of pages) {
			const f = draw(FleetAlerts, false, { alert: id });
			await settle(f, () =>
				expect(el(f).querySelector('.xrow.c12 > .xp:last-child .xh')?.textContent).toContain(`A-${id}`),
			);
			expect(el(f).querySelector('.xrow.c12 > .xp:last-child .xh .xpill')?.textContent).toBe(pill);
			expect(texts(f, '.xrow.c11 .xbtn')).toEqual(links);
		}
		const seen = draw(FleetAlerts, false, { alert: '2' });
		await settle(seen, () => expect(el(seen).querySelector('.xp.crit')).not.toBeNull());
		click(seen, [...el(seen).querySelectorAll('.xrow.c11 .xbtn')][1]);
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'tail'],
			{ queryParams: { tab: 'errors', container: 'saha-textile-api' } },
		]);
		api.alerts.mockResolvedValue({
			checkedAt: null,
			rules: [],
			firing: [alert({ rule: 'run-failed' }), alert({ id: 9, rule: 'key-expiring' })],
			recent: [],
		} as never);
		const run = draw(FleetAlerts, false);
		await settle(run, () => expect(texts(run, '.xrow.c11 .xbtn')).toEqual(['Open Live deploy']));
		const key = draw(FleetAlerts, false, { alert: '9' });
		await settle(key, () => expect(texts(key, '.xrow.c11 .xbtn')).toEqual(['Open Connections']));
		click(key, el(key).querySelector('.xrow.c11 .xbtn'));
		expect(went()).toEqual([['/p', 'p1', 'settings'], { queryParams: { tab: 'connections' } }]);
		api.alerts.mockResolvedValue({ checkedAt: null, rules: [], firing: [], recent: [] } as never);
		const quiet = draw(FleetAlerts, false);
		await settle(quiet, () => expect(el(quiet).textContent).toContain('Nothing has fired in the last 7 days.'));
		expect(el(quiet).textContent).toContain('Nothing here.');
		api.alerts.mockRejectedValue(new Error('down'));
		envs = [];
		const down = draw(FleetAlerts, false);
		await settle(down, () => expect(el(down).textContent).toContain('The console API is not answering.'));
		expect(el(down).querySelector('.xh small')?.textContent).toBe('local');
	});

	it('on the phone: the filters, a card opens its page, Restart for a container, and back', async () => {
		const f = draw(FleetAlerts, true);
		await settle(f, () => expect(texts(f, '.xseg span')).toEqual(['Open 1', 'Seen', 'Closed']));
		// The open alert first; the console's news (P7) follows it.
		expect(texts(f, '.xcard .nm')[0]).toBe('Start-up disk 88% full');
		await settle(f, () => expect(el(f).querySelector('.xcard rc-alert-line rc-k-area')).not.toBeNull());
		click(f, [...el(f).querySelectorAll('.xseg span')][1]);
		expect(texts(f, '.xcard .nm')).toEqual(['api is exited', 'helper silent']);
		enter(f, [...el(f).querySelectorAll('.xseg span')][2]);
		expect(texts(f, '.xcard .nm')).toEqual(['errors']);
		click(f, el(f).querySelector('.xcard'));
		expect(went()?.[1]).toEqual({ queryParams: { alert: 4 }, queryParamsHandling: 'merge' });
		const p8 = draw(FleetAlerts, true, { alert: '2' });
		await settle(p8, () => expect(el(p8).querySelector('.xlt')?.textContent?.trim()).toBe('api is exited'));
		// P8's Restart names this device's own check: the PIN on a device without a passkey.
		expect(texts(p8, '.xpb .xbtn')).toEqual(['Snooze 1 h', 'Seen', '↻ Restart api · PIN']);
		click(p8, [...el(p8).querySelectorAll('.xpb .xbtn')][1]);
		expect(api.acknowledgeAlert).not.toHaveBeenCalled();
		click(p8, [...el(p8).querySelectorAll('.xpb .xbtn')][2]);
		expect(p8.debugElement.query(By.css('rc-fleet-restart'))).not.toBeNull();
		click(p8, el(p8).querySelector('rc-fleet-restart .btn'));
		enter(p8, [...el(p8).querySelectorAll('.xpb .xbtn')][2]);
		click(p8, el(p8).querySelector('.xback'));
		expect(went()?.[1]).toEqual({ queryParams: { alert: null }, queryParamsHandling: 'merge' });
		enter(p8, el(p8).querySelector('.xback'));
		const closed = draw(FleetAlerts, true, { alert: '4' });
		await settle(closed, () => expect(el(closed).querySelector('.xlt')?.textContent?.trim()).toBe('errors'));
		expect(el(closed).querySelectorAll('.xpb .xbtn').length).toBe(0);
		const disk = draw(FleetAlerts, true, { alert: '1' });
		await settle(disk, () => expect(texts(disk, '.xpb .xbtn')).toEqual(['Snooze 1 h', 'Acknowledge']));
		enter(disk, [...el(disk).querySelectorAll('.xpb .xbtn')][0]);
		enter(disk, [...el(disk).querySelectorAll('.xpb .xbtn')][1]);
		await settle(disk, () => expect(api.acknowledgeAlert).toHaveBeenCalled());
		const snoozed = draw(FleetAlerts, true, { alert: '3' });
		await settle(snoozed, () => expect(texts(snoozed, '.xpb .xbtn')[0]).toMatch(/^Snoozed until \d\d:\d\d$/));
		api.alerts.mockResolvedValue({ checkedAt: null, rules: [], firing: [], recent: [] } as never);
		const none = draw(FleetAlerts, true);
		await settle(none, () => expect(el(none).textContent).toContain('Nothing here.'));
	});

	it('draws each rule’s own figure', async () => {
		const line = (a: Alert) => {
			TestBed.resetTestingModule();
			TestBed.configureTestingModule({
				providers: [
					provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
					{ provide: ConsoleApi, useValue: api },
				],
			});
			const f = TestBed.createComponent(AlertLine);
			f.componentRef.setInput('alert', a);
			f.detectChanges();
			return f;
		};
		const disk = line(alert());
		await settle(disk, () => expect(el(disk).querySelector('rc-k-area')?.innerHTML).toContain('alert at 85%'));
		const errors = line(alert({ rule: 'errors-rising' }));
		await settle(errors, () => expect(api.requests).toHaveBeenCalled());
		const box = line(alert({ rule: 'container-down', subject: 'saha-textile-api' }));
		await settle(box, () =>
			expect(api.history).toHaveBeenCalledWith('container:saha-textile-api', ['mem'], expect.any(Number)),
		);
		// No limit for the container, no total for the disk: the line reads 0; no line reads nothing.
		api.history.mockResolvedValue([{ source: 'x', name: 'mem', points: [[now, 5]] }] as never);
		api.docker.mockResolvedValue({ stats: [] } as never);
		const empty = line(alert({ id: 7, rule: 'container-down', subject: 'saha-textile-gone' }));
		await settle(empty, () => expect(api.docker).toHaveBeenCalled());
		const noDisk = line(alert({ id: 8 }));
		await settle(noDisk, () => expect(el(noDisk).querySelector('rc-k-area')).not.toBeNull());
		api.history.mockResolvedValue([] as never);
		const nothing = line(alert({ id: 10, rule: 'container-down', subject: 'saha-textile-gone' }));
		const nothingDisk = line(alert({ id: 11 }));
		await settle(nothingDisk, () => expect(el(nothingDisk).querySelector('rc-k-area')).not.toBeNull());
		expect(el(nothing).querySelector('rc-k-area')).not.toBeNull();
		const none = line(alert({ rule: 'helper-down' }));
		expect(el(none).querySelector('rc-k-area')).toBeNull();
		// A server's alerts draw from its agent's history: the disk of its size, memory of its limit.
		const a = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
		a['agentHistory'] = vi.fn(async (_e: string, _s: string, _c: string | null, names: string[]) =>
			names.map((name, i) => ({ source: 'x', name, points: [[now, i ? 200 : 50]] })),
		);
		const serverDisk = line(alert({ id: 12, rule: 'server-disk', subject: 'staging/app-1' }));
		await settle(serverDisk, () =>
			expect(a['agentHistory']).toHaveBeenCalledWith(
				'staging',
				'app-1',
				null,
				['disk_used', 'disk_total'],
				expect.any(Number),
			),
		);
		const memory = line(alert({ id: 13, rule: 'container-memory', subject: 'staging/app-1/saha-textile-api-1' }));
		await settle(memory, () =>
			expect(a['agentHistory']).toHaveBeenCalledWith(
				'staging',
				'app-1',
				'saha-textile-api-1',
				['mem', 'mem_limit'],
				expect.any(Number),
			),
		);
		await settle(memory, () => expect(el(memory).querySelector('rc-k-area')?.innerHTML).toContain('alert at 90%'));
		// Memory with no limit read reads 0; no line at all reads nothing.
		a['agentHistory'] = vi.fn(async () => [{ source: 'x', name: 'mem', points: [[now, 5]] }]);
		const unlimited = line(
			alert({ id: 15, rule: 'container-restarting', subject: 'staging/app-1/saha-textile-api-1' }),
		);
		await settle(unlimited, () => expect(a['agentHistory']).toHaveBeenCalled());
		a['agentHistory'] = vi.fn(async () => []);
		const blank = line(alert({ id: 14, rule: 'container-unhealthy', subject: 'staging/app-1/saha-textile-api-1' }));
		await settle(blank, () => expect(a['agentHistory']).toHaveBeenCalled());
	});

	it('writes the container’s own life on its alert’s timeline, from this Mac or the server’s agent', async () => {
		const f = draw(FleetAlerts, false, { alert: '2' });
		await settle(f, () =>
			expect(texts(f, '.xev span:last-child')).toContain('container killed · out of memory · back in 3 s'),
		);
		expect(api.container).toHaveBeenCalledWith('saha-textile-api');
		const p8 = draw(FleetAlerts, true, { alert: '2' });
		await settle(p8, () => expect(texts(p8, '.xev span:last-child')).toContain('killed · back in 3 s'));
		api.alerts.mockResolvedValue({
			checkedAt: null,
			rules: [],
			firing: [
				alert({
					id: 30,
					rule: 'container-restarting',
					subject: 'staging/app-1/saha-textile-worker-1',
					firedAt: iso(300_000),
				}),
				alert({ id: 31, rule: 'container-unhealthy', subject: 'staging/app-2/saha-textile-api-1' }),
			],
			recent: [],
		} as never);
		(api as unknown as Record<string, unknown>)['agentHistory'] = vi.fn(async () => []);
		api.agents.mockResolvedValue({
			agents: [
				{
					server: 'app-1',
					frame: {
						containers: [
							{ name: 'saha-textile-worker-1', startedAt: iso(120_000), oomKilled: false, restarts: 3 },
						],
					},
				},
			],
			everyMs: 30_000,
		} as never);
		const server = draw(FleetAlerts, false, { alert: '30' }, {}, 'staging');
		await settle(server, () => expect(texts(server, '.xev span:last-child')).toContain('container started again'));
		expect(api.agents).toHaveBeenCalledWith('staging');
		// A server that sent no frame, or a container its frame does not list: nothing of its life.
		const none = draw(FleetAlerts, false, { alert: '31' }, {}, 'staging');
		await settle(none, () => expect(api.agents).toHaveBeenCalledTimes(2));
		expect(texts(none, '.xev span:last-child').join(' ')).not.toContain('started again');
		api.agents.mockResolvedValue({
			agents: [{ server: 'app-1', frame: { containers: [] } }],
			everyMs: 30_000,
		} as never);
		const gone = draw(FleetAlerts, false, { alert: '30' }, {}, 'staging');
		await settle(gone, () => expect(api.agents).toHaveBeenCalledTimes(3));
	});

	it('lists the console’s news on the phone’s Open tab (P7), opens one, and says DONE for a closed alert', async () => {
		const f = draw(FleetAlerts, true);
		await settle(f, () => expect(texts(f, '.xcard .nm')).toContain('Layouts weekly accepted-warnings list'));
		// Staging's news is not this environment's (Local): only news about no one environment joins it.
		expect(texts(f, '.xcard .nm')).not.toContain('Staging deploy finished');
		expect(texts(f, '.xcard .xpill').at(-1)).toBe('INFO');
		const at = new Date(now - 60_000).toTimeString().slice(0, 5);
		expect(texts(f, '.xcard .sub').at(-1)).toBe(`${at} · This week’s accepted warnings`);
		const news = [...el(f).querySelectorAll('.xcard')].at(-1);
		click(f, news);
		expect(navigate).toHaveBeenCalledWith('/p/p1/r/r1/layout');
		enter(f, news);
		click(f, [...el(f).querySelectorAll('.xseg span')][2]);
		expect(texts(f, '.xcard .xpill')).toEqual(['DONE']);
		const staging = draw(FleetAlerts, true, {}, {}, 'staging');
		await settle(staging, () => expect(texts(staging, '.xcard .nm')).toContain('Staging deploy finished'));
		// No alert and no news: it says so.
		api.alerts.mockResolvedValue({ checkedAt: null, rules: [], firing: [], recent: [] } as never);
		api.pushInbox.mockResolvedValue({ items: [] } as never);
		const quiet = draw(FleetAlerts, true);
		await settle(quiet, () => expect(el(quiet).textContent).toContain('Nothing here.'));
	});

	it('opens a server’s alert where it is, only on that server’s environment', async () => {
		api.alerts.mockResolvedValue({
			checkedAt: null,
			rules: [],
			firing: [
				alert({ id: 20, rule: 'container-memory', subject: 'staging/app-1/saha-textile-api-1' }),
				alert({ id: 21, rule: 'agent-silent', subject: 'staging/app-1' }),
			],
			recent: [],
		} as never);
		(api as unknown as Record<string, unknown>)['agentHistory'] = vi.fn(async () => []);
		const here = draw(FleetAlerts, false, { alert: '20' }, {}, 'staging');
		await settle(here, () => expect(texts(here, '.xrow.c11 .xbtn')).toEqual(['Open container']));
		click(here, el(here).querySelector('.xrow.c11 .xbtn'));
		expect(went()).toEqual([
			['/p', 'p1', 'r', 'r1', 'fleet'],
			{ queryParams: { server: 'app-1', container: 'saha-textile-api-1' } },
		]);
		const server = draw(FleetAlerts, false, { alert: '21' }, {}, 'staging');
		await settle(server, () => expect(texts(server, '.xrow.c11 .xbtn')).toEqual(['Open app-1']));
		click(server, el(server).querySelector('.xrow.c11 .xbtn'));
		expect(went()).toEqual([['/p', 'p1', 'r', 'r1', 'fleet'], { queryParams: { server: 'app-1' } }]);
		expect(el(server).querySelector('.xh small')?.textContent).toBe('staging');
		// A tapped push names no environment (review R3 #2): its alert opens whatever the switch says, and the switch
		// moves to the alert's own environment, once.
		const elsewhere = draw(FleetAlerts, false, { alert: '20' }, {}, 'local');
		await settle(elsewhere, () => expect(el(elsewhere).querySelector('.xh small')?.textContent).toBe('staging'));
		expect(el(elsewhere).querySelector('.xrow.c12 > .xp:last-child .xh')?.textContent).toContain('A-20');
		expect(el(elsewhere).querySelectorAll('.xrow.c12 .xcard').length).toBe(2);
		// The owner's own choice afterwards stands, though the alerts are read again.
		TestBed.inject(ConsoleState).setEnvironment('local');
		await TestBed.inject(QueryClient).invalidateQueries({ queryKey: ['local-alerts'] });
		await settle(elsewhere, () => expect(el(elsewhere).querySelector('.xh small')?.textContent).toBe('local'));
		expect(el(elsewhere).querySelector('.xrow.c12 > .xp:last-child .xh')?.textContent).toContain('A-20');
		// On the phone the tapped alert's page opens too.
		const p8 = draw(FleetAlerts, true, { alert: '21' }, {}, 'local');
		await settle(p8, () => expect(el(p8).querySelector('.xlt')?.textContent?.trim()).toBe(alert().title));
		expect(TestBed.inject(ConsoleState).environment()).toBe('staging');
		// Alerts about no server show under every environment; the console's own say so.
		api.alerts.mockResolvedValue({
			checkedAt: null,
			rules: [],
			firing: [
				alert({ id: 22 }),
				alert({ id: 24, rule: 'key-expiring', subject: 'GitHub key', title: 'GitHub key expires in 5 days' }),
			],
			recent: [alert({ id: 23, rule: 'agent-silent', subject: 'production/app-9' })],
		} as never);
		const other = draw(FleetAlerts, false, {}, {}, 'staging');
		await settle(other, () => expect(el(other).querySelectorAll('.xrow.c12 .xcard').length).toBe(2));
		expect(texts(other, '.xrow.c12 .xcard .sub')).toEqual([
			expect.stringContaining('start-up disk · this Mac'),
			expect.stringContaining('GitHub key · console-wide'),
		]);
		// An alert of an environment this repository does not have still opens, the switch left as it is.
		const foreign = draw(FleetAlerts, false, { alert: '23' }, {}, 'staging');
		await settle(foreign, () =>
			expect(el(foreign).querySelector('.xrow.c12 > .xp:last-child .xh')?.textContent).toContain('A-23'),
		);
		expect(TestBed.inject(ConsoleState).environment()).toBe('staging');
	});
});

describe('Told on an alert’s page (round-7 brief G-06, G-P2)', { timeout: 20_000 }, () => {
	afterEach(() => {
		api = makeApi();
		envs = [
			{ name: 'local', label: 'Local', cloudId: null },
			{ name: 'staging', label: 'Staging', cloudId: 'do-1' },
		];
	});
	const delivery = (device: string, sentAt: string | null, over: Record<string, unknown> = {}) => ({
		device,
		sentAt,
		clearedAt: null,
		acknowledgedAt: null,
		method: null,
		held: null,
		...over,
	});
	const told = alert({
		deliveries: [
			delivery('iPhone 16 Pro', iso(120_000), { acknowledgedAt: iso(60_000), method: 'Face ID' }),
			delivery('MacBook Pro', iso(120_000)),
			delivery('Windows PC', null, { held: 'critical-only' }),
			delivery('Ubuntu desktop', null, { held: 'quiet-hours' }),
		],
		acknowledgedAt: iso(60_000),
	} as Partial<Alert>);

	it('a chip a device under the timeline on the desktop, a row a device on the phone', async () => {
		api.alerts.mockResolvedValue({ checkedAt: null, rules: [], firing: [told], recent: [] } as never);
		const f = draw(FleetAlerts, false, { alert: '1' });
		await settle(f, () => expect(texts(f, '.xrow.c11 .xh')).toContain('Told'));
		expect(texts(f, '.xrow.c11 .xev span:last-child')).toContain(
			'pushed to iPhone 16 Pro, MacBook Pro · 2 devices told',
		);
		expect(texts(f, '.xrow.c11 .row .chipg')).toEqual([
			'iPhone 16 Pro · shown · acknowledged',
			'MacBook Pro · shown',
			// Acknowledged before those two were told (review R7 L3): they never will be.
			'Windows PC · not sent: critical only, acknowledged first',
			'Ubuntu desktop · not sent: quiet hours, acknowledged first',
		]);
		expect(
			[...el(f).querySelectorAll('.xrow.c11 .row .chipg')].map((c) =>
				['g', 'c', 'm'].find((t) => c.classList.contains(t)),
			),
		).toEqual(['g', 'c', 'm', 'm']);
		const p = draw(FleetAlerts, true, { alert: '1' });
		await settle(p, () => expect(texts(p, '.pgh')).toContain('Told'));
		expect(texts(p, '.plist .li small')).toEqual([
			`acknowledged ${new Date(iso(60_000)).toTimeString().slice(0, 5)} · Face ID`,
			`shown ${new Date(iso(120_000)).toTimeString().slice(0, 5)}`,
			'not sent: critical only, acknowledged first',
			'not sent: quiet hours, acknowledged first',
		]);
		expect(texts(p, '.plist .li .chipg')).toEqual(['acknowledged', 'shown', 'not sent', 'not sent']);
		// An alert no device was told about has no Told.
		api.alerts.mockResolvedValue({ checkedAt: null, rules: [], firing: [alert()], recent: [] } as never);
		const none = draw(FleetAlerts, false, { alert: '1' });
		await settle(none, () => expect(el(none).querySelector('.xrow.c11')).not.toBeNull());
		expect(texts(none, '.xrow.c11 .xh')).not.toContain('Told');
		const nonePhone = draw(FleetAlerts, true, { alert: '1' });
		await settle(nonePhone, () => expect(el(nonePhone).querySelector('.xlt')).not.toBeNull());
		expect(el(nonePhone).querySelector('.pgh')).toBeNull();
	});
});

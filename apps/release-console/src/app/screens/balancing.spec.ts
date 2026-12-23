import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BalancingScreen, onlyLeftWords, readingOf } from './balancing-screen';
import { CfRotationScreen } from './cf-rotation-screen';
import { LbCopies } from './lb-copies';
import { beatsOf, copiesFigures, overviewFigures, rotationFigures } from './lb-figures-of';
import { linkOf, mapSvg, rateOf, shortList } from './lb-map';
import {
	THIS_MAC,
	agoWords,
	balancingModel,
	behindRefusal,
	changeTime,
	copyOf,
	copiesWords,
	copyFigureWords,
	fmt,
	lastNamesOf,
	localModel,
	placementOf,
	putBackRefusal,
	serverRefusal,
	short,
	takeOutRefusal,
	matrixOf,
	watchOf,
	watchWords,
	watchersOf,
	heardWords,
} from './lb-model';
import { LbOverview } from './lb-overview';
import { LbRotation } from './lb-rotation';
import { AgentStream } from '../data/agent-stream';
import { ConsoleApi } from '../data/console-api';
import { ConsoleContext } from '../data/console-context';
import { ConsoleState } from '../data/console-state';
import { PageAction } from '../kit/page-action';

import type { AgentFrame, AgentSeen, BalancingView } from '@saha-textile/release-console-contracts';

/**
 * Run › Load balancing and Edge › Cloudflare › Server rotation (droplet brief Part 6 and 7): the model built from the
 * console API's reading and the agents' frames, the map, the figures, and the screens on a desktop and a phone.
 */
const NOW = Date.parse('2026-12-16T13:30:00.000Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const GB = 1024 ** 3;
const box = (name: string, service: string, health = 'healthy', state = 'running') => ({
	name: `saha-textile-${name}`,
	service,
	image: 'x',
	digest: 'sha256:ab',
	state,
	health,
	restarts: 0,
	startedAt: iso(3_600_000),
	oomKilled: false,
	cpu: 10,
	mem: 1,
	memLimit: 768 * 1024 ** 2,
	netRx: 1,
	netTx: 1,
	blkRead: 1,
	blkWrite: 1,
});
type Copy = NonNullable<NonNullable<AgentFrame['scaler']>['copies']>[number];
const copy = (
	name: string,
	part: 'shop' | 'api' | 'admin' | 'worker',
	share: number | null,
	over: Partial<Copy> = {},
): Copy => ({
	name: `saha-textile-${name}`,
	part,
	number: 1,
	traffic: 'in',
	check: { at: iso(2000), ok: true, ms: 3, detail: '200' },
	passes: 4,
	fails: 0,
	sharePct: share,
	...over,
});
function frame(
	server: string,
	names: [string, string, string?][],
	copies: Copy[] = [],
	extra: Partial<AgentFrame> = {},
): AgentFrame {
	return {
		v: 1,
		server,
		environment: 'production',
		at: iso(0),
		seq: 1,
		host: {
			cores: [10],
			cpu: 10,
			memTotal: 8 * GB,
			memUsed: 4 * GB,
			diskTotal: 1,
			diskUsed: 1,
			netRx: 1,
			netTx: 1,
			load1: 1,
			uptimeS: 1,
		},
		containers: names.map(([n, s, h]) => box(n, s, h)),
		links: [],
		requests: {
			seconds: 2,
			count: 200,
			e5: 1,
			e4: 0,
			p95: 690,
			errorShare: 0.005,
			buckets: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			services: [
				{
					service: 'storefront',
					count: 100,
					e5: 0,
					e4: 0,
					p95: 900,
					errorShare: 0,
					buckets: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
				},
				{
					service: 'api',
					count: 80,
					e5: 1,
					e4: 0,
					p95: 150,
					errorShare: 0,
					buckets: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
				},
			],
		},
		scaler: {
			at: iso(0),
			busy: false,
			parts: Object.fromEntries(
				['shop', 'api', 'admin', 'worker'].map((p) => [
					p,
					{ mode: 'on', running: 2, inTraffic: 2, lastDecision: null },
				]),
			) as never,
			out: [],
			alerts: [],
			copies,
			queueWaiting: 3,
		},
		...extra,
	} as AgentFrame;
}
const one = (): BalancingView => ({
	environment: 'production',
	source: 'default',
	servers: [
		{
			name: 'saha-textile-production',
			parts: ['shop', 'api', 'admin', 'mongo', 'redis', 'search', 'worker'],
			address: '203.0.113.11',
			neverLeads: false,
		},
	],
	copies: { shop: 2, api: 2, admin: 1, worker: 1 },
	names: [
		{ part: 'shop', host: 'sahatextile.com', addresses: ['203.0.113.11'] },
		{ part: 'api', host: 'api.sahatextile.com', addresses: ['203.0.113.11'] },
		{ part: 'admin', host: 'admin.sahatextile.com', addresses: ['203.0.113.11'] },
	],
	zone: 'sahatextile.com',
	dns: { state: 'ok', message: '' },
	failover: null,
	changes: [
		{
			at: iso(600_000),
			text: 'api-2 on saha-textile-production taken out of traffic by you · PIN',
			tone: 'a',
			kind: 'traffic',
		},
		{
			at: '2026-12-14T10:00:00.000Z',
			text: 'web-2 put back in Cloudflare’s rotation by you · PIN',
			tone: 'g',
			kind: 'rotation',
		},
	],
});
const oneFrame = () =>
	frame(
		'saha-textile-production',
		[
			['edge-1', 'edge', 'none'],
			['storefront-1', 'storefront'],
			['storefront-2', 'storefront'],
			['api-1', 'api'],
			['api-2', 'api'],
			['admin-1', 'admin', 'none'],
			['mongo-1', 'mongo'],
			['redis-1', 'redis'],
			['meilisearch-1', 'meilisearch', 'unhealthy'],
			['worker-1', 'worker', 'none'],
		],
		[
			copy('storefront-1', 'shop', 52),
			copy('storefront-2', 'shop', 48, { number: 2, check: { at: iso(3000), ok: true, ms: null } }),
			copy('api-1', 'api', 100),
			copy('api-2', 'api', 0, {
				number: 2,
				traffic: 'out',
				out: { kind: 'held', by: 'owner', since: iso(600_000), reason: 'by hand' },
			}),
			copy('admin-1', 'admin', 100),
			copy('worker-1', 'worker', null),
		],
	);
/** Layout (c): three servers each running the shop and the API, the third out; (d): parts split, a data server. */
const three = (): BalancingView => ({
	...one(),
	source: 'file',
	servers: [
		{
			name: 'saha-textile-production',
			parts: ['shop', 'api', 'admin', 'mongo'],
			address: '203.0.113.11',
			neverLeads: false,
		},
		{
			name: 'saha-textile-production-2',
			parts: ['shop', 'api', 'mongo'],
			address: '203.0.113.12',
			neverLeads: false,
		},
		{
			name: 'saha-textile-production-3',
			parts: ['shop', 'api', 'mongo'],
			address: '203.0.113.13',
			neverLeads: true,
		},
	],
	names: [
		{ part: 'shop', host: 'sahatextile.com', addresses: ['203.0.113.11', '203.0.113.12'] },
		{ part: 'api', host: 'api.sahatextile.com', addresses: ['203.0.113.11', '203.0.113.12'] },
		{ part: 'admin', host: 'admin.sahatextile.com', addresses: ['203.0.113.11'] },
	],
});
const split = (): BalancingView => ({
	...one(),
	servers: [
		{ name: 'web-1', parts: ['shop'], address: '203.0.113.21', neverLeads: false },
		{ name: 'app-1', parts: ['api', 'redis', 'redis'], address: '203.0.113.23', neverLeads: false },
		{ name: 'data-1', parts: ['mongo', 'search', 'worker', 'portal'], address: null, neverLeads: false },
	],
	names: [
		{ part: 'shop', host: 'sahatextile.com', addresses: [] },
		{ part: 'api', host: 'api.sahatextile.com', addresses: ['203.0.113.23'] },
		{ part: 'admin', host: null, addresses: [] },
	],
	changes: [
		{ at: iso(60_000), text: 'web-1 taken out of Cloudflare’s rotation by you · PIN', tone: 'a', kind: 'rotation' },
	],
});
const seen = (f: AgentFrame | null, server: string, silent = false): AgentSeen => ({
	environment: 'production',
	server,
	enrolledAt: iso(1),
	lastAt: f ? iso(0) : null,
	silent,
	frame: f,
});

type Matrix = NonNullable<NonNullable<AgentFrame['scaler']>['watchers']>;
const view = (ok: boolean, fresh = true) => ({
	ok,
	since: iso(60_000),
	detail: ok ? '4 ms' : 'no answer in 3 s',
	fresh,
});
/** The servers' health watchers' matrix as every server's scaler sends it (R3-E d). */
const matrix = (msAgo = 0): Matrix => ({
	at: iso(msAgo),
	self: 'saha-textile-production',
	servers: [
		{
			server: 'saha-textile-production',
			parts: ['shop', 'api', 'admin'],
			rotation: 'in',
			verdict: 'well',
			note: '',
			views: { 'saha-textile-production': view(true), 'saha-textile-production-2': view(true) },
		},
		{
			server: 'saha-textile-production-2',
			parts: ['shop', 'api'],
			rotation: 'in',
			verdict: 'kept',
			note: '',
			views: { 'saha-textile-production': view(true), 'saha-textile-production-2': view(false, false) },
		},
		{
			server: 'saha-textile-production-3',
			parts: ['shop', 'api'],
			rotation: 'out',
			verdict: 'unwell',
			note: 'no answer in 3 s',
			views: {
				'saha-textile-production': view(false),
				'saha-textile-production-2': view(false),
				'saha-textile-production-3': view(true, false),
			},
		},
	],
});
const watching = (m: Matrix | null) =>
	frame('saha-textile-production', [['storefront-1', 'storefront']], [], {
		scaler: { ...(frame('x', []).scaler as NonNullable<AgentFrame['scaler']>), watchers: m },
	});

describe('the servers’ health watchers (R3-E d)', () => {
	it('reads the freshest matrix, each server’s verdict and the fresh views that agree, in the pictures’ words', () => {
		const older = watching(matrix(60_000));
		const newer = watching(matrix(0));
		expect(matrixOf([null, older, newer, watching(null)])?.at).toBe(iso(0));
		expect(matrixOf([newer, older])?.at).toBe(iso(0));
		expect(matrixOf([oneFrame(), null])).toBeNull();
		const m = matrix();
		expect(watchOf(m, 'saha-textile-production')).toEqual({ verdict: 'well', agree: 2 });
		expect(watchOf(m, 'saha-textile-production-2')).toEqual({ verdict: 'kept', agree: 1 });
		expect(watchOf(m, 'saha-textile-production-3')).toEqual({ verdict: 'unwell', agree: 2 });
		expect(watchOf(m, 'web-1')).toBeNull();
		expect(watchOf(null, 'saha-textile-production')).toBeNull();
		expect(
			watchOf(
				{ ...m, servers: [{ ...m.servers[0], verdict: 'unknown' } as Matrix['servers'][number]] },
				'saha-textile-production',
			),
		).toEqual({
			verdict: 'unknown',
			agree: 0,
		});
		expect(watchWords({ verdict: 'well', agree: 2 })).toEqual({ ticks: '✓ ✓', tone: 'tg', words: 'healthy' });
		expect(watchWords({ verdict: 'unwell', agree: 2 })).toEqual({ ticks: '✗ ✗', tone: 'tr', words: 'unwell' });
		expect(watchWords({ verdict: 'kept', agree: 1 })).toEqual({ ticks: '✓', tone: 'tg', words: 'kept in' });
		expect(watchWords({ verdict: 'unknown', agree: 0 })).toEqual({
			ticks: '',
			tone: 'tm',
			words: 'not agreed yet',
		});
	});

	it('reads each watcher’s fresh views and when it was last heard, and the Watchers heard figure', () => {
		const second = frame('saha-textile-production-2', [['storefront-1', 'storefront']], [], {
			scaler: {
				...(frame('x', []).scaler as NonNullable<AgentFrame['scaler']>),
				at: iso(3000),
				watchers: matrix(),
			},
		});
		const m = balancingModel(three(), [
			{ name: 'saha-textile-production', frame: watching(matrix()), silent: false },
			{ name: 'saha-textile-production-2', frame: second, silent: false },
			{ name: 'saha-textile-production-3', frame: null, silent: true },
		]);
		expect(m.watchers).toEqual([
			{
				name: 'saha-textile-production',
				views: {
					'saha-textile-production': { ok: true, detail: '4 ms' },
					'saha-textile-production-2': { ok: true, detail: '4 ms' },
					'saha-textile-production-3': { ok: false, detail: 'no answer in 3 s' },
				},
				heardAt: iso(0),
				silent: false,
			},
			{
				name: 'saha-textile-production-2',
				views: {
					'saha-textile-production': { ok: true, detail: '4 ms' },
					'saha-textile-production-2': null,
					'saha-textile-production-3': { ok: false, detail: 'no answer in 3 s' },
				},
				heardAt: iso(3000),
				silent: false,
			},
			{
				name: 'saha-textile-production-3',
				views: {
					'saha-textile-production': null,
					'saha-textile-production-2': null,
					'saha-textile-production-3': null,
				},
				heardAt: null,
				silent: true,
			},
		]);
		expect(watchersOf(null, m.servers)).toBeNull();
		const [one, two, three3] = m.watchers as NonNullable<typeof m.watchers>;
		expect(heardWords(two as NonNullable<typeof two>, NOW)).toBe('3 s ago');
		expect(heardWords(three3 as NonNullable<typeof three3>, NOW)).toBe('silent');
		expect(heardWords({ ...(one as NonNullable<typeof one>), silent: true, heardAt: iso(40_000) }, NOW)).toBe(
			'silent 40 s',
		);
		expect(heardWords({ ...(one as NonNullable<typeof one>), heardAt: null }, NOW)).toBe('—');
		const fig = rotationFigures(m, { requests: [], p95: [], errors: [] }, { rotation: [] }, NOW).find(
			(x) => x.label === 'Watchers heard',
		);
		expect(fig).toMatchObject({ value: '2', unit: '/ 3', sub: 'production-3 silent', tone: 'a', subTone: 'a' });
		expect(fig?.phone).toEqual({ label: 'watchers', value: '2/3' });
		const calm = { ...m, watchers: m.watchers?.slice(0, 2) ?? null };
		expect(rotationFigures(calm, { requests: [], p95: [], errors: [] }, { rotation: [] }).at(-1)).toMatchObject({
			value: '2',
			sub: 'one on every server',
			tone: 'c',
		});
		expect(
			rotationFigures({ ...m, watchers: null }, { requests: [], p95: [], errors: [] }, { rotation: [] }).at(-1)
				?.value,
		).toBe('—');
	});

	it(
		'fills the watchers grid on a desktop and a phone: each view, when each was last heard, a silent one in amber',
		{ timeout: 20_000 },
		async () => {
			const second = frame('saha-textile-production-2', [['storefront-1', 'storefront']], [], {
				scaler: {
					...(frame('x', []).scaler as NonNullable<AgentFrame['scaler']>),
					at: iso(3000),
					watchers: matrix(),
				},
			});
			api = makeApi(three(), [
				seen(watching(matrix()), 'saha-textile-production'),
				seen(second, 'saha-textile-production-2'),
				seen(null, 'saha-textile-production-3', true),
			]);
			const f = draw(BalancingScreen, false, { tab: 'servers' });
			await settle(f, () => expect(said(f)).toContain('✓ 4 ms'));
			const grid = [...el(f).querySelectorAll('table')].find((t) => t.textContent?.includes('Watcher on'));
			const rows = [...(grid?.querySelectorAll('tbody tr') ?? [])].map((r) =>
				[...r.children].map((c) => c.textContent?.replace(/\s+/g, ' ').trim()),
			);
			expect(rows[0]).toEqual([
				'saha-textile-production',
				'✓ 4 ms',
				'✓ 4 ms',
				'✗ no answer in 3 s',
				expect.stringMatching(/ ago$/),
			]);
			expect(rows[1]?.[2]).toBe('—');
			expect(rows[2]).toEqual(['saha-textile-production-3', '—', '—', '—', 'silent']);
			expect(grid?.querySelectorAll('tbody tr')[2]?.classList.contains('hot')).toBe(true);
			expect(said(f)).toContain('production-3 silent');
			const p = draw(BalancingScreen, true, { tab: 'servers' });
			await settle(p, () => expect(said(p)).toMatch(/on production\s*✓ ✓ ✗ · \d+ (s|min|h) ago/));
			expect(said(p)).toMatch(/on production-2\s*✓ — ✗ · \d+ (s|min|h) ago/);
			expect(said(p)).toMatch(/on production-3\s*silent/);
		},
	);

	it('fills the Servers tab’s watchers cell on a desktop and a phone, and keeps — without the matrix', async () => {
		api = makeApi(three(), [seen(watching(matrix()), 'saha-textile-production')]);
		const f = draw(BalancingScreen, false, { tab: 'servers' });
		await settle(f, () => expect(said(f)).toContain('✓ ✓ healthy'));
		expect(said(f)).toContain('✓ kept in');
		expect(said(f)).toContain('✗ ✗ unwell');
		const p = draw(BalancingScreen, true, { tab: 'servers' });
		await settle(p, () => expect(said(p)).toContain('✗ ✗ unwell'));
		api = makeApi(three(), [seen(watching(null), 'saha-textile-production')]);
		const none = draw(BalancingScreen, false, { tab: 'servers' });
		await settle(none, () => expect(said(none)).toContain('Watchers say'));
		const table = [...el(none).querySelectorAll('table')].find((t) => t.textContent?.includes('Watchers say'));
		const col = [...(table?.querySelectorAll('th') ?? [])].findIndex(
			(th) => th.textContent?.trim() === 'Watchers say',
		);
		const cells = [...(table?.querySelectorAll('tbody tr') ?? [])].map((r) => r.children[col]?.textContent?.trim());
		expect(cells).toEqual(['—', '—', '—']);
	});
});

describe('a copy’s own figures (R2-B)', () => {
	const figures = { p95Ms: 1230, errorsPct: 0.4, open: 0.4, openPeak: 14 };

	it('writes open and most open, p95 and errors, and — only without requests in the last 5 minutes', () => {
		const of = (over: Partial<Parameters<typeof copyFigureWords>[0]>) =>
			copyFigureWords({ state: 'in', p95: 1230, errPct: 0.4, open: 0.4, openPeak: 14, ...over });
		expect(of({})).toEqual({ open: '0.4 · 14', p95: '1,230 ms', errors: '0.4%' });
		expect(of({ open: 12.4, errPct: 0 })).toMatchObject({ open: '12 · 14', errors: '0' });
		const none = { p95: null, errPct: null, open: null, openPeak: null };
		expect(of(none)).toEqual({ open: '—', p95: '—', errors: '—' });
		expect(of({ ...none, state: 'out-you' }).open).toBe('0 · 0');
		expect(of({ openPeak: null }).open).toBe('—');
	});

	it('fills a copy’s row on the Copies tab from its server’s frame', async () => {
		const f = frame(
			'saha-textile-production',
			[['storefront-1', 'storefront']],
			[copy('storefront-1', 'shop', 100, figures)],
		);
		api = makeApi(one(), [seen(f, 'saha-textile-production')]);
		const screen = draw(BalancingScreen, false, { tab: 'copies' });
		await settle(screen, () => expect(said(screen)).toContain('0.4 · 14'));
		const table = [...el(screen).querySelectorAll('table')].find((t) => t.textContent?.includes('Open · peak'));
		const cells = [...(table?.querySelector('tbody tr')?.children ?? [])].map((c) => c.textContent?.trim());
		expect([cells[4], cells[6], cells[7]]).toEqual(['0.4 · 14', '1,230 ms', '0.4%']);
	});
});

describe('the load balancing model', () => {
	it('joins one server’s layout, records and frame: copies, their state, share, check and rate', () => {
		const m = balancingModel(one(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		expect(m.placement).toBe('one server, several copies');
		expect(m.servers[0]).toMatchObject({
			rotation: 'in',
			names: ['shop', 'api', 'admin'],
			address: '203.0.113.11',
		});
		expect(m.copies.map((c) => [c.name, c.state, c.share])).toEqual([
			['storefront-1', 'in', 52],
			['storefront-2', 'in', 48],
			['api-1', 'in', 100],
			['api-2', 'out-you', 0],
			['admin-1', 'in', 100],
		]);
		expect(m.copies[0]).toMatchObject({ reqPerS: 26, check: { detail: '200', ms: 3 } });
		expect(m.copies[1]?.check?.ms).toBeNull();
		expect(m.copies[3]).toMatchObject({ by: 'owner', since: iso(600_000) });
		expect(m.copies[4]?.reqPerS).toBeNull();
		expect(m.behind.map((b) => [b.name, b.role, b.healthy, b.waiting, b.state])).toEqual([
			['mongo', 'leader', true, null, 'in'],
			['redis', 'main', true, 3, 'in'],
			['meilisearch-1', null, false, null, 'in'],
			['worker-1', null, null, null, 'in'],
		]);
		expect(m.requests).toEqual({ perS: 100, p95: 690, errPct: 0.5 });
		expect(m.holders).toEqual({
			shop: ['saha-textile-production'],
			api: ['saha-textile-production'],
			admin: ['saha-textile-production'],
		});
		expect(m.zone).toBe('sahatextile.com');
	});

	it('reads a copy the scaler holds failing, one listed out without its detail, and one with no scaler at all', () => {
		const f = frame(
			'p',
			[
				['storefront-1', 'storefront'],
				['storefront-2', 'storefront'],
				['api-1', 'api'],
			],
			[
				copy('storefront-1', 'shop', 100, { check: { at: iso(1), ok: false, ms: 9 } }),
				copy('storefront-2', 'shop', null, { number: 2, traffic: 'out' }),
			],
		);
		(f.scaler as NonNullable<AgentFrame['scaler']>).out = [
			{ name: 'saha-textile-storefront-1', kind: 'failing', by: 'scaler' },
		];
		const v = {
			...one(),
			servers: [{ name: 'p', parts: ['shop', 'api'] as never, address: null, neverLeads: false }],
		};
		const m = balancingModel(v, [{ name: 'p', frame: f, silent: false }]);
		expect(m.copies.map((c) => [c.name, c.state, c.by, c.check?.detail ?? null])).toEqual([
			['storefront-1', 'out-failing', 'scaler', 'failed'],
			['storefront-2', 'out-you', null, '200'],
			['api-1', 'in', null, null],
		]);
		const bare = balancingModel(v, [
			{ name: 'p', frame: { ...f, scaler: null, requests: undefined } as AgentFrame, silent: false },
		]);
		expect(bare.copies.every((c) => c.state === 'in' && c.share === null && c.reqPerS === null)).toBe(true);
		expect(bare.requests).toEqual({ perS: null, p95: null, errPct: null });
		const quiet = balancingModel(v, [
			{
				name: 'p',
				frame: { ...f, requests: { ...f.requests, seconds: 0, count: 0, e5: 0, p95: null } } as AgentFrame,
				silent: false,
			},
		]);
		expect(quiet.requests).toEqual({ perS: 0, p95: null, errPct: 0 });
	});

	it('several servers: the one out of the rotation, its copies, the roles it knows, and never-leads', () => {
		const m = balancingModel(three(), [
			{
				name: 'saha-textile-production',
				frame: frame('a', [
					['storefront-1', 'storefront'],
					['mongo-1', 'mongo'],
				]),
				silent: false,
			},
			{
				name: 'saha-textile-production-3',
				frame: frame('c', [
					['api-1', 'api'],
					['mongo-1', 'mongo'],
					['redis-1', 'redis'],
				]),
				silent: true,
			},
		]);
		expect(m.placement).toBe('several servers, each the full set');
		expect(m.servers.map((s) => s.rotation)).toEqual(['in', 'in', 'out-auto']);
		expect(m.copies.filter((c) => c.server === 'saha-textile-production-3').map((c) => c.state)).toEqual([
			'server-out',
		]);
		// No frame from production-2: the layout's counts, not read.
		expect(m.copies.filter((c) => c.server === 'saha-textile-production-2').map((c) => [c.name, c.state])).toEqual([
			['storefront-1', 'unknown'],
			['storefront-2', 'unknown'],
			['api-1', 'unknown'],
			['api-2', 'unknown'],
		]);
		expect(m.behind.map((b) => [short(b.server), b.name, b.role, b.state])).toEqual([
			['production', 'mongo', null, 'in'],
			['production-2', 'mongo', null, 'unknown'],
			['production-3', 'mongo', 'never-leads', 'in'],
			['production-3', 'redis', 'main', 'in'],
		]);
		// A person's last rotation change for a server that is out: by you; Cloudflare unread: not known.
		const mine = balancingModel(
			{
				...three(),
				changes: [
					{
						at: iso(1),
						text: 'saha-textile-production-3 taken out of Cloudflare’s rotation by you · PIN',
						tone: 'a',
						kind: 'rotation',
					},
				],
			},
			[],
		);
		expect(mine.servers[2]?.rotation).toBe('out-you');
		const rejected = balancingModel(
			{
				...three(),
				changes: [
					{
						at: iso(1),
						text: 'saha-textile-production-3 taken out by you · rejected',
						tone: 'm',
						kind: 'rotation',
					},
				],
			},
			[],
		);
		expect(rejected.servers[2]?.rotation).toBe('out-auto');
		const unread = balancingModel({ ...three(), names: three().names.map((n) => ({ ...n, addresses: null })) }, []);
		expect(unread.servers.map((s) => s.rotation)).toEqual(['unknown', 'unknown', 'unknown']);
		expect(serverRefusal(unread, unread.servers[0] as never)).toBe('Cloudflare’s records could not be read');
	});

	it('names the placement in plain words, and parts split across servers', () => {
		const m = balancingModel(split(), []);
		expect(m.placement).toBe('parts split across servers');
		expect(m.servers.map((s) => s.rotation)).toEqual(['out-you', 'in', null]);
		expect(m.behind.map((b) => b.name)).toEqual(
			['redis-1', 'redis-1', 'mongo-1', 'meilisearch-1', 'worker-1'].map((n) =>
				n.replace(/-1$/, (x) => (n.startsWith('redis') || n.startsWith('mongo') ? '' : x)),
			),
		);
		expect(placementOf([{ names: ['shop', 'admin'] }, { names: ['api'] }], [])).toBe('mixed groupings');
		expect(placementOf([{ names: ['shop'] }], [{ part: 'shop' }])).toBe('one server');
		expect(placementOf([], [])).toBe('one server');
	});

	it('draws this Mac on Local: one server, no Cloudflare, every copy taking traffic', () => {
		const m = localModel({
			at: iso(0),
			reachable: true,
			version: null,
			cpus: null,
			memoryTotal: null,
			containers: [
				{
					name: 'saha-textile-storefront',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'healthy',
					oomKilled: false,
				},
				{
					name: 'saha-textile-api-1',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'none',
					oomKilled: false,
				},
				{
					name: 'saha-textile-mongo',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'healthy',
					oomKilled: false,
				},
				{
					name: 'saha-textile-meilisearch',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'none',
					oomKilled: false,
				},
				{
					name: 'saha-textile-worker',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'none',
					oomKilled: false,
				},
				{
					name: 'saha-textile-admin',
					image: '',
					state: 'exited',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'none',
					oomKilled: false,
				},
			],
			stats: [],
		});
		expect(m.local).toBe(true);
		expect(m.servers).toEqual([
			expect.objectContaining({ name: THIS_MAC, names: ['shop', 'api'], rotation: null }),
		]);
		expect(m.copies.map((c) => c.name)).toEqual(['storefront-1', 'api-1']);
		expect(m.behind.map((b) => [b.name, b.role, b.healthy])).toEqual([
			['mongo', 'leader', true],
			['meilisearch-1', null, null],
			['worker-1', null, null],
		]);
		expect(takeOutRefusal(m, m.copies[0] as never)).toBe('Only on an environment that runs on a server');
		expect(behindRefusal(m, m.behind[2] as never)).toBe('Only on an environment that runs on a server');
		expect(localModel(null).copies).toEqual([]);
	});

	it('says why a button is dimmed: the last copy, the scaler’s hold, the only search copy or worker, the last address', () => {
		const m = balancingModel(one(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		const [s1, , a1, a2] = m.copies;
		expect(takeOutRefusal(m, s1 as never)).toBeNull();
		expect(takeOutRefusal(m, a1 as never)).toBe('api-1 is the last API copy taking traffic');
		expect(takeOutRefusal(m, a2 as never)).toBeNull();
		expect(takeOutRefusal(m, { part: 'shop', state: 'unknown', full: 'x' })).toBe(
			'Its server’s agent has not sent yet',
		);
		expect(putBackRefusal({ state: 'out-failing' })).toBe('Still failing its check; it comes back by itself');
		expect(putBackRefusal({ state: 'out-you' })).toBeNull();
		expect(behindRefusal(m, { part: 'meili', state: 'in' })).toBe(
			'The only search copy (listings fall back to MongoDB)',
		);
		expect(behindRefusal(m, { part: 'worker', state: 'in' })).toBe('The only worker: jobs would wait');
		expect(behindRefusal(m, { part: 'worker', state: 'unknown' })).toBe('Its server’s agent has not sent yet');
		const two = {
			...m,
			behind: [
				...m.behind,
				{ ...(m.behind[2] as never), server: 'b' },
				{ ...(m.behind[3] as never), server: 'b' },
			],
		};
		expect(behindRefusal(two, { part: 'meili', state: 'in' })).toBe('Search copies have no traffic switch yet');
		expect(behindRefusal(two, { part: 'worker', state: 'in' })).toBeNull();
		expect(lastNamesOf(m, 'saha-textile-production')).toEqual(['shop', 'api', 'admin']);
		expect(serverRefusal(m, m.servers[0] as never)).toBe(
			'The last address of sahatextile.com, api.sahatextile.com, admin.sahatextile.com',
		);
		const t = balancingModel(three(), []);
		expect(serverRefusal(t, t.servers[1] as never)).toBeNull();
		const noHost = { ...t, hosts: { shop: null, api: null, admin: null } };
		expect(serverRefusal(noHost, t.servers[0] as never)).toBe('The last address of admin');
	});

	it('writes times, counts and figures as the screens do', () => {
		expect(copyOf('saha-textile-api-12')).toEqual({ service: 'api', n: 12 });
		expect(copyOf('other')).toEqual({ service: 'other', n: 1 });
		expect(short('web-1')).toBe('web-1');
		expect(copiesWords(1)).toBe('1 copy');
		expect(copiesWords(2, 'member', 'members')).toBe('2 members');
		expect(agoWords(null, NOW)).toBe('—');
		expect(agoWords(iso(2000), NOW)).toBe('2 s ago');
		expect(agoWords(iso(180_000), NOW)).toBe('3 min ago');
		expect(agoWords(iso(7_200_000), NOW)).toBe('2 h ago');
		expect(agoWords(new Date(NOW + 5000).toISOString(), NOW)).toBe('0 s ago');
		expect(changeTime(iso(0), NOW)).toMatch(/^\d\d:\d\d$/);
		expect(changeTime('2026-12-07T10:00:00.000Z', NOW)).toBe('7 Dec');
		expect(fmt(null)).toBe('—');
		expect(fmt(2600)).toBe('2,600');
		expect(fmt(0.123, 2)).toBe('0.12');
	});
});

describe('the map and the figures', () => {
	it('draws each server’s box, its copies, what sits behind Nginx and the line between servers', () => {
		const c = balancingModel(three(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		const svg = mapSvg(c, 'saha-textile-production');
		expect(svg).toContain('1 · CLOUDFLARE PICKS A SERVER');
		expect(svg).toContain('SAHA-TEXTILE-PRODUCTION-3 · OUT · AUTOMATIC');
		expect(svg).toContain('data-server="saha-textile-production"');
		expect(svg).toContain('over the private network, only when no copy on its own server can answer');
		expect(svg).toContain('storefront-1');
		expect(svg).toContain('52%');
		expect(svg).toContain('100/s');
		expect(linkOf(c)?.from).toEqual([0]);
		const d = balancingModel(split(), []);
		const dsvg = mapSvg(d, null);
		expect(dsvg).toContain('the shop’s own API calls, over the private network');
		expect(dsvg).toContain('NOT IN CLOUDFLARE');
		expect(dsvg).toContain('OUT · BY YOU');
		expect(dsvg).toContain('no public address');
		const unread = balancingModel({ ...three(), names: three().names.map((n) => ({ ...n, addresses: null })) }, []);
		expect(mapSvg(unread, null)).toContain('ROTATION NOT READ');
		const o = balancingModel(one(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		expect(linkOf(o)).toBeNull();
		expect(mapSvg(o, null)).not.toContain('private network');
		expect(rateOf(o, 'saha-textile-production')).toBe(100);
		expect(rateOf(o, 'nope')).toBeNull();
		expect(shortList(['saha-textile-app-1', 'web-2'])).toBe('app-1, web-2');
		const mac = localModel(null);
		const msvg = mapSvg(mac, null);
		expect(msvg).toContain('NGINX PICKS THE LEAST BUSY COPY');
		expect(msvg).not.toContain('CLOUDFLARE');
		const lonely = { ...mac, servers: [] };
		expect(mapSvg(lonely, null)).toContain('cy="120"');
	});

	it('counts the figures of each tab, amber where something is out', () => {
		const lines = { requests: [1, 2], p95: [3], errors: [0] };
		const m = balancingModel(three(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		const ov = overviewFigures(m, lines, { rotation: [true, false], copies: [] });
		expect(ov.map((f) => [f.label, f.value, f.unit ?? ''])).toEqual([
			['Visitors / s', '100', ''],
			['P95 response', '690', 'ms'],
			['Errors (5xx)', '0.50', '%'],
			['Servers in rotation', '2', '/ 3'],
			['Copies taking traffic', '4', '/ 13'],
		]);
		expect(ov[3]?.hot).toBe(true);
		expect(ov[2]?.tone).toBe('g');
		const rot = rotationFigures(m, lines, { rotation: [] });
		expect(rot.map((f) => f.value)).toEqual(['100', '—', '3', '2', '—']);
		expect(rot[3]?.sub).toBe('production-3 out');
		const cp = copiesFigures(m, lines, { copies: [], behind: [] });
		expect(cp[3]?.sub).toBe('9 not taking traffic');
		expect(cp[0]?.sub).toBe('through every server’s Nginx · last 5 min');
		const o = balancingModel(one(), [
			{
				name: 'saha-textile-production',
				frame: { ...oneFrame(), requests: { ...oneFrame().requests, e5: 3, count: 200 } } as AgentFrame,
				silent: false,
			},
		]);
		expect(overviewFigures(o, lines, { rotation: [], copies: [] })[2]?.tone).toBe('r');
		const amber = balancingModel(one(), [
			{
				name: 'saha-textile-production',
				frame: { ...oneFrame(), requests: { ...oneFrame().requests, e5: 1.6 } } as AgentFrame,
				silent: false,
			},
		]);
		expect(overviewFigures(amber, lines, { rotation: [], copies: [] })[2]?.tone).toBe('a');
		const oc = copiesFigures(o, lines, { copies: [], behind: [] });
		expect(oc[0]?.sub).toBe('through edge-1 · last 5 min');
		const or = rotationFigures(o, lines, { rotation: [] });
		expect(or[4]?.sub).toBe('one server: nothing is ever removed');
		expect(or[3]?.sub).toBe('every server');
		const d = balancingModel(split(), []);
		expect(rotationFigures(d, lines, { rotation: [] })[2]?.tone).toBe('a');
		expect(overviewFigures(d, lines, { rotation: [], copies: [] })[3]?.sub).toBe(
			'1 more behind, not in Cloudflare',
		);
		const mac = localModel(null);
		const lf = overviewFigures(mac, lines, { rotation: [], copies: [] });
		expect(lf.map((f) => f.value)).toEqual(['—', '—', '—', '—', '0']);
		expect(lf[3]?.sub).toBe('this Mac isn’t behind Cloudflare');
		expect(copiesFigures(mac, lines, { copies: [], behind: [] })[3]?.sub).toBe('all of them');
		const back = { ...d, servers: [...d.servers, { ...(d.servers[2] as never), name: 'data-2' }] };
		expect(
			rotationFigures(
				{
					...back,
					servers: back.servers.map((s) => ({
						...s,
						rotation: s.rotation === 'out-you' ? 'in' : s.rotation,
					})),
				} as never,
				lines,
				{ rotation: [] },
			)[3]?.sub,
		).toBe('2 more not in Cloudflare');
		expect(beatsOf([true, false], 4)).toEqual(['none', 'none', 'ok', 'slow']);
		expect(beatsOf(Array(50).fill(true), 40)).toHaveLength(40);
	});

	it('reads the heartbeat readings and the one-server-left words of dialog 2', () => {
		const m = balancingModel(three(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		expect(readingOf(m)).toEqual({ rotation: false, copies: false, behind: false });
		expect(onlyLeftWords(m, 'saha-textile-production-2')).toBe(
			'Afterwards only saha-textile-production takes visitors: saha-textile-production-3 is out too.',
		);
		expect(onlyLeftWords(m, 'nope')).toBeNull();
		const t = balancingModel(
			{
				...three(),
				names: three().names.map((n) => ({
					...n,
					addresses: ['203.0.113.11', '203.0.113.12', '203.0.113.13'],
				})),
			},
			[],
		);
		expect(onlyLeftWords(t, 'saha-textile-production-3')).toBeNull();
		const two = balancingModel({ ...three(), servers: three().servers.slice(0, 2) }, []);
		expect(onlyLeftWords(two, 'saha-textile-production-2')).toBe(
			'Afterwards only saha-textile-production takes visitors.',
		);
		const both = { ...m, servers: [...m.servers, { ...(m.servers[2] as never), name: 'p4' }] };
		expect(onlyLeftWords(both, 'saha-textile-production-2')).toContain('are out too');
	});
});

/* ----------------------------------------------------------------------------------------------- the screens -- */

function makeApi(
	view: BalancingView | { state: string; message: string } | null = one(),
	agents: AgentSeen[] = [seen(oneFrame(), 'saha-textile-production')],
) {
	return {
		balancing: vi.fn(async () => (view && 'state' in view ? view : { state: 'ok', readAt: iso(0), data: view })),
		agents: vi.fn(async () => ({ agents, everyMs: 2000 })),
		agentRequests: vi.fn(async () => ({ series: [[NOW, 690, 0.001, 6000]] })),
		requests: vi.fn(async () => ({ series: [] })),
		docker: vi.fn(async () => ({
			at: iso(0),
			reachable: true,
			version: null,
			cpus: null,
			memoryTotal: null,
			containers: [
				{
					name: 'saha-textile-api-1',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'healthy',
					oomKilled: false,
				},
			],
			stats: [],
		})),
		serverState: vi.fn(async () => ({
			environment: 'production',
			machine: { state: 'none', message: '', cpuPercent: null, memoryPercent: null, diskPercent: null },
			shop: { state: 'ok', message: '', queues: [] },
			containers: { state: 'none', message: '', items: [] },
			readAt: iso(0),
		})),
		consoleMode: vi.fn(async () => ({ mode: 'mac', helper: true })),
	};
}
let api = makeApi();
let navigate = vi.fn(async () => true);
const ENVS = [
	{ name: 'local', label: 'Local', cloudId: null },
	{ name: 'staging', label: 'Staging', cloudId: 'do' },
	{ name: 'production', label: 'Production', cloudId: 'do' },
];

function draw<T>(
	type: new (...a: never[]) => T,
	phone: boolean,
	opts: { env?: string; query?: Record<string, string>; tab?: string; envs?: object[] } = {},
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
			{
				provide: ActivatedRoute,
				useValue: { queryParamMap: new BehaviorSubject(convertToParamMap(opts.query ?? {})) },
			},
			{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => true } },
			{
				provide: ConsoleContext,
				useValue: {
					project: () => ({ name: 'Saha Textile' }),
					environments: () => opts.envs ?? ENVS,
					projectId: () => 'p1',
					repoId: () => 'r1',
					repo: () => null,
				},
			},
		],
	});
	TestBed.inject(ConsoleState).setEnvironment(opts.env ?? 'production');
	const f = TestBed.createComponent(type);
	if (opts.tab) f.componentRef.setInput('tab', opts.tab);
	f.detectChanges();
	return f;
}
const el = (f: ComponentFixture<unknown>) => f.nativeElement as HTMLElement;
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
const button = (f: ComponentFixture<unknown>, words: string, i = 0) =>
	[...el(f).querySelectorAll('[role="button"], button')].filter((b) => b.textContent?.trim() === words)[i];

afterEach(() => {
	vi.unstubAllGlobals();
	api = makeApi();
});

describe('Run › Load balancing', { timeout: 20_000 }, () => {
	it('draws the Overview on a desktop: the title, the tabs, the map, the side panel and the changes', async () => {
		const f = draw(BalancingScreen, false);
		await settle(f, () => expect(said(f)).toContain('Saha Textile · Production · one server, several copies'));
		expect(said(f)).toContain('LIVE · 2 s');
		expect(el(f).querySelector('svg[aria-label="Load balancing map"]')).not.toBeNull();
		expect(said(f)).toContain('every read and write goes to the MongoDB leader, on production');
		expect(said(f)).toContain('one address: every visitor comes here');
		expect(said(f)).toContain('api-2 on saha-textile-production taken out of traffic by you · PIN');
		// A click on a server's box chooses it; Open copies and Open servers open those tabs.
		click(f, el(f).querySelector('[data-server] rect'));
		click(f, button(f, 'Open copies'));
		expect(navigate).toHaveBeenLastCalledWith([], { queryParams: { tab: 'copies' }, queryParamsHandling: 'merge' });
		click(f, button(f, 'Open servers'));
		click(f, el(f).querySelectorAll('.xtop [role="tab"]')[2]);
		expect(navigate).toHaveBeenLastCalledWith([], { queryParams: { tab: 'copies' }, queryParamsHandling: 'merge' });
		click(f, el(f).querySelector('svg'));
	});

	it('draws the Copies tab with Take out and Put back, and opens dialog 1 for each', async () => {
		const f = draw(BalancingScreen, false, { tab: 'copies' });
		await settle(f, () => expect(said(f)).toContain('Nginx on every server'));
		expect(said(f)).toContain('out · taken out by you');
		expect(said(f)).toContain('1 of 2 taking traffic');
		expect(said(f)).toContain('Behind Nginx');
		expect(said(f)).toContain('1 member');
		click(f, button(f, 'Take out'));
		await settle(f, () => expect(said(f)).toContain('Take storefront-1 out of traffic on saha-textile-production'));
		click(f, button(f, 'Cancel'));
		click(f, button(f, 'Put back'));
		await settle(f, () => expect(said(f)).toContain('Put api-2 back in traffic on saha-textile-production'));
		click(f, button(f, 'Cancel'));
		// The worker's Take out is dimmed (the only worker); with two, it opens the dialog.
		expect(button(f, 'Take out', 4)?.getAttribute('title')).toBe(
			'The only search copy (listings fall back to MongoDB)',
		);
	});

	it('picks a server for the Copies tab and opens a worker’s dialog where there are two', async () => {
		const two = frame('saha-textile-production', [
			['worker-1', 'worker', 'none'],
			['worker-2', 'worker', 'none'],
		]);
		api = makeApi(three(), [seen(two, 'saha-textile-production'), seen(oneFrame(), 'saha-textile-production-2')]);
		const f = draw(BalancingScreen, false, { tab: 'copies', query: { server: 'saha-textile-production' } });
		await settle(f, () => expect(said(f)).toContain('All servers'));
		const worker = [...el(f).querySelectorAll('[role="button"]')].find(
			(b) => b.textContent?.trim() === 'Take out' && !b.getAttribute('title'),
		);
		click(f, el(f).querySelectorAll('[aria-label="Server"] [role="tab"]')[1]);
		expect(navigate).toHaveBeenLastCalledWith([], {
			queryParams: { server: 'saha-textile-production' },
			queryParamsHandling: 'merge',
		});
		click(f, worker);
		await settle(f, () => expect(said(f)).toContain('out of jobs'));
	});

	it('draws the Servers tab, the banner of a server out, and opens dialog 2 with the one-left warning', async () => {
		api = makeApi(three(), [seen(oneFrame(), 'saha-textile-production')]);
		const f = draw(BalancingScreen, false, { tab: 'servers' });
		await settle(f, () => expect(said(f)).toContain('saha-textile-production-3 is out of the rotation'));
		expect(said(f)).toContain('Cloudflare rotation');
		expect(said(f)).toContain('zero-downtime failover · —');
		click(f, button(f, 'Open the server'));
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'fleet'], {
			queryParams: { server: 'saha-textile-production-3' },
		});
		click(f, button(f, 'Open its live logs'));
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'tail'], {
			queryParams: { server: 'saha-textile-production-3' },
		});
		click(f, button(f, 'Take out', 1));
		await settle(f, () => expect(said(f)).toContain('Afterwards only saha-textile-production takes visitors'));
	});

	it('puts back a server you took out, and lists servers not in Cloudflare', async () => {
		api = makeApi(split(), [
			seen(
				frame('data-1', [
					['mongo-1', 'mongo'],
					['worker-1', 'worker', 'none'],
				]),
				'data-1',
			),
		]);
		const f = draw(BalancingScreen, false, { tab: 'servers' });
		await settle(f, () => expect(said(f)).toContain('Not in Cloudflare'));
		expect(said(f)).toContain('web-1 is out of the rotation');
		expect(said(f)).toContain('mongo leader · worker ×1');
		click(f, button(f, 'Put back'));
		await settle(f, () => expect(said(f)).toContain('Put web-1 back in the rotation'));
	});

	it('draws the phone’s pieces for each tab, and Local from this Mac', async () => {
		api = makeApi(three(), [seen(oneFrame(), 'saha-textile-production')]);
		const o = draw(BalancingScreen, true);
		await settle(o, () => expect(said(o)).toContain('1 · Cloudflare picks a server'));
		expect(said(o)).toContain('2 · Its Nginx picks a copy');
		click(o, el(o).querySelector('.xcard'));
		click(o, el(o).querySelectorAll('[aria-label="Environment"] [role="tab"]')[0]);
		const s = draw(BalancingScreen, true, { tab: 'servers' });
		await settle(s, () => expect(said(s)).toContain('production-3 is out'));
		expect(said(s)).toContain('back by itself once healthy');
		const c = draw(BalancingScreen, true, { tab: 'copies' });
		await settle(c, () => expect(said(c)).toContain('shared by our code · even one copy'));
		click(
			c,
			[...el(c).querySelectorAll('.chipg')].find((x) => x.textContent?.trim() === 'All servers'),
		);
		click(
			c,
			[...el(c).querySelectorAll('.chipg')].find((x) => x.textContent?.trim() === '+1'),
		);
		const local = draw(BalancingScreen, true, { env: 'local' });
		await settle(local, () => expect(said(local)).toContain('Its Nginx picks a copy'));
		const localServers = draw(BalancingScreen, false, { env: 'local', tab: 'servers' });
		await settle(localServers, () => expect(said(localServers)).toContain('This Mac isn’t behind Cloudflare'));
		click(localServers, button(localServers, 'Open Copies'));
		expect(navigate).toHaveBeenLastCalledWith([], { queryParams: { tab: 'copies' }, queryParamsHandling: 'merge' });
		const localCopies = draw(BalancingScreen, false, { env: 'local', tab: 'copies' });
		await settle(localCopies, () => expect(said(localCopies)).toContain('this Mac'));
	});

	it('says why it has nothing to draw yet, and a silent agent', async () => {
		api = makeApi({ state: 'error', message: 'GitHub answered 500.' });
		const f = draw(BalancingScreen, false);
		await settle(f, () => expect(said(f)).toContain('GitHub answered 500.'));
		api = makeApi(null);
		api.balancing = vi.fn(() => new Promise(() => undefined));
		const w = draw(BalancingScreen, false);
		expect(said(w)).toContain('Reading the layout');
		api = makeApi(one(), [seen(oneFrame(), 'saha-textile-production', true)]);
		const s = draw(BalancingScreen, true);
		await settle(s, () => expect(said(s)).toContain('SILENT'));
		api = makeApi(one(), [seen(null, 'saha-textile-production')]);
		const n = draw(BalancingScreen, false);
		await settle(n, () => expect(said(n)).toContain('—'));
		api = makeApi();
		api.docker = vi.fn(async () => Promise.reject(new Error('no docker')));
		const off = draw(BalancingScreen, false, { env: 'local' });
		await settle(off, () => expect(el(off).querySelector('.xpill.tm')).not.toBeNull());
	});
});

describe('Edge › Cloudflare › Server rotation', { timeout: 20_000 }, () => {
	it('draws the same component for production, and opens Run › Load balancing › Servers', async () => {
		api = makeApi(three(), [seen(oneFrame(), 'saha-textile-production')]);
		const f = draw(CfRotationScreen, false);
		await settle(f, () => expect(said(f)).toContain('Cloudflare rotation'));
		expect(api.balancing).toHaveBeenCalledWith('p1', 'r1', 'production');
		click(f, button(f, 'Take out', 1));
		await settle(f, () => expect(said(f)).toContain('Take saha-textile-production-2 out of the rotation'));
		click(f, button(f, 'Open the server'));
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'fleet'], {
			queryParams: { server: 'saha-textile-production-3' },
		});
		click(f, button(f, 'Open its live logs'));
		const p = draw(CfRotationScreen, true);
		await settle(p, () => expect(said(p)).toContain('Open in Run › Load balancing ›'));
		click(p, button(p, 'Open in Run › Load balancing ›'));
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'balancing'], {
			queryParams: { tab: 'servers' },
		});
	});

	it('takes the first environment on a server without production, and says when there is none', async () => {
		api = makeApi({ state: 'not-connected', message: 'No key.' });
		const f = draw(CfRotationScreen, false, { envs: [ENVS[1]] });
		await settle(f, () => expect(said(f)).toContain('No key.'));
		expect(api.balancing).toHaveBeenCalledWith('p1', 'r1', 'staging');
		const none = draw(CfRotationScreen, false, { envs: [ENVS[0]] });
		expect(said(none)).toContain('No environment of this repository runs on a server yet.');
		click(none, button(none, 'Open in Run › Load balancing ›'));
		api = makeApi(null);
		api.balancing = vi.fn(() => new Promise(() => undefined));
		const w = draw(CfRotationScreen, false);
		expect(said(w)).toContain('Reading the layout');
	});
});

/* ------------------------------------------------------------------------------------- each tab's own pieces -- */

function piece<T>(type: new (...a: never[]) => T, inputs: Record<string, unknown>, phone = false): ComponentFixture<T> {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [] });
	const f = TestBed.createComponent(type);
	for (const [k, v] of Object.entries({ ...inputs, phone })) f.componentRef.setInput(k, v);
	f.detectChanges();
	return f;
}
const lines = { requests: [1], p95: [1], errors: [0] };

describe('each tab’s pieces in every state', () => {
	it('Copies: a copy whose server is out, one failing, one not read, held by a GitHub login, and the parts behind Nginx', () => {
		const f3 = frame(
			'c',
			[
				['storefront-1', 'storefront'],
				['storefront-2', 'storefront'],
				['mongo-1', 'mongo'],
				['mongo-2', 'mongo'],
				['redis-1', 'redis'],
				['redis-2', 'redis'],
				['meilisearch-1', 'meilisearch'],
				['meilisearch-2', 'meilisearch'],
			],
			[
				copy('storefront-1', 'shop', 50, {
					traffic: 'out',
					out: { kind: 'held', by: 'moulik', since: iso(1000), reason: 'x' },
				}),
			],
		);
		const f1 = frame(
			'a',
			[
				['api-1', 'api'],
				['api-2', 'api'],
			],
			[
				copy('api-1', 'api', 50, {
					traffic: 'out',
					out: { kind: 'failing', by: 'scaler', since: iso(1), reason: 'x' },
				}),
				copy('api-2', 'api', 50, { traffic: 'out' }),
			],
		);
		const m = balancingModel(three(), [
			{ name: 'saha-textile-production', frame: f1, silent: false },
			{ name: 'saha-textile-production-3', frame: { ...f3, scaler: null } as AgentFrame, silent: false },
		]);
		const mFail = { ...m, copies: m.copies.map((c, i) => (i === 0 ? { ...c, state: 'out-failing' as const } : c)) };
		const figs = copiesFigures(mFail, lines, { copies: [], behind: [] });
		for (const phone of [false, true]) {
			const f = piece(LbCopies, { model: mFail, figures: figs, now: NOW }, phone);
			const text = said(f);
			expect(text).toContain(phone ? 'out · failing' : 'out · failing its check');
			expect(text).toContain(phone ? 'its server is out' : 'its server is out of the rotation');
			expect(text).toContain('not read yet');
			expect(text).toContain(phone ? 'out · by you' : 'out · taken out by');
			expect(text).toContain(phone ? 'copying the main' : '—');
		}
		const held = {
			...m,
			copies: m.copies.map((c) => ({ ...c, state: 'out-you' as const, by: 'moulik', since: null })),
		};
		expect(said(piece(LbCopies, { model: held, figures: figs, now: NOW }))).toContain('out · taken out by moulik');
		expect(said(piece(LbCopies, { model: held, figures: figs, now: NOW }, true))).toContain('out · by you ·');
		const roles = {
			...m,
			behind: [
				{
					server: 'a',
					part: 'mongo',
					name: 'mongo',
					full: 'x',
					role: 'follower',
					healthy: true,
					at: iso(1),
					waiting: null,
					state: 'in',
				},
				{
					server: 'b',
					part: 'mongo',
					name: 'mongo',
					full: 'y',
					role: null,
					healthy: true,
					at: iso(1),
					waiting: null,
					state: 'in',
				},
				{
					server: 'a',
					part: 'redis',
					name: 'redis',
					full: 'z',
					role: 'main',
					healthy: true,
					at: iso(1),
					waiting: null,
					state: 'in',
				},
				{
					server: 'b',
					part: 'redis',
					name: 'redis',
					full: 'w',
					role: 'standby',
					healthy: false,
					at: iso(1),
					waiting: null,
					state: 'in',
				},
				{
					server: 'c',
					part: 'redis',
					name: 'redis',
					full: 'v',
					role: null,
					healthy: null,
					at: null,
					waiting: null,
					state: 'unknown',
				},
				{
					server: 'a',
					part: 'worker',
					name: 'worker-1',
					full: 'saha-textile-worker-1',
					role: null,
					healthy: null,
					at: iso(1),
					waiting: null,
					state: 'out-you',
				},
			],
		} as never;
		const pr = said(piece(LbCopies, { model: roles, figures: figs, now: NOW }, true));
		expect(pr).toContain('follower · copying the leader');
		expect(pr).toContain('— · copying the leader');
		expect(pr).toContain('main · — jobs waiting');
		expect(pr).toContain('standby · copying the main');
		expect(pr).toContain('— · copying the main');
		const dr = piece(LbCopies, { model: roles, figures: figs, now: NOW });
		expect(said(dr)).toContain('copying the main');
		expect(said(dr)).toContain('failing');
		const back = vi.fn();
		dr.componentInstance.behindBack.subscribe(back);
		const lastPutBack = (f: ComponentFixture<unknown>) =>
			[...el(f).querySelectorAll('[role="button"]')].filter((b) => b.textContent?.trim() === 'Put back').at(-1);
		click(dr, lastPutBack(dr));
		expect(back).toHaveBeenCalled();
		const pb = piece(LbCopies, { model: roles, figures: figs, now: NOW }, true);
		pb.componentInstance.behindBack.subscribe(back);
		click(pb, lastPutBack(pb));
		expect(back).toHaveBeenCalledTimes(2);
	});

	it('Servers: one server alone, a name it does not hold, records not read, the failover words, and a phone’s banner', () => {
		const solo = balancingModel(
			{
				...one(),
				servers: [{ ...(one().servers[0] as never), parts: ['shop', 'admin', 'mongo'] }],
				names: [
					{ part: 'shop', host: 'sahatextile.com', addresses: ['203.0.113.11'] },
					{ part: 'api', host: null, addresses: [] },
					{ part: 'admin', host: null, addresses: [] },
				],
			},
			[],
		);
		const f = piece(LbRotation, {
			model: { ...solo, failover: true, zone: null },
			figures: rotationFigures(solo, lines, { rotation: [] }),
			now: NOW,
		});
		expect(said(f)).toContain('zero-downtime failover · on');
		expect(said(f)).toContain('in · 100%');
		expect(said(f)).toContain('—');
		expect(said(f)).not.toContain('is out of the rotation');
		const unread = balancingModel(
			{
				...three(),
				names: three().names.map((n) => ({ ...n, addresses: null })),
				dns: { state: 'error', message: 'no key' },
			},
			[],
		);
		const u = piece(LbRotation, {
			model: { ...unread, failover: false },
			figures: rotationFigures(unread, lines, { rotation: [] }),
			now: NOW,
		});
		expect(said(u)).toContain('not read');
		expect(said(u)).toContain('Cloudflare’s records could not be read: no key');
		expect(said(u)).toContain('zero-downtime failover · off');
		const mine = balancingModel(
			{
				...three(),
				changes: [
					{
						at: iso(1),
						text: 'saha-textile-production-3 taken out of Cloudflare’s rotation by you · PIN',
						tone: 'a',
						kind: 'rotation',
					},
				],
			},
			[],
		);
		const p = piece(
			LbRotation,
			{ model: mine, figures: rotationFigures(mine, lines, { rotation: [] }), now: NOW },
			true,
		);
		expect(said(p)).toContain('You took it out.');
		expect(said(p)).toContain('out · you');
		const d = piece(LbRotation, { model: mine, figures: rotationFigures(mine, lines, { rotation: [] }), now: NOW });
		expect(said(d)).toContain('back when you put it back');
		expect(said(d)).toContain('You took it out of the rotation.');
		const back = vi.fn();
		d.componentInstance.back.subscribe(back);
		click(d, button(d, 'Put back'));
		expect(back).toHaveBeenCalled();
		// Servers with no public address: what they run, from their agent or their layout, and their health.
		const data = balancingModel(split(), [
			{
				name: 'data-1',
				frame: frame('d', [
					['mongo-1', 'mongo', 'unhealthy'],
					['meilisearch-1', 'meilisearch'],
				]),
				silent: false,
			},
		]);
		expect(
			said(piece(LbRotation, { model: data, figures: rotationFigures(data, lines, { rotation: [] }), now: NOW })),
		).toContain('needs a look');
		const bare = balancingModel(split(), []);
		const b = said(
			piece(LbRotation, {
				model: { ...bare, behind: [] },
				figures: rotationFigures(bare, lines, { rotation: [] }),
				now: NOW,
			}),
		);
		expect(b).toContain('mongo · meilisearch · worker · portal');
		const none = {
			...bare,
			behind: [],
			servers: bare.servers.map((s) => (s.name === 'data-1' ? { ...s, parts: [] } : s)),
		};
		expect(
			said(piece(LbRotation, { model: none, figures: rotationFigures(none, lines, { rotation: [] }), now: NOW })),
		).toContain('—');
		const roleless = {
			...bare,
			behind: [
				{
					server: 'data-1',
					part: 'mongo',
					name: 'mongo',
					full: 'm',
					role: null,
					healthy: null,
					at: null,
					waiting: null,
					state: 'unknown',
				},
			],
		} as never;
		expect(
			said(
				piece(LbRotation, {
					model: roleless,
					figures: rotationFigures(bare, lines, { rotation: [] }),
					now: NOW,
				}),
			),
		).toContain('mongo');
	});

	it('Overview: the side panel for each kind of server, the phone’s cards, and nothing to choose', () => {
		const d = balancingModel(split(), [
			{ name: 'web-1', frame: frame('w', [['storefront-1', 'storefront']]), silent: false },
		]);
		const fd = piece(LbOverview, {
			model: d,
			figures: overviewFigures(d, lines, { rotation: [], copies: [] }),
			now: NOW,
		});
		expect(said(fd)).toContain('the shop’s own calls go to the API copies on app-1, least busy first');
		expect(said(fd)).toContain('every read and write goes to the MongoDB leader');
		click(fd, fd.nativeElement.querySelector('svg[aria-label="Load balancing map"]'));
		click(fd, fd.nativeElement.querySelector('[data-server="data-1"] rect'));
		expect(said(fd)).toContain('names—');
		const pd = piece(
			LbOverview,
			{ model: d, figures: overviewFigures(d, lines, { rotation: [], copies: [] }), now: NOW },
			true,
		);
		expect(said(pd)).toContain('the shop’s own calls go to app-1 over the private network');
		expect(said(pd)).toContain('203.0.113.21 · shop · out');
		const c = balancingModel(three(), [
			{
				name: 'saha-textile-production',
				frame: frame('a', [
					['redis-1', 'redis'],
					['storefront-1', 'storefront'],
				]),
				silent: false,
			},
			{ name: 'saha-textile-production-2', frame: frame('b', [['redis-1', 'redis']]), silent: false },
		]);
		const fc = piece(LbOverview, {
			model: { ...c, hosts: { shop: null, api: null, admin: null } },
			figures: overviewFigures(c, lines, { rotation: [], copies: [] }),
			now: NOW,
		});
		expect(said(fc)).toContain('a copy on saha-textile-production-2, over the private network');
		expect(said(fc)).toContain('takes turns over the servers holding each name');
		expect(said(fc)).toContain('namesshop, api, admin');
		const pc = piece(
			LbOverview,
			{ model: c, figures: overviewFigures(c, lines, { rotation: [], copies: [] }), now: NOW },
			true,
		);
		expect(said(pc)).toContain('Redis— production · — production-2');
		expect(said(pc)).toContain('a copy on another server, over the private network');
		const noAddr = { ...c, servers: c.servers.map((s) => ({ ...s, address: null, frame: null })) };
		expect(
			said(
				piece(
					LbOverview,
					{ model: noAddr, figures: overviewFigures(c, lines, { rotation: [], copies: [] }), now: NOW },
					true,
				),
			),
		).toContain('— · shop · api · admin · —');
		const empty = { ...c, servers: [], copies: [], behind: [] };
		const fe = piece(LbOverview, {
			model: empty,
			figures: overviewFigures(empty, lines, { rotation: [], copies: [] }),
			now: NOW,
		});
		expect(said(fe)).not.toContain('edge-1');
		expect(
			said(
				piece(
					LbOverview,
					{ model: empty, figures: overviewFigures(empty, lines, { rotation: [], copies: [] }), now: NOW },
					true,
				),
			),
		).toContain('parts—');
		const mac = localModel(null);
		expect(
			said(
				piece(LbOverview, {
					model: mac,
					figures: overviewFigures(mac, lines, { rotation: [], copies: [] }),
					now: NOW,
				}),
			),
		).toContain('this Mac isn’t behind Cloudflare');
	});

	it('the map draws a server with no address, and this Mac’s copies straight from the visitors', () => {
		const noAddr = balancingModel({ ...one(), servers: [{ ...(one().servers[0] as never), address: null }] }, []);
		expect(mapSvg(noAddr, null)).toContain('—');
		const mac = localModel({
			at: iso(0),
			reachable: true,
			version: null,
			cpus: null,
			memoryTotal: null,
			containers: [
				{
					name: 'saha-textile-api-1',
					image: '',
					state: 'running',
					status: '',
					ports: '',
					restarts: 0,
					startedAt: null,
					health: 'none',
					oomKilled: false,
				},
			],
			stats: [],
		});
		expect(mapSvg(mac, null)).toContain('C86');
		// A held copy on a server out of the rotation stays held; Redis without the scaler has no queue figure.
		const held = balancingModel(three(), [
			{
				name: 'saha-textile-production-3',
				frame: frame(
					'c',
					[
						['api-1', 'api'],
						['redis-1', 'redis'],
						['worker-1', 'worker', 'none'],
					],
					[copy('api-1', 'api', 0, { traffic: 'out' })],
				),
				silent: false,
			},
			{
				name: 'saha-textile-production-2',
				frame: { ...frame('b', [['redis-1', 'redis']]), scaler: null } as AgentFrame,
				silent: false,
			},
		]);
		expect(held.copies.find((c) => c.server === 'saha-textile-production-3')?.state).toBe('out-you');
		expect(held.behind.find((b) => b.server === 'saha-textile-production-2')?.waiting).toBeNull();
		const sparse = balancingModel({ ...three(), copies: {} }, []);
		expect(sparse.copies.filter((c) => c.server === 'saha-textile-production').length).toBe(3);
		const workers = balancingModel({ ...split(), copies: {} }, []);
		expect(workers.behind.filter((b) => b.part === 'worker')).toHaveLength(1);
	});

	it('the screens: an unknown tab, Server rotation’s title action, a server put back there, and agents still on their way', async () => {
		const f = draw(BalancingScreen, false, { tab: 'nope' });
		await settle(f, () => expect(said(f)).toContain('Load balancing map'.slice(0, 0) + 'both steps'));
		const m = balancingModel(three(), []);
		const mine = { ...m, servers: [...m.servers, { ...(m.servers[2] as never), name: 'p4', rotation: 'out-you' }] };
		expect(onlyLeftWords(mine as never, 'saha-textile-production-2')).toContain('are out too');
		api = makeApi(split(), []);
		api.agents = vi.fn(() => new Promise(() => undefined));
		vi.stubGlobal(
			'matchMedia',
			vi.fn(() => ({ matches: false, addEventListener: () => undefined })),
		);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				PageAction,
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{ provide: ConsoleApi, useValue: api },
				{ provide: Router, useValue: { navigate } },
				{ provide: ActivatedRoute, useValue: { queryParamMap: new BehaviorSubject(convertToParamMap({})) } },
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
		const c = TestBed.createComponent(CfRotationScreen);
		c.detectChanges();
		await settle(c, () => expect(said(c)).toContain('web-1 is out of the rotation'));
		click(c, button(c, 'Put back'));
		await settle(c, () => expect(said(c)).toContain('Put web-1 back in the rotation'));
		const action = TestBed.inject(PageAction).actions()[0];
		expect(action?.t).toBe('Open in Run › Load balancing ›');
		action?.run();
		expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'balancing'], {
			queryParams: { tab: 'servers' },
		});
	});

	it('MongoDB’s leader on a phone, and Server rotation’s title action on a phone and without an environment', async () => {
		const o = balancingModel(one(), [{ name: 'saha-textile-production', frame: oneFrame(), silent: false }]);
		expect(
			said(
				piece(
					LbCopies,
					{ model: o, figures: copiesFigures(o, lines, { copies: [], behind: [] }), now: NOW },
					true,
				),
			),
		).toContain('leader · every read and write');
		for (const [phone, envs] of [
			[true, ENVS],
			[false, [ENVS[0]]],
		] as [boolean, object[]][]) {
			vi.stubGlobal(
				'matchMedia',
				vi.fn(() => ({ matches: phone, addEventListener: () => undefined })),
			);
			TestBed.resetTestingModule();
			TestBed.configureTestingModule({
				providers: [
					PageAction,
					provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
					{ provide: ConsoleApi, useValue: api },
					{ provide: Router, useValue: { navigate } },
					{ provide: AgentStream, useValue: { open: () => () => undefined, connected: () => true } },
					{
						provide: ConsoleContext,
						useValue: {
							project: () => null,
							environments: () => envs,
							projectId: () => 'p1',
							repoId: () => 'r1',
							repo: () => null,
						},
					},
				],
			});
			const c = TestBed.createComponent(CfRotationScreen);
			c.detectChanges();
			const actions = TestBed.inject(PageAction).actions();
			if (phone) expect(actions).toEqual([]);
			else {
				actions[0]?.run();
				expect(navigate).toHaveBeenLastCalledWith(['/p', 'p1', 'r', 'r1', 'balancing'], {
					queryParams: { tab: 'servers' },
				});
			}
		}
	});
});

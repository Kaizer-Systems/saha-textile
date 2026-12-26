import type { ScalerState, ScalingRules } from '@saha-textile/release-console-contracts/scaler';
import { describe, expect, it } from 'vitest';

import { EdgeFigures } from './edge.js';
import type { Io } from './io.js';
import { OpsReader } from './ops.js';
import { ACTIVITY_DAYS, Scaler } from './scaler.js';
import { pathsOf } from './settings.js';
import { SystemReader } from './system.js';

const MIN = 60_000;
/** 11:30 in India. */
const NOON = Date.parse('2026-12-16T06:00:00Z');
const paths = pathsOf({ SCALER_DIR: '/s', STATUS_DIR: '/st' });
const TOKEN = 'a'.repeat(32);

function memoryIo(files: Record<string, string> = {}): Io & { files: Record<string, string> } {
	return {
		files,
		read: async (path) => files[path] ?? null,
		write: async (path, text) => void (files[path] = text),
		append: async (path, text) => void (files[path] = (files[path] ?? '') + text),
		list: async (dir) =>
			Object.keys(files)
				.filter((path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/'))
				.map((path) => path.slice(dir.length + 1)),
		remove: async (path) => void delete files[path],
	};
}

const copy = (service: string, number: number, address: string | null, cgroup: string | null = null) => ({
	service,
	number,
	name: `saha-textile-${service}-${number}`,
	id: `${number}`.padStart(12, 'a'),
	address,
	cgroup,
	health: 'healthy',
	startedAt: '2026-12-16T05:00:00Z',
});

const rules = (over: Partial<ScalingRules> = {}): ScalingRules => ({
	every: 30,
	parts: {
		shop: {
			mode: 'on',
			min: 2,
			max: 3,
			up: { p95Ms: 1000, forMin: 2, errorsPct: 1, errorsForMin: 1 },
			down: { p95Ms: 400, forMin: 15 },
		},
		api: { mode: 'watch', min: 1, max: 3, up: { copyCpuPct: 85, forMin: 2 }, down: { copyCpuPct: 30, forMin: 15 } },
		admin: { mode: 'off', min: 1, max: 1, up: {}, down: {} },
	},
	guards: {
		serverCpuPct: 85,
		cpuPressurePct: 40,
		idleCores: 1,
		spareMb: 300,
		queueHold: 100,
		queueAlert: 500,
		queueAlertForMin: 5,
	},
	timing: { afterUpMin: 5, afterDownMin: 15 },
	quiet: { from: '01:30', until: '06:30', zone: 'Asia/Kolkata', upOverP95Ms: 2000 },
	noChange: { from: '02:00', until: '03:30' },
	sale: { shopMin: 3, beforeMin: 30 },
	alerts: { atMaxForMin: 10 },
	...over,
});

interface World {
	io: ReturnType<typeof memoryIo>;
	edge: EdgeFigures;
	scaler: Scaler;
	logs: string[];
	clock: { now: number };
	failing: Set<string>;
	usage: Map<string, number>;
	queue: { waiting: number; down: boolean };
	saleEvents: unknown;
	state: () => ScalerState;
	requests: () => Array<Record<string, unknown>>;
	answer: (outcome: 'done' | 'refused' | 'failed', detail?: string) => void;
	activity: () => string[];
}

function world(files: Record<string, unknown> = {}): World {
	const io = memoryIo(
		Object.fromEntries(
			Object.entries(files).map(([path, value]) => [
				path,
				typeof value === 'string' ? value : JSON.stringify(value),
			]),
		),
	);
	const clock = { now: NOON };
	const failing = new Set<string>();
	const usage = new Map<string, number>();
	const queue = { waiting: 0, down: false };
	const w: Partial<World> = { saleEvents: { at: 't', events: [] } };
	const fetchFn: typeof fetch = async (input) => {
		const url = new URL(String(input));
		if (url.pathname === '/ops/jobs' && queue.down) return new Response('down', { status: 503 });
		if (url.pathname === '/ops/jobs')
			return new Response(
				JSON.stringify({
					at: 't',
					queues: [
						{ queue: 'media', waiting: queue.waiting, active: 0, delayed: 0, failed: 0, completed: 0 },
					],
				}),
			);
		if (url.pathname === '/ops/sale-events') return new Response(JSON.stringify(w.saleEvents));
		if (url.pathname === '/edge-status') return new Response('Active connections: 7\n');
		if (failing.has(url.hostname)) return new Response('draining', { status: 503 });
		return new Response('ok');
	};
	const system = new SystemReader('/proc', '/cg', async (path) => {
		if (path === '/proc/stat') return `cpu  ${clock.now / 1000} 0 0 ${clock.now / 250} 0 0 0 0\n`;
		if (path === '/proc/pressure/cpu') return 'some avg10=2.00 avg60=1 avg300=1 total=1\n';
		if (path === '/proc/meminfo') return 'MemAvailable: 2097152 kB\n';
		const cgroup = /^\/cg\/(.+)\/cpu\.stat$/.exec(path)?.[1];
		const value = cgroup ? usage.get(cgroup) : undefined;
		if (value === undefined) throw new Error('missing');
		return `usage_usec ${value}\n`;
	});
	const edge = new EdgeFigures();
	const logs: string[] = [];
	const scaler = new Scaler({
		paths,
		io,
		fetch: fetchFn,
		now: () => clock.now,
		system,
		edge,
		ops: new OpsReader('http://api:4000', TOKEN, fetchFn, async () => null),
		watch: null,
		edgeStatusUrl: 'http://edge:8090/edge-status',
		log: (text) => logs.push(text),
	});
	const requests = () =>
		Object.entries(io.files)
			.filter(([path]) => path.startsWith('/s/requests/'))
			.map(([, text]) => JSON.parse(text) as Record<string, unknown>);
	return Object.assign(w, {
		io,
		edge,
		scaler,
		logs,
		clock,
		failing,
		usage,
		queue,
		state: () => JSON.parse(io.files['/s/out/state.json'] as string) as ScalerState,
		requests,
		answer: (outcome: 'done' | 'refused' | 'failed', detail = '') => {
			for (const request of requests()) {
				io.files[`/s/host/results/${request['id'] as string}.json`] = JSON.stringify({
					id: request['id'],
					at: new Date(clock.now).toISOString(),
					outcome,
					detail,
				});
				delete io.files[`/s/requests/${request['id'] as string}.json`];
			}
		},
		activity: () =>
			Object.entries(io.files)
				.filter(([path]) => path.startsWith('/s/out/activity-'))
				.flatMap(([, text]) => text.trim().split('\n'))
				.map((line) => (JSON.parse(line) as { text: string }).text),
	}) as World;
}

const shopCopies = (busy = false, ...extra: ReturnType<typeof copy>[]) => ({
	at: 't',
	busy,
	copies: [copy('storefront', 1, '10.0.0.1'), copy('storefront', 2, '10.0.0.2'), ...extra],
});

const tick = async (w: World, times = 1) => {
	for (let i = 0; i < times; i++) {
		await w.scaler.checkTick();
		w.clock.now += 5_000;
	}
};

describe('Scaler checks', () => {
	it('takes a copy out after three failed checks, once, and says so', async () => {
		const w = world({
			[paths.copies]: shopCopies(
				false,
				copy('worker', 1, '10.0.0.9'),
				copy('mongo', 1, '10.0.0.8'),
				copy('api', 1, null),
			),
		});
		w.failing.add('10.0.0.2');
		await tick(w, 2);
		expect(w.requests()).toEqual([]);
		await tick(w);
		expect(w.requests()).toEqual([
			expect.objectContaining({
				word: 'traffic',
				copy: 'saha-textile-storefront-2',
				direction: 'out',
				why: '3 failed checks in a row (3 so far)',
			}),
		]);
		await tick(w);
		expect(w.requests()).toHaveLength(1);
		const state = w.state();
		expect(state.copies.map((copy) => copy.name)).toEqual([
			'saha-textile-storefront-1',
			'saha-textile-storefront-2',
			'saha-textile-worker-1',
			'saha-textile-api-1',
		]);
		expect(state.copies[1]).toMatchObject({ fails: 4, traffic: 'in', check: { ok: false, detail: '503' } });
		expect(state.copies[3]).toMatchObject({
			check: null,
			sharePct: null,
			p95Ms: null,
			errorsPct: null,
			open: null,
			openPeak: null,
		});
		expect(state.alerts[0]).toMatchObject({ level: 'red', kind: 'copy-failing', part: 'shop' });
		expect(w.activity()).toEqual(['out: 3 failed checks in a row (3 so far)']);
	});

	it('takes in the host helper’s answer, and puts the copy back after two passing checks', async () => {
		const w = world({ [paths.copies]: shopCopies() });
		w.failing.add('10.0.0.2');
		await tick(w, 3);
		w.answer('done');
		w.io.files[paths.traffic] = JSON.stringify({
			copies: {
				'saha-textile-storefront-2': {
					service: 'storefront',
					by: 'scaler',
					kind: 'failing',
					reason: 'x',
					since: 't',
				},
			},
		});
		w.failing.clear();
		await tick(w);
		expect(w.activity()).toContain('traffic saha-textile-storefront-2 out: done');
		expect(w.requests()).toEqual([]);
		expect(w.state().copies[1]).toMatchObject({ traffic: 'out', passes: 1, out: { kind: 'failing' } });
		expect(w.state().parts.shop).toMatchObject({ running: 2, inTraffic: 1, mode: 'off' });
		await tick(w);
		expect(w.requests()).toEqual([expect.objectContaining({ copy: 'saha-textile-storefront-2', direction: 'in' })]);
		expect(w.state().alerts[0]).toMatchObject({ kind: 'copy-back', level: 'info' });
	});

	it('asks for nothing while the server is busy or the host helper’s list is missing', async () => {
		const w = world({ [paths.copies]: shopCopies(true) });
		w.failing.add('10.0.0.2');
		await tick(w, 4);
		expect(w.requests()).toEqual([]);
		const none = world();
		await tick(none);
		expect(none.state()).toMatchObject({ busy: true, copies: [] });
		expect(Object.keys(none.state().parts)).toEqual(['shop', 'api', 'admin', 'worker']);
	});

	it('warns once about a refused request, and names the copy’s part', async () => {
		const w = world({ [paths.copies]: shopCopies(), [paths.traffic]: 'not json' });
		w.failing.add('10.0.0.2');
		await tick(w, 3);
		w.answer('refused', 'a deploy is running');
		await tick(w);
		expect(w.state().alerts[0]).toMatchObject({
			level: 'warning',
			kind: 'refused',
			part: 'shop',
			text: 'traffic saha-textile-storefront-2 out refused: a deploy is running',
		});
		expect(w.activity()).toContain('traffic saha-textile-storefront-2 out: refused (a deploy is running)');
		// The same warning about the same part is not raised twice in 15 minutes.
		await tick(w);
		w.answer('refused', 'still busy');
		await tick(w);
		expect(w.state().alerts.filter((alert) => alert.kind === 'refused')).toHaveLength(1);
		// A copy gone by the time its answer comes has no part.
		await tick(w);
		w.answer('refused', 'gone');
		w.io.files[paths.copies] = JSON.stringify({ at: 't', busy: false, copies: [] });
		await tick(w);
		expect(
			w
				.state()
				.alerts.filter((alert) => alert.kind === 'refused')
				.map((alert) => alert.part),
		).toEqual([null, 'shop']);
	});

	it('shows each copy’s share, p95, errors and open requests from the edge’s lines', async () => {
		const w = world({ [paths.copies]: shopCopies() });
		for (let i = 0; i < 3; i++) w.edge.add({ part: 'shop', copy: '10.0.0.1:4200', ms: 20, error: false }, NOON);
		w.edge.add({ part: 'shop', copy: '10.0.0.2:4200', ms: 4_000, error: true }, NOON);
		await tick(w);
		expect(w.state().copies.map((copy) => copy.sharePct)).toEqual([75, 25]);
		expect(w.state().copies[1]).toMatchObject({ errorsPct: 100, open: 0.1, openPeak: 1 });
		expect(w.state().copies[0]).toMatchObject({ errorsPct: 0, open: 0.1, openPeak: 3 });
		expect(w.state().copies[0]?.p95Ms).toBeLessThan(w.state().copies[1]?.p95Ms ?? 0);
		expect(w.state().parts.shop.p95Ms.m1).not.toBeNull();
	});
});

describe('Scaler decisions', () => {
	const decideAt = async (w: World, minutes: number) => {
		await w.scaler.scaleTick();
		for (let m = 0; m < minutes; m++) {
			w.clock.now += MIN;
			await w.scaler.scaleTick();
		}
	};

	it('asks for a shop copy once p95 held over its line for 2 minutes, and records it', async () => {
		const w = world({ [paths.copies]: shopCopies(), [paths.rules]: rules() });
		for (let m = 0; m <= 3; m++)
			for (let i = 0; i < 20; i++)
				w.edge.add({ part: 'shop', copy: '10.0.0.1:4200', ms: 1500, error: false }, NOON + m * MIN);
		await decideAt(w, 2);
		expect(w.requests()).toEqual([expect.objectContaining({ word: 'scale', part: 'shop', copies: 3 })]);
		expect(w.activity().some((text) => text.startsWith('shop to 3: p95'))).toBe(true);
		expect(w.state().parts.shop.lastDecision).toMatchObject({ action: 'up', asked: true });
		w.answer('done');
		w.clock.now += MIN;
		await w.scaler.scaleTick();
		expect(w.state().alerts[0]).toMatchObject({ kind: 'scaled', text: 'shop now runs 3' });
		expect(w.state().server).toMatchObject({
			cpuPressurePct: 2,
			memAvailableMb: 2048,
			edgeConnections: 7,
			queueWaiting: 0,
		});
		expect(w.state().server.cpuPct).toBe(20);
	});

	it('only writes what it would do in watch mode, from the API copies’ CPU', async () => {
		const w = world({
			[paths.copies]: {
				at: 't',
				busy: false,
				copies: [copy('api', 1, '10.0.0.5', 'cg-api-1'), copy('api', 2, '10.0.0.6', 'cg-api-2')],
			},
			[paths.rules]: rules({
				parts: { ...rules().parts, shop: { mode: 'off', min: 1, max: 1, up: {}, down: {} } },
			}),
		});
		await w.scaler.scaleTick();
		for (let m = 0; m <= 3; m++) {
			w.usage.set('cg-api-1', Math.round(m * 0.95 * MIN * 1000));
			w.usage.set('cg-api-2', Math.round(m * 0.95 * MIN * 1000));
			w.clock.now += MIN;
			await w.scaler.scaleTick();
		}
		expect(w.requests()).toEqual([]);
		expect(w.activity().some((text) => text.startsWith('would set api to 3: copies at 95 % of a core'))).toBe(true);
		expect(w.state().parts.api).toMatchObject({
			mode: 'watch',
			copyCpuPct: 95,
			lastDecision: { action: 'up', asked: false },
		});
		expect(w.state().parts.worker).toMatchObject({ mode: 'off', running: 0 });
	});

	it('cools down after the last scale, and raises the shop near a sale event', async () => {
		const w = world({
			[paths.copies]: shopCopies(),
			[paths.rules]: rules(),
			[paths.scale]: {
				services: {
					storefront: {
						part: 'shop',
						copies: 2,
						from: 3,
						by: 'scaler',
						why: 'calm',
						at: new Date(NOON - 5 * MIN).toISOString(),
					},
					console: { part: 'console', copies: 1, from: 1, by: 'x', why: 'y', at: 't' },
				},
			},
		});
		w.saleEvents = {
			at: 't',
			events: [{ id: 'e1', startsAt: new Date(NOON + 10 * MIN).toISOString(), endsAt: null }],
		};
		await w.scaler.scaleTick();
		expect(w.state().parts.shop.lastDecision?.reason).toBe('cooling down after the last copy removed');
		w.clock.now += 11 * MIN;
		await w.scaler.scaleTick();
		expect(w.requests()).toEqual([
			expect.objectContaining({ part: 'shop', copies: 3, why: 'a sale event is near' }),
		]);
		w.io.files[paths.scale] = '{"services": 3}';
		await w.scaler.scaleTick();
		expect(w.state().parts.shop.lastDecision?.reason).toBe('waiting for the last change');
	});

	it('removes a copy in the quiet hours, cools down after adding one, and warns at the maximum', async () => {
		const quiet = world({
			[paths.copies]: shopCopies(false, copy('storefront', 3, '10.0.0.3')),
			[paths.rules]: rules(),
		});
		quiet.clock.now = Date.parse('2026-12-16T22:30:00Z');
		quiet.queue.down = true;
		await quiet.scaler.scaleTick();
		expect(quiet.requests()).toEqual([
			expect.objectContaining({ part: 'shop', copies: 2, why: 'quiet hours: back to the minimum' }),
		]);
		expect(quiet.state().server.queueWaiting).toBeNull();

		const full = world({
			[paths.copies]: shopCopies(false, copy('storefront', 3, '10.0.0.3')),
			[paths.rules]: rules(),
			[paths.scale]: {
				services: {
					storefront: {
						part: 'shop',
						copies: 3,
						from: 2,
						by: 'scaler',
						why: 'p95',
						at: new Date(NOON - 2 * MIN).toISOString(),
					},
				},
			},
		});
		for (let m = 0; m <= 13; m++)
			for (let i = 0; i < 20; i++)
				full.edge.add({ part: 'shop', copy: '10.0.0.1:4200', ms: 1500, error: false }, NOON + m * MIN);
		await full.scaler.scaleTick();
		expect(full.state().parts.shop.lastDecision?.reason).toBe('cooling down after the last copy added');
		await decideAt(full, 12);
		expect(full.state().alerts.find((alert) => alert.kind === 'at-max')).toMatchObject({
			part: 'shop',
			level: 'warning',
		});
		expect(full.requests()).toEqual([]);
	});

	it('warns when jobs pile up for the alert window', async () => {
		const w = world({ [paths.copies]: shopCopies(), [paths.rules]: rules() });
		w.queue.waiting = 600;
		await decideAt(w, 4);
		expect(w.state().alerts.some((alert) => alert.kind === 'queue-long')).toBe(false);
		await decideAt(w, 1);
		expect(w.state().alerts.find((alert) => alert.kind === 'queue-long')).toMatchObject({
			part: 'worker',
			text: '600 jobs waiting for 5 min',
		});
	});

	it('decides nothing while the layout’s block cannot be read, and says so once', async () => {
		const w = world({ [paths.copies]: shopCopies(), [paths.rules]: rules() });
		await w.scaler.scaleTick();
		w.io.files[paths.rules] = '{"every": 1}';
		await w.scaler.scaleTick();
		await w.scaler.scaleTick();
		expect(w.logs.filter((text) => text.startsWith('The layout scaling block is unreadable'))).toHaveLength(1);
		expect(w.state().parts.shop).toMatchObject({ mode: 'off', min: 2, max: 2 });
		const never = world();
		await never.scaler.scaleTick();
		expect(never.logs).toEqual([]);
	});

	it('keeps 7 days of activity files', async () => {
		const old = new Date(NOON - (ACTIVITY_DAYS + 1) * 24 * 60 * MIN).toISOString().slice(0, 10);
		const recent = new Date(NOON - 24 * 60 * MIN).toISOString().slice(0, 10);
		const w = world({
			[paths.copies]: shopCopies(),
			[paths.rules]: rules(),
			[`/s/out/activity-${old}.jsonl`]: '',
			[`/s/out/activity-${recent}.jsonl`]: '',
			'/s/out/notes.txt': '',
		});
		await w.scaler.scaleTick();
		expect(
			Object.keys(w.io.files)
				.filter((path) => path.startsWith('/s/out/'))
				.sort(),
		).toEqual([
			`/s/out/activity-${recent}.jsonl`,
			// Today's: the API, below its minimum in watch mode, would get a copy.
			'/s/out/activity-2026-12-16.jsonl',
			'/s/out/notes.txt',
			'/s/out/state.json',
		]);
	});

	it('forgets alerts after an hour', async () => {
		const w = world({ [paths.copies]: shopCopies() });
		w.failing.add('10.0.0.2');
		await tick(w, 3);
		expect(w.state().alerts).toHaveLength(1);
		w.answer('done');
		w.failing.clear();
		w.clock.now += 61 * MIN;
		await tick(w);
		expect(w.state().alerts).toEqual([]);
	});
});

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { JOB_QUEUES_COUNTED, watchVerdict } from '@saha-textile/release-console-contracts';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetLogs } from './layout-github.js';
import { MINUTE_MS, MoveWatch, PAUSED_SECONDS, WATCH_TICK_MS } from './move-watch.js';
import { addJobs, envKey, jobsSince, movesNow, watchOf } from './move-watch-store.js';
import { ConsoleStore } from '../store/console-store.js';
import { rowsOf } from '../store/whole.fixture.js';

import type { LayoutHttp } from './layout-github.js';
import type { LayoutsService } from './layouts.service.js';
import type { AgentRegistry } from '../agents/agent-registry.js';
import type { KeySourceService } from '../keys/key-source.js';
import type { PushEvents } from '../push/push-events.js';

const SWITCHED = Date.parse('2026-12-07T05:06:00Z');
const MIN = MINUTE_MS;
const env = (name: string, label: string, cloudId: string | null, domains: string[] = []) => ({
	name,
	label,
	cloudId,
	domains,
	branch: '',
	keyIds: [],
});
const PROJECT = {
	id: 'saha-textile',
	repositories: [
		{
			id: 'saha-textile',
			environments: [
				env('local', 'Local', null),
				env('staging', 'Staging', 'do', ['staging.sahatextile.com', 'api-staging.sahatextile.com']),
				env('qa', 'QA', 'do'),
				env('production', 'Production', 'do', ['sahatextile.com']),
			],
		},
	],
};
const STAGING = 'saha-textile/saha-textile/staging';

type Steps = Record<string, [string, string | null, string | null]>;
/** A move run with its job's stage steps: name → [status, conclusion, started_at]. */
function runWith(
	id: number,
	part: string,
	stages: Steps,
	putBack?: [string, string | null, string | null],
	status = 'in_progress',
) {
	return {
		run: {
			id,
			display_title: `Move staging · ${part} · staging`,
			status,
			conclusion: null as string | null,
			html_url: `u${id}`,
			created_at: '2026-12-07T05:00:00Z',
		},
		steps: [
			...Object.entries(stages).map(([name, [status, conclusion, started_at]]) => ({
				name: `Move · ${name}`,
				status,
				conclusion,
				started_at,
			})),
			...(putBack
				? [{ name: 'Move · Put back', status: putBack[0], conclusion: putBack[1], started_at: putBack[2] }]
				: []),
		],
	};
}
const done = (at: string): [string, string, string] => ['completed', 'success', at];
const BEFORE_WATCH: Steps = {
	Check: done('2026-12-07T05:02:00Z'),
	'Back up': done('2026-12-07T05:03:00Z'),
	Copy: done('2026-12-07T05:04:00Z'),
	Verify: done('2026-12-07T05:05:00Z'),
	Switch: ['in_progress', null, '2026-12-07T05:05:30Z'],
	Watch: ['queued', null, null],
	Keep: ['queued', null, null],
};
const WATCHING: Steps = {
	...BEFORE_WATCH,
	Switch: done('2026-12-07T05:05:30Z'),
	Watch: ['in_progress', null, '2026-12-07T05:06:00Z'],
};

interface World {
	runs: ReturnType<typeof runWith>[];
	cancel?: number;
	jobs?: { status: number; body?: unknown };
	paused?: number;
	noKey?: boolean;
	contextFails?: boolean;
	requests?: [number, number | null, number, number][];
	slow?: Record<string, [number, number][]>;
}

function setup(w: World) {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-move-watch-'));
	const store = new ConsoleStore();
	vi.spyOn(store, 'read').mockReturnValue({ projects: [PROJECT] } as never);
	const answer = (status: number, body: unknown = null) => ({ status, headers: new Headers(), body });
	const http: LayoutHttp = {
		get: vi.fn(async (url: string) => {
			if (url.includes('deploy.yml/runs')) return answer(200, { workflow_runs: w.runs.map((r) => r.run) });
			const id = Number(/\/runs\/(\d+)\/jobs/.exec(url)?.[1]);
			const r = w.runs.find((x) => x.run.id === id);
			return answer(200, {
				jobs: r ? [{ id: id * 10, name: 'Deploy to staging', status: 'in_progress', steps: r.steps }] : [],
			});
		}),
		send: vi.fn(),
		log: vi.fn(async () => null),
		post: vi.fn(async () => w.cancel ?? 202),
	};
	const layouts = {
		http,
		context: vi.fn(async (_p: string, _r: string, name: string) => {
			if (w.contextFails) throw new Error('not connected');
			return { repository: 'o/r', target: name, key: 'k', label: name === 'staging' ? 'Staging' : 'Production' };
		}),
	};
	const agents = {
		requests: vi.fn(() => ({ series: w.requests ?? [] })),
		view: vi.fn(() => ({ everyMs: 2000, agents: Object.keys(w.slow ?? {}).map((server) => ({ server })) })),
		history: vi.fn((_e: string, server: string) => [
			{ source: 'server', name: 'slow_rate', points: w.slow?.[server] ?? [] },
		]),
	};
	const keys = {
		get: vi.fn((name: string) => (w.noKey ? null : name === 'CONSOLE_OPS_TOKEN_STAGING' ? 'ops-key' : null)),
	};
	const events = { note: vi.fn(() => true), flush: vi.fn(async () => undefined) };
	const calls: string[] = [];
	const watch = new MoveWatch(
		layouts as unknown as LayoutsService,
		agents as unknown as AgentRegistry,
		keys as unknown as KeySourceService,
		events as unknown as PushEvents,
		store,
	);
	watch.http = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${String(init.body)}` : ''}`);
		if (url.endsWith('/ops/jobs')) {
			const j = w.jobs ?? { status: 404 };
			return new Response(JSON.stringify(j.body ?? null), { status: j.status });
		}
		return new Response(JSON.stringify({ pausedUntil: null, secondsLeft: 0 }), { status: w.paused ?? 200 });
	}) as typeof fetch;
	return { store, watch, http, layouts, agents, events, calls };
}
const MEDIA = 'saha-textile-media';
const DOCUMENTS = 'saha-textile-documents';
/** One reading of the shop's queues: media as given, documents idle (or as given). */
const reading = (
	ts: number,
	waiting: number,
	failed: number,
	completed: number,
	documents: { failed: number; completed: number } = { failed: 0, completed: 0 },
) => ({
	ts,
	queues: [
		{ queue: MEDIA, waiting, failed, completed },
		{ queue: DOCUMENTS, waiting: 0, ...documents },
	],
});

/** Readings of a young media queue (nothing aged out yet): enough to prove a worse failure share. */
const YOUNG = [reading(SWITCHED - 60 * MIN, 4, 0, 0), reading(SWITCHED, 4, 0, 50)];
const at = (min: number) => new Date(SWITCHED + min * MIN).toISOString();

describe('the move watch (round-7 brief part C)', () => {
	beforeEach(() => {
		forgetLogs();
		movesNow.clear();
	});
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('reads the shop’s queues each minute, only where it has the operations key and an API host', async () => {
		const { watch, store, calls } = setup({
			runs: [],
			jobs: {
				status: 200,
				body: {
					at: 'x',
					queues: [{ queue: MEDIA, waiting: 3, active: 0, delayed: 0, failed: 1, completed: 9 }],
				},
			},
		});
		await watch.tick(SWITCHED);
		expect(calls).toEqual(['GET https://api-staging.sahatextile.com/ops/jobs']);
		expect(jobsSince(store.db(), STAGING, 0)).toEqual([
			{ ts: SWITCHED, queues: [{ queue: MEDIA, waiting: 3, failed: 1, completed: 9 }] },
		]);
		// Within the minute: not again; environments with no move are looked at every 5 minutes.
		await watch.tick(SWITCHED + WATCH_TICK_MS);
		expect(calls).toHaveLength(1);
		// Readings older than 3 hours are let go.
		addJobs(store.db(), STAGING, { ts: SWITCHED + 4 * 3_600_000, queues: [] });
		expect(jobsSince(store.db(), STAGING, 0).map((j) => j.ts)).toEqual([SWITCHED + 4 * 3_600_000]);
		// A first reading whose step is taken back takes its tables along; the next one makes them again.
		const fresh = setup({ runs: [] }).store;
		const first = { ts: SWITCHED, queues: [] };
		expect(() =>
			fresh.step(() => {
				addJobs(fresh.db(), STAGING, first);
				throw new Error('taken back');
			}),
		).toThrow('taken back');
		addJobs(fresh.db(), STAGING, first);
		expect(jobsSince(fresh.db(), STAGING, 0)).toEqual([first]);
		for (const j of [{ status: 503 }, { status: 200, body: { nope: 1 } }]) {
			const other = setup({ runs: [], jobs: j });
			await other.watch.tick(SWITCHED);
			expect(jobsSince(other.store.db(), STAGING, 0)).toEqual([]);
		}
		const keyless = setup({ runs: [], noKey: true });
		await keyless.watch.tick(SWITCHED);
		expect(keyless.calls).toEqual([]);
		// A shop API that does not answer at all.
		const down = setup({ runs: [] });
		down.watch.http = vi.fn(async () => {
			throw new Error('offline');
		}) as typeof fetch;
		await down.watch.tick(SWITCHED);
		expect(jobsSince(down.store.db(), STAGING, 0)).toEqual([]);
		// A 200 that is not JSON keeps nothing.
		const garbled = setup({ runs: [] });
		garbled.watch.http = vi.fn(async () => new Response('<html>', { status: 200 })) as typeof fetch;
		await garbled.watch.tick(SWITCHED);
		expect(jobsSince(garbled.store.db(), STAGING, 0)).toEqual([]);
		// Its timer looks every 15 seconds, from the module's start to its end.
		vi.useFakeTimers();
		const timed = setup({ runs: [] });
		const tick = vi.spyOn(timed.watch, 'tick').mockResolvedValue(undefined);
		timed.watch.onModuleInit();
		vi.advanceTimersByTime(WATCH_TICK_MS);
		expect(tick).toHaveBeenCalledTimes(1);
		timed.watch.onModuleDestroy();
		timed.watch.onModuleDestroy();
		vi.advanceTimersByTime(WATCH_TICK_MS);
		expect(tick).toHaveBeenCalledTimes(1);
	});

	it('never lets a failure escape a look: it is logged, and the next look tries again (review R6 A10)', async () => {
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const broken = setup({ runs: [] });
		vi.spyOn(broken.store, 'read').mockImplementation(() => {
			throw new Error('disk gone');
		});
		await expect(broken.watch.tick(SWITCHED)).resolves.toBeUndefined();
		expect(warn).toHaveBeenLastCalledWith('The move watch’s look failed: disk gone'.replace('’', "'"));
		// A reading that cannot be kept, and a look that throws something that is not an Error.
		const full = setup({ runs: [], jobs: { status: 200, body: { at: 'x', queues: [] } } });
		vi.spyOn(full.store, 'db').mockImplementationOnce(() => {
			throw new Error('database locked');
		});
		full.layouts.context.mockRejectedValueOnce('no answer');
		await full.watch.tick(SWITCHED);
		expect(warn).toHaveBeenCalledWith("The move watch's look failed: database locked");
		expect(warn).toHaveBeenCalledWith("The move watch's look failed: no answer");
	});

	it('shows the admin’s banner exactly while Redis’s jobs are paused, refreshed before it ends (review R6 B1)', async () => {
		const PUT = `PUT https://api-staging.sahatextile.com/ops/jobs-paused {"seconds":${PAUSED_SECONDS}}`;
		const DELETE = 'DELETE https://api-staging.sahatextile.com/ops/jobs-paused';
		const banner = (c: string[]) => c.filter((x) => x.includes('jobs-paused'));
		// Verify done, the switch not begun: jobs still run, so no banner.
		const w: World = { runs: [runWith(7, 'redis', { ...BEFORE_WATCH, Switch: ['queued', null, null] })] };
		const { watch, calls } = setup(w);
		await watch.tick(SWITCHED);
		expect(banner(calls)).toEqual([]);
		expect(movesNow.has(STAGING)).toBe(true);
		// The Switch step begins: up at once.
		w.runs = [runWith(7, 'redis', BEFORE_WATCH)];
		await watch.tick(SWITCHED + WATCH_TICK_MS);
		expect(banner(calls)).toEqual([PUT]);
		// Still switching: not asked again while over a minute remains, then put up again before it ends.
		await watch.tick(SWITCHED + 2 * WATCH_TICK_MS);
		expect(banner(calls)).toHaveLength(1);
		await watch.tick(SWITCHED + WATCH_TICK_MS + 61_000);
		expect(banner(calls)).toEqual([PUT, PUT]);
		// The switch ended: down.
		w.runs = [runWith(7, 'redis', WATCHING)];
		await watch.tick(SWITCHED + 2 * MIN);
		expect(banner(calls).at(-1)).toBe(DELETE);
		// Going back after the switch: up again while the Put back step runs.
		w.runs = [
			runWith(7, 'redis', { ...WATCHING, Watch: ['completed', 'cancelled', at(0)] }, [
				'in_progress',
				null,
				at(13),
			]),
		];
		await watch.tick(SWITCHED + 13 * MIN);
		expect(banner(calls).at(-1)).toBe(PUT);
		// The run has ended: the banner comes down, and the watch lets go.
		w.runs = [
			{ ...runWith(7, 'redis', WATCHING), run: { ...runWith(7, 'redis', WATCHING).run, status: 'completed' } },
		];
		await watch.tick(SWITCHED + 13 * MIN + WATCH_TICK_MS);
		expect(banner(calls).at(-1)).toBe(DELETE);
		expect(movesNow.has(STAGING)).toBe(false);
		// A Put back before the switch only removes the new copy: jobs never paused, so no banner.
		const early = setup({
			runs: [
				runWith(
					8,
					'redis',
					{
						...BEFORE_WATCH,
						Switch: ['completed', 'skipped', null],
						Verify: ['completed', 'cancelled', at(-1)],
					},
					['in_progress', null, at(0)],
				),
			],
		});
		await early.watch.tick(SWITCHED);
		expect(banner(early.calls)).toEqual([]);
		// Not Redis: no banner.
		const mongo = setup({ runs: [runWith(5, 'mongo', BEFORE_WATCH)] });
		await mongo.watch.tick(SWITCHED);
		expect(banner(mongo.calls)).toEqual([]);
	});

	it('tries a banner the shop refused again on the next look, noting it once; one past its time is not taken down', async () => {
		const w: World = { runs: [runWith(9, 'redis', BEFORE_WATCH)], paused: 500 };
		const { watch, calls, store } = setup(w);
		const banner = () => calls.filter((x) => x.includes('jobs-paused'));
		await watch.tick(SWITCHED);
		await watch.tick(SWITCHED + WATCH_TICK_MS);
		expect(banner()).toHaveLength(2);
		const noted = () => store.auditEntries(null, 20).filter((a) => a.action === 'layout-move-banner');
		expect(noted()).toHaveLength(1);
		expect(noted()[0]?.detail).toContain('could not be put up: api-staging.sahatextile.com answered 500');
		// Up at last; then the jobs run again but the shop cannot be told: noted once, asked again.
		w.paused = 200;
		await watch.tick(SWITCHED + 2 * WATCH_TICK_MS);
		w.paused = 500;
		w.runs = [runWith(9, 'redis', WATCHING)];
		await watch.tick(SWITCHED + 3 * WATCH_TICK_MS);
		await watch.tick(SWITCHED + 4 * WATCH_TICK_MS);
		expect(banner().filter((c) => c.startsWith('DELETE'))).toHaveLength(2);
		expect(noted()[0]?.detail).toContain('could not be taken down');
		expect(noted()).toHaveLength(2);
		// Past its until time it has ended by itself: not asked again.
		await watch.tick(SWITCHED + 2 * WATCH_TICK_MS + (PAUSED_SECONDS + 1) * 1000);
		expect(banner().filter((c) => c.startsWith('DELETE'))).toHaveLength(2);
	});

	it('sets the four lines each minute against the hour before the switch, the same or higher (C-D1)', async () => {
		const w: World = {
			runs: [runWith(7, 'mongo', WATCHING)],
			// Requests: 0.05% errors the hour before, 0.04% since.
			requests: [
				[SWITCHED - 30 * MIN, 100, 0.0005, 2000],
				[SWITCHED + 5 * MIN, 100, 0.0004, 2000],
			],
			// MongoDB's slow queries: 6 in the hour before (a point each 30 seconds), 2 in the 12 minutes since.
			slow: {
				'db-1': [
					...Array.from(
						{ length: 120 },
						(_, i) => [SWITCHED - 60 * MIN + i * 30_000, 1 / 600] as [number, number],
					),
					...Array.from({ length: 24 }, (_, i) => [SWITCHED + i * 30_000, 1 / 360] as [number, number]),
				],
				'web-1': [],
			},
		};
		const { watch, store } = setup(w);
		const db = store.db();
		addJobs(db, STAGING, reading(SWITCHED - 60 * MIN, 4, 0, 100));
		addJobs(db, STAGING, reading(SWITCHED - 30 * MIN, 4, 1, 309));
		addJobs(db, STAGING, reading(SWITCHED, 4, 2, 518));
		addJobs(db, STAGING, reading(SWITCHED + 12 * MIN, 3, 2, 614));
		const now = SWITCHED + 12 * MIN;
		await watch.tick(now);
		const kept = watchOf(db, 7);
		expect(kept).toMatchObject({ runId: 7, since: '2026-12-07T05:06:00Z', done: 12, left: 18, worse: null });
		expect(kept?.lines.map((l) => [l.name, l.since, l.before, l.verdict, l.few])).toEqual([
			['Errors (5xx)', '0.04%', '0.05%', 'same', false],
			['Slow queries (over 100 ms)', '2', '3 per half hour', 'same', false],
			['Job failures', '0 of 96', '1 of 210 per half hour', 'same', false],
			['Jobs waiting', '3', '4 on average', 'same', false],
		]);
		expect(kept?.lines[0]?.hover).toBe('Judged once at least 200 requests came in since the switch.');
		// Once a minute: a look within it changes nothing.
		await watch.tick(now + WATCH_TICK_MS);
		expect(watchOf(db, 7)?.readAt).toBe(kept?.readAt);
		// A minute later, with more waiting: higher (under its floor).
		addJobs(db, STAGING, reading(now + MIN, 41, 2, 614));
		await watch.tick(now + MIN + 1);
		expect(watchOf(db, 7)?.lines[3]).toMatchObject({ since: '41', before: '4 on average', verdict: 'higher' });
	});

	it('says — where a line has no figures yet, and judges nothing there', async () => {
		const { watch, store } = setup({ runs: [runWith(7, 'search', WATCHING)], slow: { 'db-1': [] } });
		await watch.tick(SWITCHED + 3 * MIN);
		expect(watchOf(store.db(), 7)?.lines.map((l) => [l.since, l.before, l.verdict])).toEqual([
			['—', '—', 'none'],
			['—', '—', 'none'],
			['—', '—', 'none'],
			['—', '—', 'none'],
		]);
		// Readings of the hour before only, and requests with none answered: still nothing to compare.
		const w = setup({ runs: [runWith(8, 'search', WATCHING)], requests: [[SWITCHED - MIN, null, 0, 0]] });
		addJobs(w.store.db(), STAGING, reading(SWITCHED - 2 * MIN, 0, 0, 0));
		addJobs(w.store.db(), STAGING, {
			ts: SWITCHED - MIN,
			queues: [{ queue: 'saha-textile-search', waiting: 0, failed: 0, completed: 0 }],
		});
		await w.watch.tick(SWITCHED + 3 * MIN);
		expect(watchOf(w.store.db(), 8)?.lines.map((l) => [l.since, l.before])).toEqual([
			['—', '—'],
			['—', '—'],
			['—', '0 of 0 per half hour'],
			['—', '0 on average'],
		]);
	});

	it('puts a worse move back on its own, records it and pushes “Staging · move put back” (C-D2)', async () => {
		const w: World = { runs: [runWith(7, 'redis', WATCHING)] };
		const { watch, store, http, events } = setup(w);
		const db = store.db();
		for (const r of YOUNG) addJobs(db, STAGING, r);
		addJobs(db, STAGING, reading(SWITCHED + 13 * MIN, 41, 7, 73));
		const now = SWITCHED + 13 * MIN;
		await watch.tick(now);
		const kept = watchOf(db, 7);
		expect(kept?.lines[2]).toMatchObject({ since: '7 of 30', before: '0 of 25 per half hour', verdict: 'worse' });
		expect(kept).toMatchObject({ worse: 'job failures up', putBackAt: new Date(now).toISOString() });
		expect(vi.mocked(http.post)).toHaveBeenCalledWith(
			'https://api.github.com/repos/o/r/actions/runs/7/cancel',
			'k',
		);
		expect(store.auditEntries(null, 5).map((a) => a.detail)).toContain(
			'Staging · redis · the watch found job failures up: put back on its old server (Undo move) · run 7',
		);
		expect(events.note).toHaveBeenCalledWith(
			{
				id: 'move-put-back-7',
				kind: 'move-put-back',
				where: 'Staging',
				body: 'A data move was put back on its own: the watch after its switch found the shop worse than the hour before.',
				named: 'redis goes back to its old server: job failures up since the switch.',
				url: '/p/saha-textile/r/saha-textile/layout',
			},
			now,
		);
		expect(events.flush).toHaveBeenCalledWith(now);
		// Once put back, it is never asked again.
		await watch.tick(now + 2 * MIN);
		expect(vi.mocked(http.post)).toHaveBeenCalledTimes(1);
		// A push already sent is not flushed again; one that cannot be sent now goes with the events' own minute.
		const later = setup({ runs: [runWith(9, 'redis', WATCHING)] });
		later.events.note.mockReturnValueOnce(false);
		for (const r of [...YOUNG, reading(now, 41, 7, 73)]) addJobs(later.store.db(), STAGING, r);
		await later.watch.tick(now);
		expect(later.events.flush).not.toHaveBeenCalled();
		const offline = setup({ runs: [runWith(10, 'redis', WATCHING)] });
		offline.events.flush.mockRejectedValueOnce(new Error('offline'));
		for (const r of [...YOUNG, reading(now, 41, 7, 73)]) addJobs(offline.store.db(), STAGING, r);
		await offline.watch.tick(now);
		expect(watchOf(offline.store.db(), 10)?.worse).toBe('job failures up');
		// A run that could not be stopped: recorded, and tried again the next minute.
		const stuck = setup({ runs: [runWith(8, 'redis', WATCHING)], cancel: 500 });
		for (const r of [...YOUNG, reading(now, 41, 7, 73)]) addJobs(stuck.store.db(), STAGING, r);
		await stuck.watch.tick(now);
		expect(watchOf(stuck.store.db(), 8)?.worse).toBeNull();
		expect(stuck.store.auditEntries(null, 1)[0]?.detail).toMatch(
			/job failures up, but the run could not be stopped, so it is tried again in a minute: GitHub answered 500 when asked to stop the move\./,
		);
	});

	it('keeps the reading, its line and its push together, or nothing of them', async () => {
		const now = SWITCHED + 13 * MIN;
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const worse = (cancel: number, minute: number) => () => {
			warn.mockClear();
			const { watch, store, events } = setup({ runs: [runWith(7, 'redis', WATCHING)], cancel });
			for (const r of [...YOUNG, reading(now, 41, 7, 73)]) addJobs(store.db(), STAGING, r);
			// The push is written in the same step (PushEvents.note); here it is one more row.
			events.note.mockImplementation(() => {
				store.audit(null, 'told', '');
				return true;
			});
			const run = async () => {
				await watch.tick(SWITCHED + minute * MIN);
				const [said] = warn.mock.calls;
				// A look never throws: what it logged is what stopped it, and then nothing is sent.
				if (said) expect(events.flush).not.toHaveBeenCalled();
				if (said) throw new Error(String(said[0]).replace("The move watch's look failed: ", ''));
			};
			return { store, run };
		};
		expect(await rowsOf(worse(202, 13))).toBeGreaterThan(2);
		// The run could not be stopped, it had just ended, and the watch's last minute.
		expect(await rowsOf(worse(500, 13))).toBeGreaterThan(1);
		expect(await rowsOf(worse(409, 13))).toBeGreaterThan(2);
		expect(await rowsOf(worse(202, 29))).toBeGreaterThan(2);
	});

	it('looks at environments with no move every 5 minutes, and lets a GitHub that does not answer go', async () => {
		const w: World = { runs: [], contextFails: true };
		const { watch, layouts } = setup(w);
		vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		await watch.tick(SWITCHED);
		expect(layouts.context).toHaveBeenCalledTimes(2);
		await watch.tick(SWITCHED + MIN);
		expect(layouts.context).toHaveBeenCalledTimes(2);
		await watch.tick(SWITCHED + 5 * MIN);
		expect(layouts.context).toHaveBeenCalledTimes(4);
		// One look at a time.
		const slow = watch.tick(SWITCHED + 20 * MIN);
		await watch.tick(SWITCHED + 20 * MIN);
		await slow;
		expect(layouts.context).toHaveBeenCalledTimes(6);
		// A move not yet in its watch, or a watch with no start time: nothing to judge.
		const early = setup({ runs: [runWith(7, 'mongo', BEFORE_WATCH)] });
		await early.watch.tick(SWITCHED);
		expect(watchOf(early.store.db(), 7)).toBeNull();
		const odd = setup({ runs: [runWith(7, 'mongo', { ...WATCHING, Watch: ['in_progress', null, null] })] });
		await odd.watch.tick(SWITCHED);
		expect(watchOf(odd.store.db(), 7)).toBeNull();
		expect(envKey('p', 'r', 'e')).toBe('p/r/e');
	});
});

describe('the move watch after review R6', () => {
	beforeEach(() => {
		forgetLogs();
		movesNow.clear();
	});
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
		vi.restoreAllMocks();
	});
	const worseRun = (id: number, stages: Steps, putBack?: [string, string | null, string | null], status?: string) => {
		const w: World = { runs: [runWith(id, 'redis', stages, putBack, status)] };
		const t = setup(w);
		for (const r of [...YOUNG, reading(SWITCHED + 13 * MIN, 41, 7, 73), reading(SWITCHED + 29.5 * MIN, 41, 9, 80)])
			addJobs(t.store.db(), STAGING, r);
		return { ...t, w };
	};

	it('A1, A7: never stops a move once Keep or Put back has begun, nor after its 30 minutes', async () => {
		const keeping = worseRun(1, { ...WATCHING, Watch: done(at(0)), Keep: ['in_progress', null, at(30)] });
		await keeping.watch.tick(SWITCHED + 13 * MIN);
		expect(vi.mocked(keeping.http.post)).not.toHaveBeenCalled();
		expect(watchOf(keeping.store.db(), 1)).toBeNull();
		// GitHub still shows Watch under way, but Keep has begun (its steps lag): no stop.
		const lagging = worseRun(2, { ...WATCHING, Keep: ['in_progress', null, at(30)] });
		await lagging.watch.tick(SWITCHED + 13 * MIN);
		expect(vi.mocked(lagging.http.post)).not.toHaveBeenCalled();
		// A put back under way is never stopped again.
		const back = worseRun(3, WATCHING, ['in_progress', null, at(13)]);
		await back.watch.tick(SWITCHED + 13 * MIN);
		expect(vi.mocked(back.http.post)).not.toHaveBeenCalled();
		// The watch is over at 30 minutes, whatever GitHub still shows.
		const over = worseRun(4, WATCHING);
		await over.watch.tick(SWITCHED + 30 * MIN);
		expect(vi.mocked(over.http.post)).not.toHaveBeenCalled();
		expect(watchOf(over.store.db(), 4)).toBeNull();
	});

	it('A1, A10: a worse line in the watch’s last minute, or as the run ends, is recorded and pushed, never a stop', async () => {
		const last = worseRun(5, WATCHING);
		const now = SWITCHED + 29.5 * MIN;
		await last.watch.tick(now);
		expect(vi.mocked(last.http.post)).not.toHaveBeenCalled();
		expect(watchOf(last.store.db(), 5)).toMatchObject({ worse: null, putBackAt: null });
		expect(last.events.note).toHaveBeenCalledWith(
			{
				id: 'move-watch-late-5',
				kind: 'move-watch-late',
				where: 'Staging',
				body: 'A data move was kept just as its watch found the shop worse than the hour before: check it, and use Undo move if needed.',
				named: 'redis: job failures up as the move was kept. Undo move puts it back on its old server.',
				url: '/p/saha-textile/r/saha-textile/layout',
			},
			now,
		);
		expect(last.store.auditEntries(null, 1)[0]).toMatchObject({ action: 'layout-move-watch-late' });
		// GitHub answers 409: the run had just ended.
		const ended = worseRun(6, WATCHING);
		ended.w.runs[0] = { ...ended.w.runs[0], run: { ...ended.w.runs[0]?.run } } as never;
		vi.mocked(ended.http.post).mockResolvedValueOnce(409);
		await ended.watch.tick(SWITCHED + 13 * MIN);
		expect(ended.events.note).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'move-watch-late-6' }),
			SWITCHED + 13 * MIN,
		);
		expect(watchOf(ended.store.db(), 6)?.worse).toBeNull();
	});

	it('A6: a newer move run waiting behind it never hides the move under way', async () => {
		const w: World = {
			runs: [runWith(12, 'mongo', BEFORE_WATCH, undefined, 'waiting'), runWith(11, 'redis', WATCHING)],
		};
		const t = setup(w);
		for (const r of [...YOUNG, reading(SWITCHED + 13 * MIN, 41, 7, 73)]) addJobs(t.store.db(), STAGING, r);
		await t.watch.tick(SWITCHED + 13 * MIN);
		expect(vi.mocked(t.http.post)).toHaveBeenCalledWith(
			'https://api.github.com/repos/o/r/actions/runs/11/cancel',
			'k',
		);
		expect(watchOf(t.store.db(), 11)?.worse).toBe('job failures up');
	});

	it('A2: a Put back step that failed is pushed once, with the run to read', async () => {
		const failed = setup({
			runs: [
				runWith(
					13,
					'redis',
					{ ...WATCHING, Watch: ['completed', 'cancelled', at(0)] },
					['completed', 'failure', at(13)],
					'completed',
				),
			],
		});
		await failed.watch.tick(SWITCHED + 14 * MIN);
		expect(failed.events.note).toHaveBeenCalledWith(
			{
				id: 'move-put-back-failed-13',
				kind: 'move-put-back-failed',
				where: 'Staging',
				body: 'A data move’s Put back step failed: the part may still run on its new server. Its run says what to check.',
				named: 'redis: the Put back step failed; it may still run on its new server. Its run says what to check.',
				url: '/p/saha-textile/r/saha-textile/layout',
			},
			SWITCHED + 14 * MIN,
		);
		expect(failed.events.flush).toHaveBeenCalledOnce();
		// Noted before: nothing new is sent.
		const told = setup({
			runs: [runWith(16, 'redis', WATCHING, ['completed', 'failure', at(13)], 'completed')],
		});
		told.events.note.mockReturnValue(false);
		await told.watch.tick(SWITCHED + 14 * MIN);
		expect(told.events.note).toHaveBeenCalledOnce();
		expect(told.events.flush).not.toHaveBeenCalled();
		// A day later it is history, never news.
		const old = setup({
			runs: [runWith(14, 'redis', WATCHING, ['completed', 'failure', at(13)], 'completed')],
		});
		await old.watch.tick(Date.parse('2026-12-09T05:00:00Z'));
		expect(old.events.note).not.toHaveBeenCalled();
	});

	it('A3: two servers running mongo during the move count the hour before once, not half', async () => {
		// 40 slow queries in the hour before, split over db-1 (30) and db-2 (10): 20 a half hour. 20 in the 12 minutes
		// since is the same, not worse (counted as one series, the hour read as 10 a half hour and 20 was worse).
		const points = (n: number, from: number, each: number) =>
			Array.from({ length: n }, (_, i) => [from + i * 30_000, each / 30] as [number, number]);
		const t = setup({
			runs: [runWith(15, 'mongo', WATCHING)],
			slow: {
				'db-1': [...points(120, SWITCHED - 60 * MIN, 0.25), ...points(24, SWITCHED, 0.5)],
				'db-2': [...points(120, SWITCHED - 60 * MIN, 1 / 12), ...points(24, SWITCHED, 1 / 3)],
			},
		});
		await t.watch.tick(SWITCHED + 12 * MIN);
		expect(watchOf(t.store.db(), 15)?.lines[1]).toMatchObject({
			since: '20',
			before: '20 per half hour',
			verdict: 'same',
		});
		expect(vi.mocked(t.http.post)).not.toHaveBeenCalled();
	});

	it('A4: counts that cover the last day can hide completions, so they read “higher”, never an unproven “worse”', async () => {
		// Media has run a day: as 15 jobs finish, as many of yesterday's age out, so its completed count barely moves.
		// 5 failed of the 20 the readings show reads 25% against 0%: unproven (up to 1,990 could have finished), higher.
		const t = setup({ runs: [runWith(16, 'redis', WATCHING)] });
		addJobs(t.store.db(), STAGING, reading(SWITCHED - 60 * MIN, 4, 0, 1975));
		addJobs(t.store.db(), STAGING, reading(SWITCHED, 4, 0, 1975));
		addJobs(t.store.db(), STAGING, reading(SWITCHED + 13 * MIN, 4, 5, 1990));
		await t.watch.tick(SWITCHED + 13 * MIN);
		expect(watchOf(t.store.db(), 16)?.lines[2]).toMatchObject({ since: '5 of 20', verdict: 'higher' });
		expect(vi.mocked(t.http.post)).not.toHaveBeenCalled();
		// Failed jobs kept a week before the switch can hide failures in the hour before: not proven either.
		const week = setup({ runs: [runWith(17, 'redis', WATCHING)] });
		addJobs(week.store.db(), STAGING, reading(SWITCHED - 60 * MIN, 4, 40, 0));
		addJobs(week.store.db(), STAGING, reading(SWITCHED, 4, 40, 50));
		addJobs(week.store.db(), STAGING, reading(SWITCHED + 13 * MIN, 4, 47, 73));
		await week.watch.tick(SWITCHED + 13 * MIN);
		expect(watchOf(week.store.db(), 17)?.lines[2]).toMatchObject({ since: '7 of 30', verdict: 'higher' });
		// No job at all the hour before: nothing to be twice of, so not proven.
		const quiet = setup({ runs: [runWith(18, 'redis', WATCHING)] });
		addJobs(quiet.store.db(), STAGING, reading(SWITCHED - 60 * MIN, 4, 0, 0));
		addJobs(quiet.store.db(), STAGING, reading(SWITCHED, 4, 0, 0));
		addJobs(quiet.store.db(), STAGING, reading(SWITCHED + 13 * MIN, 4, 7, 23));
		await quiet.watch.tick(SWITCHED + 13 * MIN);
		expect(watchOf(quiet.store.db(), 18)?.lines[2]).toMatchObject({ since: '7 of 30', verdict: 'higher' });
	});

	it('A5 (owner, msg 68): too few requests or jobs since the switch are shown, never judged', async () => {
		const errors = (requests: number) =>
			setup({
				runs: [runWith(19, 'mongo', WATCHING)],
				// The hour before: 0.1% of 2,000 a minute; since: 10% of the given requests.
				requests: [
					[SWITCHED - 30 * MIN, 100, 0.001, 2000],
					[SWITCHED + 5 * MIN, 100, 0.1, requests * 2],
				],
			});
		const few = errors(199);
		await few.watch.tick(SWITCHED + 6 * MIN);
		expect(watchOf(few.store.db(), 19)?.lines[0]).toMatchObject({
			since: '10.00%',
			verdict: 'none',
			few: true,
			hover: 'Too few to judge: 199 requests since the switch, at least 200 needed.',
		});
		expect(vi.mocked(few.http.post)).not.toHaveBeenCalled();
		const enough = errors(200);
		await enough.watch.tick(SWITCHED + 6 * MIN);
		expect(watchOf(enough.store.db(), 19)?.lines[0]).toMatchObject({ verdict: 'worse', few: false });
		expect(vi.mocked(enough.http.post)).toHaveBeenCalled();
		// Job failures: 19 finished since the switch, then 20.
		const jobs = (finished: number) => {
			const t = setup({ runs: [runWith(20, 'redis', WATCHING)] });
			for (const r of [...YOUNG, reading(SWITCHED + 13 * MIN, 4, 7, 50 + finished - 7)])
				addJobs(t.store.db(), STAGING, r);
			return t;
		};
		const fewJobs = jobs(19);
		await fewJobs.watch.tick(SWITCHED + 13 * MIN);
		expect(watchOf(fewJobs.store.db(), 20)?.lines[2]).toMatchObject({
			since: '7 of 19',
			verdict: 'none',
			few: true,
			hover: 'Too few to judge: 19 finished jobs since the switch, at least 20 needed. Counted from media; documents left out: its finished jobs are not kept long enough to count.',
		});
		const enoughJobs = jobs(20);
		await enoughJobs.watch.tick(SWITCHED + 13 * MIN);
		expect(watchOf(enoughJobs.store.db(), 20)?.lines[2]).toMatchObject({ since: '7 of 20', verdict: 'worse' });
	});

	it('A5: the 5xx of the switch’s own link restarts, in the first frame after the watch began, never make a busy shop worse', async () => {
		// A busy shop, 2,000 requests a minute, 0.1% errors the hour before. The first frame after the watch began (sent
		// in its first 30 seconds) still covers the end of the switch, when every server's link restarted: 20% errors.
		const busy = (second: number) =>
			setup({
				runs: [runWith(24, 'mongo', WATCHING)],
				requests: [
					[SWITCHED - 30 * MIN, 100, 0.001, 2000],
					[SWITCHED, 100, 0.2, 2000],
					[SWITCHED + 30_000, 100, second, 2000],
					[SWITCHED + MIN, 100, 0.001, 2000],
				],
			});
		const restarts = busy(0.001);
		await restarts.watch.tick(SWITCHED + MIN + 1000);
		expect(watchOf(restarts.store.db(), 24)?.lines[0]).toMatchObject({
			since: '0.10%',
			before: '0.10%',
			verdict: 'same',
			few: false,
		});
		expect(vi.mocked(restarts.http.post)).not.toHaveBeenCalled();
		// Errors after that first frame are the new server's own, and still read worse.
		const real = busy(0.2);
		await real.watch.tick(SWITCHED + MIN + 1000);
		expect(watchOf(real.store.db(), 24)?.lines[0]).toMatchObject({ since: '10.05%', verdict: 'worse' });
		expect(vi.mocked(real.http.post)).toHaveBeenCalled();
	});

	it('A10: the hour before ends where the switch began; a pair straddling the watch’s start is no one’s; waiting settles after Redis', async () => {
		// A search move whose Switch (the index rebuild) began at 04:56: the rebuild's degraded requests are not the
		// baseline, and the reading pair across the watch's start counts against neither side.
		const rebuild: Steps = { ...WATCHING, Switch: done('2026-12-07T04:56:00Z') };
		const t = setup({
			runs: [runWith(21, 'search', rebuild)],
			requests: [
				[SWITCHED - 30 * MIN, 100, 0.001, 2000],
				[SWITCHED - 5 * MIN, 100, 0.5, 2000],
				[SWITCHED + 5 * MIN, 100, 0.0015, 2000],
			],
		});
		addJobs(t.store.db(), STAGING, reading(SWITCHED - 60 * MIN, 4, 0, 0));
		addJobs(t.store.db(), STAGING, reading(SWITCHED - 20 * MIN, 4, 0, 40));
		addJobs(t.store.db(), STAGING, reading(SWITCHED - 2 * MIN, 4, 9, 40));
		addJobs(t.store.db(), STAGING, reading(SWITCHED + 1 * MIN, 4, 9, 41));
		addJobs(t.store.db(), STAGING, reading(SWITCHED + 13 * MIN, 9, 9, 71));
		await t.watch.tick(SWITCHED + 13 * MIN);
		const lines = watchOf(t.store.db(), 21)?.lines;
		expect(lines?.[0]).toMatchObject({ before: '0.10%', since: '0.15%', verdict: 'higher' });
		// 9 failures during the switch: in no window; since the watch began, 0 of 30.
		expect(lines?.[2]).toMatchObject({ since: '0 of 30' });
		expect(lines?.[3]).toMatchObject({ since: '9', hover: null });
		// After Redis's switch, jobs waiting are judged from 5 minutes on.
		const r = setup({ runs: [runWith(22, 'redis', WATCHING)] });
		addJobs(r.store.db(), STAGING, reading(SWITCHED - 30 * MIN, 4, 0, 0));
		addJobs(r.store.db(), STAGING, reading(SWITCHED + 2 * MIN, 300, 0, 0));
		await r.watch.tick(SWITCHED + 2 * MIN);
		expect(watchOf(r.store.db(), 22)?.lines[3]).toMatchObject({
			since: '—',
			verdict: 'none',
			hover: 'After Redis’s switch, judged from 5 minutes on, once the pause’s backlog has drained.',
		});
		addJobs(r.store.db(), STAGING, reading(SWITCHED + 6 * MIN, 3, 0, 0));
		await r.watch.tick(SWITCHED + 6 * MIN);
		expect(watchOf(r.store.db(), 22)?.lines[3]).toMatchObject({ since: '3', verdict: 'same' });
		// A switch step GitHub gives no start time for: the hour before ends where the watch began.
		const untimed = setup({
			runs: [runWith(23, 'mongo', { ...WATCHING, Switch: ['completed', 'success', null] })],
			requests: [[SWITCHED - 2 * MIN, 100, 0.001, 2000]],
		});
		await untimed.watch.tick(SWITCHED + 3 * MIN);
		expect(watchOf(untimed.store.db(), 23)?.lines[0]?.before).toBe('0.10%');
	});
});

describe('job failures only from queues that keep their finished jobs (no false put-back)', () => {
	beforeEach(() => {
		forgetLogs();
		movesNow.clear();
	});
	afterEach(() => {
		delete process.env['CONSOLE_DATA_DIR'];
	});
	const now = SWITCHED + 13 * MIN;

	it('no longer puts a good move back for a documents queue that drops its finished jobs within a minute', async () => {
		// The documents queue keeps completed jobs 60 seconds, so each reading sees only the last minute's: its count
		// rises and falls, and its three failures since the switch meet only the one completion the readings saw.
		// Media, quiet since the switch, finished 20 jobs without a failure.
		const { watch, store, http } = setup({ runs: [runWith(7, 'redis', WATCHING)] });
		const db = store.db();
		addJobs(db, STAGING, reading(SWITCHED - 60 * MIN, 4, 0, 100, { failed: 0, completed: 2 }));
		addJobs(db, STAGING, reading(SWITCHED - 30 * MIN, 4, 1, 309, { failed: 0, completed: 3 }));
		addJobs(db, STAGING, reading(SWITCHED, 4, 2, 518, { failed: 0, completed: 1 }));
		addJobs(db, STAGING, reading(SWITCHED + 6 * MIN, 3, 2, 528, { failed: 1, completed: 2 }));
		addJobs(db, STAGING, reading(now, 3, 2, 538, { failed: 3, completed: 2 }));
		// Counted with documents, as before this fix: 3 failed of 24 since the switch against 2 of 421 the hour before,
		// over 5% and well over twice: worse, and the move would have been put back.
		expect(watchVerdict(3 / 24, 2 / 421, 0.05)).toBe('worse');
		await watch.tick(now);
		const line = watchOf(db, 7)?.lines.find((l) => l.key === 'failures');
		expect(line).toEqual({
			key: 'failures',
			name: 'Job failures',
			since: '0 of 20',
			before: '1 of 210 per half hour',
			verdict: 'same',
			hover: 'Counted from media; documents left out: its finished jobs are not kept long enough to count.',
			few: false,
		});
		expect(watchOf(db, 7)?.worse).toBeNull();
		expect(vi.mocked(http.post)).not.toHaveBeenCalled();
	});

	it('shows “—” and never worse when no queue keeps its finished jobs; a trimmed or full queue is left out', async () => {
		const only = setup({ runs: [runWith(7, 'redis', WATCHING)] });
		for (const [ts, failed, completed] of [
			[SWITCHED - 60 * MIN, 0, 2],
			[SWITCHED, 0, 1],
			[now, 9, 2],
		] as const)
			addJobs(only.store.db(), STAGING, { ts, queues: [{ queue: DOCUMENTS, waiting: 0, failed, completed }] });
		await only.watch.tick(now);
		expect(watchOf(only.store.db(), 7)?.lines.find((l) => l.key === 'failures')).toMatchObject({
			since: '—',
			before: '—',
			verdict: 'none',
			hover: 'No queue keeps its finished jobs long enough to count failures against: documents.',
		});
		expect(vi.mocked(only.http.post)).not.toHaveBeenCalled();
		// Media whose completed count fell (trimmed) or reached what it keeps (2,000) is left out too.
		for (const counts of [
			[100, 518, 400],
			[1500, 1990, 2000],
		]) {
			const t = setup({ runs: [runWith(8, 'redis', WATCHING)] });
			addJobs(t.store.db(), STAGING, reading(SWITCHED - 60 * MIN, 4, 0, counts[0] as number));
			addJobs(t.store.db(), STAGING, reading(SWITCHED, 4, 2, counts[1] as number));
			addJobs(t.store.db(), STAGING, reading(now, 4, 9, counts[2] as number));
			await t.watch.tick(now);
			expect(watchOf(t.store.db(), 8)?.lines.find((l) => l.key === 'failures')).toMatchObject({
				since: '—',
				verdict: 'none',
				hover: 'No queue keeps its finished jobs long enough to count failures against: documents and media.',
			});
		}
	});

	it('matches the shop’s own queue settings: media keeps a day of finished jobs, documents a minute', () => {
		const src = (file: string) =>
			readFileSync(join(process.cwd(), '../../packages/adapters-queue-bullmq/src', file), 'utf8');
		expect(src('bullmq-media-queue.ts')).toContain(`MEDIA_QUEUE_NAME = '${MEDIA}'`);
		expect(src('bullmq-media-queue.ts')).toContain(
			`removeOnComplete: { age: 86_400, count: ${JOB_QUEUES_COUNTED[MEDIA]?.keeps.toLocaleString('en-US').replace(',', '_')} }`,
		);
		expect(src('bullmq-document-queue.ts')).toContain(`DOCUMENT_QUEUE_NAME = '${DOCUMENTS}'`);
		expect(src('bullmq-document-queue.ts')).toContain('removeOnComplete: { age: 60 }');
		expect(JOB_QUEUES_COUNTED[DOCUMENTS]).toBeUndefined();
	});
});

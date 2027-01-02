import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
	type Environment,
	JOB_QUEUES_COUNTED,
	type LayoutMoveRun,
	type LayoutWatch,
	type LayoutWatchLine,
	MOVE_WATCH_LEAST_JOBS,
	MOVE_WATCH_LEAST_REQUESTS,
	MOVE_WATCH_LINES,
	MOVE_WATCH_MINUTES,
	type MoveWatchKey,
	failuresHover,
	opsJobsSchema,
	opsKeyName,
	serverTargetOf,
	tooFew,
	watchVerdict,
	worseWords,
} from '@saha-textile/release-console-contracts';

import { cancelRun, moveRuns } from './layout-github.js';
import { LayoutsService } from './layouts.service.js';
import { type JobsReading, addJobs, envKey, jobsSince, movesNow, saveWatch, watchOf } from './move-watch-store.js';
import { AgentRegistry } from '../agents/agent-registry.js';
import { KeySourceService } from '../keys/key-source.js';
import { PushEvents } from '../push/push-events.js';
import { shopJobsPaused } from '../shop-ops/jobs-paused.js';
import { ConsoleStore } from '../store/console-store.js';
import { VendorError } from '../vendors/http.js';

/** How often the watch looks: a move under way every 15 seconds, other environments every 5 minutes. */
export const WATCH_TICK_MS = 15_000;
export const IDLE_LOOK_MS = 5 * 60_000;
/** The shop's queues are read once a minute; the four lines are worked out once a minute too. */
export const MINUTE_MS = 60_000;
/**
 * The admin's "jobs paused" banner lasts this long each time it is put up, and is put up again while the jobs stay
 * paused, before it ends (review R6 B1): a console that stops looking leaves it up two minutes at most.
 */
export const PAUSED_SECONDS = 120;
const PAUSED_RESEND_MS = 60_000;
/**
 * The watch never stops a run in its last minute (review R6 A1): the script's own watch lasts its full 30 minutes, so a
 * stop sent before then always lands in the Watch step, never in Keep, whatever GitHub's steps lag.
 */
export const CANCEL_MARGIN_MS = 60_000;
/** After Redis's switch, jobs waiting are judged from when the pause's backlog has had time to drain (review R6 A10). */
export const WAITING_SETTLE_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** The stored agent points are 30 seconds each (a day's tier). */
const POINT_S = 30;

interface Place {
	project: string;
	repo: string;
	env: Environment;
	label: string;
}
/** The hour before the switch ([before, beforeEnd)), and since the watch began ([since, end), at most 30 minutes). */
interface Window {
	before: number;
	beforeEnd: number;
	since: number;
	end: number;
}
interface Figures {
	a: number | null;
	b: number | null;
	since: string;
	before: string;
	hover?: string | null;
	/** Below its minimum since the switch: shown, never judged. */
	few?: boolean;
	/** Its own verdict, where the share's rule needs more than watchVerdict (job failures' proof). */
	verdict?: LayoutWatchLine['verdict'];
}

const pct = (share: number) => `${(share * 100).toFixed(2)}%`;
const round = (n: number) => Math.round(n);
const stateOf = (run: LayoutMoveRun, key: string) => run.steps.find((s) => s.key === key)?.state;

/**
 * The 30-minute watch after a data move's switch (round-7 brief part C; layouts brief A6 step 6): each minute it sets
 * four lines since the switch against the hour before it — errors (5xx, from the agents' edge figures), slow queries
 * over 100 ms (MongoDB's own log, counted by the data servers' agents), job failures and jobs waiting (the shop's
 * queues, read here each minute through its operations address) — each the same, higher or worse by the approved rule,
 * and only with enough since the switch to judge (owner, msg 68). A worse line puts the move back on its own (the run
 * is stopped, and its Put back step puts the part back on its old server), records it, and pushes "<Env> · move put
 * back". Around Redis's switch, and while Redis goes back, the shop's admin shows its "Background jobs paused" banner
 * (part F). Every move run not completed is followed on its own (review R6 A6).
 */
@Injectable()
export class MoveWatch implements OnModuleInit, OnModuleDestroy {
	/** The shop API's addresses (its queues and the banner); tests stand in for them. */
	http: typeof fetch = fetch;
	private readonly log = new Logger('MoveWatch');
	private timer: ReturnType<typeof setInterval> | null = null;
	private running = false;
	private sampledAt = 0;
	/** When each environment was last looked at for a move. */
	private readonly looked = new Map<string, number>();
	/** Each Redis move's banner as last set (up until when), and whether the last call to the shop failed. */
	private readonly banners = new Map<number, { up: boolean; until: number; failed: boolean }>();

	constructor(
		private readonly layouts: LayoutsService,
		private readonly agents: AgentRegistry,
		private readonly keys: KeySourceService,
		private readonly events: PushEvents,
		private readonly store: ConsoleStore,
	) {}

	onModuleInit(): void {
		this.timer = setInterval(() => void this.tick(), WATCH_TICK_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	/** Every server environment that has a layout (its name says development, staging or production). */
	private places(): Place[] {
		return this.store
			.read()
			.projects.flatMap((project) =>
				project.repositories.flatMap((repo) =>
					repo.environments
						.filter((env) => env.cloudId !== null && serverTargetOf(env.name) !== null)
						.map((env) => ({ project: project.id, repo: repo.id, env, label: env.label })),
				),
			);
	}

	/**
	 * One look: the queues once a minute, then each environment with a move under way (or not looked at lately). Nothing
	 * it meets ever escapes it (review R6 A10): a failure is logged, and the next look tries again.
	 */
	async tick(now = Date.now()): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			const places = this.places();
			if (now - this.sampledAt >= MINUTE_MS) {
				this.sampledAt = now;
				for (const place of places) await this.sample(place, now).catch((err: unknown) => this.failed(err));
			}
			for (const place of places) {
				const key = envKey(place.project, place.repo, place.env.name);
				if (!movesNow.has(key) && now - (this.looked.get(key) ?? 0) < IDLE_LOOK_MS) continue;
				this.looked.set(key, now);
				await this.look(place, key, now).catch((err: unknown) => this.failed(err));
			}
		} catch (err) {
			this.failed(err);
		} finally {
			this.running = false;
		}
	}

	private failed(err: unknown): void {
		this.log.warn(`The move watch's look failed: ${err instanceof Error ? err.message : String(err)}`);
	}

	/** The shop's queues now (its /ops/jobs, with the console's operations key), kept for the hour before a switch. */
	async sample(place: Place, now: number): Promise<void> {
		// Every place's name says development, staging or production (places), which opsKeyName always names.
		const token = this.keys.get(opsKeyName(place.env) as string);
		const host = place.env.domains.find((d) => /^api[.-]/.test(d));
		if (!token || !host) return;
		const res = await this.http(`https://${host}/ops/jobs`, {
			headers: { authorization: `Bearer ${token}`, 'user-agent': 'release-console' },
			signal: AbortSignal.timeout(10_000),
		}).catch(() => null);
		if (res?.status !== 200) return;
		const parsed = opsJobsSchema.safeParse(await res.json().catch(() => null));
		if (!parsed.success) return;
		addJobs(this.store.db(), envKey(place.project, place.repo, place.env.name), {
			ts: now,
			queues: parsed.data.queues.map((q) => ({
				queue: q.queue,
				waiting: q.waiting,
				failed: q.failed,
				completed: q.completed,
			})),
		});
	}

	/** One environment: each of its moves under way followed on its own, and its banners kept true. */
	private async look(place: Place, key: string, now: number): Promise<void> {
		const c = await this.layouts.context(place.project, place.repo, place.env.name);
		const runs = await moveRuns(c.repository, c.target, c.key, this.layouts.http);
		const active = runs.filter((m) => m.action === 'move' && m.status !== 'completed');
		for (const m of runs) {
			// A banner left up by a move that has ended comes down.
			if (!active.includes(m) && this.banners.get(m.id)?.up) await this.banner(place, m.id, false, now);
			// A put back that failed leaves the part on its new server: said loudly, once (review R6 A2).
			if (m.action === 'move' && m.putBack?.state === 'failed' && now - Date.parse(m.createdAt) < DAY_MS)
				if (this.putBackFailed(place, c.label, m, now)) this.flush(now);
		}
		if (!active.length) {
			movesNow.delete(key);
			return;
		}
		movesNow.add(key);
		for (const run of active) {
			if (run.part === 'redis') await this.redisBanner(place, run, now);
			await this.watch(place, { repository: c.repository, key: c.key, label: c.label }, run, now);
		}
	}

	/**
	 * Part F (review R6 B1): the shop's admin says background jobs are paused exactly while they are — Redis's Switch
	 * step, and its Put back step once the switch had begun — put up as each begins, and again before it ends while the
	 * pause lasts; a call that failed is tried again on the next look. Down as soon as the jobs run again.
	 */
	private async redisBanner(place: Place, run: LayoutMoveRun, now: number): Promise<void> {
		const sw = stateOf(run, 'switch');
		const paused = sw === 'now' || (run.putBack?.state === 'now' && sw !== 'todo');
		const b = this.banners.get(run.id);
		if (paused) {
			if (!b?.up || b.failed || b.until - now < PAUSED_RESEND_MS) await this.banner(place, run.id, true, now);
		} else if (b?.up) await this.banner(place, run.id, false, now);
	}

	private async banner(place: Place, runId: number, up: boolean, now: number): Promise<void> {
		const was = this.banners.get(runId);
		// A banner past its until time has ended by itself: nothing to take down.
		if (!up && was && was.until <= now) {
			this.banners.set(runId, { up: false, until: 0, failed: false });
			return;
		}
		const said = await shopJobsPaused(place.env, this.keys, up ? PAUSED_SECONDS : null, this.http);
		if (said.state === 'ok') {
			this.banners.set(runId, { up, until: up ? now + PAUSED_SECONDS * 1000 : 0, failed: false });
			return;
		}
		// Never stops the move: a shop that cannot be told is noted once in the activity, and asked again next look.
		if (!was?.failed)
			this.store.audit(
				place.project,
				'layout-move-banner',
				`${place.label} · the admin's "jobs paused" banner could not be ${up ? 'put up' : 'taken down'}: ${said.message}`,
			);
		this.banners.set(runId, { up: up || !!was?.up, until: was?.until ?? 0, failed: true });
	}

	/**
	 * Step 6: the four lines, each minute for 30 minutes after the switch; a worse one puts the move back. Only while
	 * the Watch step runs with Keep and Put back not begun (review R6 A1, A7), and never in its last minute: a worse line
	 * found then is recorded and pushed, and the move is kept (Undo move puts it back).
	 */
	private async watch(
		place: Place,
		c: { repository: string; key: string; label: string },
		run: LayoutMoveRun,
		now: number,
	): Promise<void> {
		const step = run.steps.find((s) => s.key === 'watch');
		if (step?.state !== 'now' || !step.at || stateOf(run, 'keep') !== 'todo' || run.putBack) return;
		const since = Date.parse(step.at);
		const end = since + MOVE_WATCH_MINUTES * MINUTE_MS;
		if (now >= end) return;
		const db = this.store.db();
		const kept = watchOf(db, run.id);
		if (kept?.worse || (kept && now - Date.parse(kept.readAt) < MINUTE_MS)) return;
		// The hour before the switch began (review R6 A10: a search move's rebuild is not its baseline).
		const switchAt = Date.parse(run.steps.find((s) => s.key === 'switch')?.at ?? step.at);
		const lines = this.lines(place, run, { before: switchAt - HOUR_MS, beforeEnd: switchAt, since, end: now });
		const done = Math.max(0, Math.floor((now - since) / MINUTE_MS));
		const watch: LayoutWatch = {
			runId: run.id,
			since: step.at,
			done,
			left: MOVE_WATCH_MINUTES - done,
			lines,
			readAt: new Date(now).toISOString(),
			worse: null,
			putBackAt: null,
		};
		const worse = worseWords(lines);
		// What is written down with this reading; true when a push waits to be sent.
		let said = (): boolean => false;
		if (worse && now >= end - CANCEL_MARGIN_MS) said = () => this.late(place, c.label, run, worse, now);
		else if (worse) {
			try {
				await cancelRun(c.repository, c.key, run.id, this.layouts.http);
				watch.worse = worse;
				watch.putBackAt = watch.readAt;
				said = () => this.putBack(place, c.label, run, worse, now);
			} catch (err) {
				// The run had just ended (GitHub: 409): the move was kept as the watch found it worse (review R6 A10).
				if (err instanceof VendorError && err.status === 409)
					said = () => this.late(place, c.label, run, worse, now);
				else
					said = () => {
						this.store.audit(
							place.project,
							'layout-move-put-back',
							`${c.label} · ${run.part} · ${worse}, but the run could not be stopped, so it is tried again in a minute: ${(err as Error).message}`,
						);
						return false;
					};
			}
		}
		const waits = this.store.step(() => {
			saveWatch(db, watch, now);
			return said();
		});
		if (waits) this.flush(now);
	}

	/** Recorded, and noted for every device: "<Env> · move put back". */
	private putBack(place: Place, label: string, run: LayoutMoveRun, worse: string, now: number): boolean {
		this.store.audit(
			place.project,
			'layout-move-put-back',
			`${label} · ${run.part} · the watch found ${worse}: put back on its old server (Undo move) · run ${run.id}`,
		);
		return this.note(place, now, {
			id: `move-put-back-${run.id}`,
			kind: 'move-put-back',
			where: label,
			body: 'A data move was put back on its own: the watch after its switch found the shop worse than the hour before.',
			named: `${run.part} goes back to its old server: ${worse} since the switch.`,
		});
	}

	/** A worse line found when the move is being kept: never a stop then; recorded and noted for every device instead. */
	private late(place: Place, label: string, run: LayoutMoveRun, worse: string, now: number): boolean {
		this.store.audit(
			place.project,
			'layout-move-watch-late',
			`${label} · ${run.part} · the watch found ${worse} as the move was being kept: it is kept, not put back (Undo move puts it back) · run ${run.id}`,
		);
		return this.note(place, now, {
			id: `move-watch-late-${run.id}`,
			kind: 'move-watch-late',
			where: label,
			body: 'A data move was kept just as its watch found the shop worse than the hour before: check it, and use Undo move if needed.',
			named: `${run.part}: ${worse} as the move was kept. Undo move puts it back on its old server.`,
		});
	}

	private putBackFailed(place: Place, label: string, run: LayoutMoveRun, now: number): boolean {
		return this.note(place, now, {
			id: `move-put-back-failed-${run.id}`,
			kind: 'move-put-back-failed',
			where: label,
			body: 'A data move’s Put back step failed: the part may still run on its new server. Its run says what to check.',
			named: `${run.part}: the Put back step failed; it may still run on its new server. Its run says what to check.`,
		});
	}

	/** Notes a push for every device, once per id; true when it is new. */
	private note(
		place: Place,
		now: number,
		e: {
			id: string;
			kind: 'move-put-back' | 'move-watch-late' | 'move-put-back-failed';
			where: string;
			body: string;
			named: string;
		},
	): boolean {
		return this.events.note({ ...e, url: `/p/${place.project}/r/${place.repo}/layout` }, now);
	}

	/** Sends the pushes that wait now; one that could not go is sent with the next look at them. */
	private flush(now: number): void {
		void this.events.flush(now).catch(() => undefined);
	}

	/** The four lines since the switch against the hour before, in the pictures' order. */
	lines(place: Place, run: LayoutMoveRun, w: Window): LayoutWatchLine[] {
		const jobs = jobsSince(this.store.db(), envKey(place.project, place.repo, place.env.name), w.before);
		const figures: Record<MoveWatchKey, Figures> = {
			errors: this.errors(place.env.name, w),
			slow: this.slow(place.env.name, w),
			failures: failures(jobs, w),
			waiting: waiting(jobs, w, run.part === 'redis' ? WAITING_SETTLE_MS : 0),
		};
		return MOVE_WATCH_LINES.map((l) => {
			const f = figures[l.key];
			return {
				key: l.key,
				name: l.name,
				since: f.since,
				before: f.before,
				verdict: f.few ? 'none' : (f.verdict ?? watchVerdict(f.a, f.b, l.floor)),
				hover: f.hover ?? null,
				few: !!f.few,
			};
		});
	}

	/** Errors: the server-error share of the edges' requests (the agents' figures, a point each 30 seconds). */
	private errors(env: string, w: Window): Figures {
		const view = this.agents.requests(env, undefined, Math.ceil((w.end - w.before) / MINUTE_MS) + 1, w.end);
		const sum = (from: number, to: number) => {
			let all = 0;
			let e5 = 0;
			for (const [ts, , err, perMinute] of view.series)
				if (ts >= from && ts < to) {
					all += perMinute;
					e5 += err * perMinute;
				}
			// Each point is 30 seconds of requests a minute's rate stands for.
			return all > 0 ? { share: e5 / all, requests: round((all * POINT_S) / 60) } : null;
		};
		// A frame covers the 30 seconds before it was sent, so the first one after the watch began still holds the end of
		// the switch, when every server's link restarted: since the switch counts from one frame's span on (review R6 A5).
		const after = sum(w.since + POINT_S * 1000, w.end + 1);
		const hour = sum(w.before, w.beforeEnd);
		const a = after?.share ?? null;
		const b = hour?.share ?? null;
		const n = after?.requests ?? 0;
		return {
			a,
			b,
			since: a === null ? '—' : pct(a),
			before: b === null ? '—' : pct(b),
			...(a !== null && n < MOVE_WATCH_LEAST_REQUESTS
				? { few: true, hover: tooFew(n, MOVE_WATCH_LEAST_REQUESTS, 'requests') }
				: { hover: `Judged once at least ${MOVE_WATCH_LEAST_REQUESTS} requests came in since the switch.` }),
		};
	}

	/**
	 * Slow queries: MongoDB's own "Slow query" lines, counted by each data server's agent. The servers' points are added
	 * up per 30 seconds, so two servers running mongo during a move cover the same time once (review R6 A3).
	 */
	private slow(env: string, w: Window): Figures {
		const perPoint = new Map<number, number>();
		for (const agent of this.agents.view(env, w.end).agents)
			for (const line of this.agents.history(
				env,
				agent.server,
				undefined,
				['slow_rate'],
				Math.ceil((w.end - w.before) / MINUTE_MS) + 1,
				w.end,
			))
				for (const [ts, rate] of line.points) perPoint.set(ts, (perPoint.get(ts) ?? 0) + rate * POINT_S);
		const count = (from: number, to: number) => {
			const inside = [...perPoint].filter(([ts]) => ts >= from && ts < to);
			return inside.length ? { n: inside.reduce((sum, [, n]) => sum + n, 0), minutes: inside.length / 2 } : null;
		};
		const after = count(w.since, w.end + 1);
		const hour = count(w.before, w.beforeEnd);
		const a = after ? round(after.n) : null;
		// The hour before, as a half hour's worth (over the time the agents covered).
		const b = hour ? round((hour.n * 30) / hour.minutes) : null;
		return { a, b, since: a === null ? '—' : String(a), before: b === null ? '—' : `${b} per half hour` };
	}
}

/**
 * The queues whose failures can be counted over the readings: listed in JOB_QUEUES_COUNTED (they keep their finished
 * jobs long enough), and whose completed count held all along (never fell, as a trimmed queue's does, and never reached
 * what the queue keeps, where it stops growing). Every other queue's jobs are left out of the share, failures and all.
 */
function countable(jobs: JobsReading[]): { counted: string[]; left: string[] } {
	const names = [...new Set(jobs.flatMap((j) => j.queues.map((q) => q.queue)))].sort();
	const held = (name: string, keeps: number) => {
		const seen = jobs.flatMap((j) => j.queues.filter((q) => q.queue === name).map((q) => q.completed));
		return seen.every((n, i) => n < keeps && (i === 0 || n >= (seen[i - 1] as number)));
	};
	const counted = names.filter((name) => {
		const keep = JOB_QUEUES_COUNTED[name];
		return keep !== undefined && held(name, keep.keeps);
	});
	return { counted, left: names.filter((name) => !counted.includes(name)) };
}

/** The counted queues' failed and completed counts in one reading, added up. */
function totals(j: JobsReading, counted: string[]): { failed: number; completed: number } {
	const mine = j.queues.filter((q) => counted.includes(q.queue));
	return {
		failed: mine.reduce((sum, q) => sum + q.failed, 0),
		completed: mine.reduce((sum, q) => sum + q.completed, 0),
	};
}

/**
 * Job failures: failed of the jobs finished since the switch, against the hour before as a half hour's worth, from the
 * queues that keep their finished jobs only (countable). The shop's counts are sliding windows (completed jobs are
 * kept a day, failed ones a week), so jobs ageing out can hide some completions and some earlier failures: the line
 * reads "worse" only when the counts prove it (review R6 A4) — the least the share since can be (every completed job
 * there at its start aged out in between) against the most the hour before's can be (every failed one there at its
 * start had) — and otherwise at most "higher". Under 20 finished jobs since the switch it is not judged (owner, msg 68).
 */
function failures(jobs: JobsReading[], w: Window): Figures {
	const { counted, left } = countable(jobs);
	// Pairs of readings: the hour before is every pair begun before the switch, since the switch every pair begun once
	// the watch had (review R6 A10: a pair straddling the switch is never counted against the new server).
	const sum = (pairs: [JobsReading, JobsReading][]) => {
		let failed = 0;
		let finished = 0;
		let minutes = 0;
		for (const [a, b] of pairs) {
			const ta = totals(a, counted);
			const tb = totals(b, counted);
			const f = Math.max(0, tb.failed - ta.failed);
			failed += f;
			finished += f + tb.completed - ta.completed;
			minutes += (b.ts - a.ts) / MINUTE_MS;
		}
		const first = pairs[0]?.[0];
		return first && counted.length ? { failed, finished, minutes, start: totals(first, counted) } : null;
	};
	const pairs = jobs.slice(1).map((b, i) => [jobs[i] as JobsReading, b] as [JobsReading, JobsReading]);
	const after = sum(pairs.filter(([a, b]) => a.ts >= w.since && b.ts <= w.end));
	const hour = sum(pairs.filter(([a]) => a.ts < w.beforeEnd));
	const share = (s: { failed: number; finished: number }) => (s.finished ? s.failed / s.finished : 0);
	const half = hour && {
		failed: round((hour.failed * 30) / hour.minutes),
		finished: round((hour.finished * 30) / hour.minutes),
	};
	const a = after ? share(after) : null;
	const b = hour ? share(hour) : null;
	let verdict = watchVerdict(a, b, MOVE_WATCH_LINES[2].floor);
	if (after && hour && verdict === 'worse') {
		const least = after.failed / (after.finished + after.start.completed);
		const mostFailed = hour.failed + hour.start.failed;
		const most = mostFailed / (mostFailed + hour.finished - hour.failed);
		if (watchVerdict(least, most, MOVE_WATCH_LINES[2].floor) !== 'worse') verdict = 'higher';
	}
	const few = !!after && after.finished < MOVE_WATCH_LEAST_JOBS;
	const counts = failuresHover(counted, left);
	return {
		a,
		b,
		since: after ? `${after.failed} of ${after.finished}` : '—',
		before: half ? `${half.failed} of ${half.finished} per half hour` : '—',
		verdict,
		few,
		hover: few ? `${tooFew(after.finished, MOVE_WATCH_LEAST_JOBS, 'finished jobs')} ${counts}` : counts,
	};
}

/**
 * Jobs waiting: the queues' waiting jobs now, against the hour before's average; after Redis's switch, judged from the
 * first reading once the pause's backlog has had time to drain (`settle`).
 */
function waiting(jobs: JobsReading[], w: Window, settle: number): Figures {
	const total = (j: JobsReading) => j.queues.reduce((sum, q) => sum + q.waiting, 0);
	const last = jobs.filter((j) => j.ts <= w.end).at(-1);
	const a = last && last.ts >= w.since + settle ? total(last) : null;
	const hour = jobs.filter((j) => j.ts < w.beforeEnd);
	const b = hour.length ? round(hour.reduce((sum, j) => sum + total(j), 0) / hour.length) : null;
	return {
		a,
		b,
		since: a === null ? '—' : String(a),
		before: b === null ? '—' : `${b} on average`,
		hover: settle ? 'After Redis’s switch, judged from 5 minutes on, once the pause’s backlog has drained.' : null,
	};
}

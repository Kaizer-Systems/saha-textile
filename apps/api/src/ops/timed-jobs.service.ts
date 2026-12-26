import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { OpsTimedJob, OpsTimedJobRun, OpsTimedJobRuns, OpsTimedJobs } from '@saha-textile/contracts';
import {
	JOB_RUN_KEEP_DAYS,
	type JobRun,
	type QueueStatsPort,
	type TimedJobHistoryPort,
	type TimedJobState,
} from '@saha-textile/core-domain';

import { TIMED_JOB_WORDS } from './timed-job-words';
import { codedRefusal } from '../common/coded-refusal';
import { ScheduledJobs, copyOf } from '../infra/cluster';
import { maskPersonalData } from '../infra/log-masking';
import { QUEUE_STATS } from '../infra/tokens';
import { WORKER_TIMED_JOBS } from '../worker/timed-jobs';

/** The timed jobs' states and kept runs (`jobLeases`, `jobRuns`). */
export const TIMED_JOB_HISTORY = Symbol('TimedJobHistoryPort');

/** A job counts as late this long after its time, as the page's Missed figure did. */
export const LATE_AFTER_MS = 2 * 60_000;
/** The most runs one answer carries of each list. */
export const RUNS_SHOWN = 50;
const DAY_MS = 24 * 60 * 60_000;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type When = { readonly pattern: string } | { readonly every: number } | null;

/** A timed job as this read needs it, whichever process runs it. */
interface KnownJob {
	readonly job: string;
	readonly when: When;
	/** Its due time after a run that began then; null when the worker's queue plans it. */
	readonly next: ((startedAt: Date) => Date) | null;
	/** The worker queue's name for its schedule; null when the lease carries the next due time. */
	readonly scheduler: string | null;
	readonly quiet: boolean;
	readonly inApi: boolean;
}

const after =
	(every: number) =>
	(startedAt: Date): Date =>
		new Date(startedAt.getTime() + every);

/** `every 15 minutes`, or a daily or weekly cron pattern in India time as `every Monday at 04:30`. */
export function whenWords(when: Exclude<When, null>): string {
	if ('pattern' in when) {
		const [minute, hour, , , weekday] = when.pattern.split(' ') as [string, string, string, string, string];
		const day = weekday === '*' ? 'day' : DAYS[Number(weekday)];
		return `every ${day} at ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
	}
	const [unit, size] = (
		[
			['hour', 3_600_000],
			['minute', 60_000],
			['second', 1_000],
		] as const
	).find(([, ms]) => when.every % ms === 0) ?? ['second', 1_000];
	const count = Math.round(when.every / size);
	return count === 1 ? `every ${unit}` : `every ${count} ${unit}s`;
}

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

const runOf = (run: JobRun): OpsTimedJobRun => ({
	startedAt: run.startedAt.toISOString(),
	ms: run.ms,
	by: copyOf(run.holder),
	outcome: run.outcome,
	said: maskPersonalData(run.detail),
});

/** How the last run stands, from the lease and the newest kept runs (newest first). */
function lastRun(
	known: KnownJob,
	state: TimedJobState | undefined,
	runs: readonly JobRun[],
	now: Date,
): Pick<OpsTimedJob, 'state' | 'startedAt' | 'ms' | 'by' | 'said' | 'cutShortBy'> {
	if (!state?.startedAt) return { state: 'never', startedAt: null, ms: null, by: null, said: '', cutShortBy: null };
	const startedAt = state.startedAt;
	const by = state.ranBy ? copyOf(state.ranBy) : null;
	const kept = runs[0] && runs[0].startedAt >= startedAt ? runs[0] : null;
	const before = kept ? runs[1] : runs[0];
	// A quiet job keeps no row of a good run, so a cut-short row counts only when it ended just before this run.
	const every = known.when && 'every' in known.when ? known.when.every : 0;
	const justBefore =
		!!before && (!known.quiet || startedAt.getTime() - before.finishedAt.getTime() <= every + 60_000);
	const cutShortBy = justBefore && before.outcome === 'lost' ? copyOf(before.holder) : null;
	const last = { startedAt: startedAt.toISOString(), by, cutShortBy };
	// A run with a row has ended, even when giving its lease back failed.
	if (state.heldUntil && !kept)
		return { ...last, state: state.heldUntil > now ? 'running' : 'cut-short', ms: null, said: '' };
	if (kept) {
		const { ms, by: ranBy, outcome, said } = runOf(kept);
		const idle = outcome === 'done' && !said && known.inApi;
		return {
			...last,
			state: outcome === 'lost' ? 'cut-short' : idle ? 'nothing' : outcome,
			ms,
			by: ranBy,
			said,
		};
	}
	// No row: a quiet job's good run. How long it took is on the lease it gave back.
	const ms = state.endedAt ? Math.max(0, state.endedAt.getTime() - startedAt.getTime()) : null;
	return { ...last, state: known.scheduler ? 'done' : 'nothing', ms, said: '' };
}

/**
 * Every timed job for the Release Console's Schedules page (brief "Timed jobs", approved 22 Dec 2026): who ran it last,
 * when, for how long, what it said and when it is next due. The API's own jobs are the ones registered here; the
 * worker's are named by its schedule list. Reads only, and any API copy answers the same: it all comes from MongoDB
 * and the worker's queue, and the time the answer is judged at (`at`, running, late) is the database's, read with the
 * leases, never the answering copy's own clock.
 */
@Injectable()
export class TimedJobsService {
	constructor(
		private readonly scheduled: ScheduledJobs,
		@Inject(TIMED_JOB_HISTORY) private readonly history: TimedJobHistoryPort,
		@Inject(QUEUE_STATS) private readonly queues: Pick<QueueStatsPort, 'schedules'>,
	) {}

	/** The jobs of both processes, in the order of their words. */
	private known(): KnownJob[] {
		const api = this.scheduled.definitions().map((job): KnownJob => ({
			job: job.name,
			when: job.every === undefined ? null : { every: job.every },
			next: job.every === undefined ? job.at : after(job.every),
			scheduler: null,
			quiet: job.record === 'work-only',
			inApi: true,
		}));
		const worker = WORKER_TIMED_JOBS.map((job): KnownJob => ({
			...job,
			next: 'every' in job.when ? after(job.when.every) : null,
			inApi: false,
		}));
		const order = Object.keys(TIMED_JOB_WORDS);
		const place = ({ job }: KnownJob) => (order.includes(job) ? order.indexOf(job) : order.length);
		return [...api, ...worker].sort((a, b) => place(a) - place(b));
	}

	private view(
		known: KnownJob,
		state: TimedJobState | undefined,
		runs: readonly JobRun[],
		dueInQueue: Date | undefined,
		now: Date,
	): OpsTimedJob {
		const words = TIMED_JOB_WORDS[known.job] ?? { title: known.job, about: '' };
		const last = lastRun(known, state, runs, now);
		const running = last.state === 'running';
		// While a job runs, its lease still has the time it was due: the next one is the one it writes as it ends.
		const planned =
			running && last.startedAt && known.next ? known.next(new Date(last.startedAt)) : state?.nextRunAt;
		// A job never run is due from the start of time: at once, not a date to show.
		const nextAt = known.scheduler ? (dueInQueue ?? null) : planned && planned.getTime() > 0 ? planned : null;
		const when = known.when ? whenWords(known.when) : (words.runs ?? 'at set times');
		return {
			job: known.job,
			title: words.title,
			about: words.about,
			group: known.inApi ? 'Shop and admin' : 'Photos, search and reports',
			runs: `${when}, on whichever ${known.inApi ? 'API' : 'worker'} copy is free first`,
			quiet: known.quiet,
			...last,
			nextAt: iso(nextAt),
			late: !running && !!nextAt && now.getTime() - nextAt.getTime() > LATE_AFTER_MS,
		};
	}

	private async nextInQueue(): Promise<Map<string, Date>> {
		return new Map((await this.queues.schedules()).map(({ scheduler, nextAt }) => [scheduler, nextAt]));
	}

	async list(): Promise<OpsTimedJobs> {
		const known = this.known();
		const { at: now, states } = await this.history.states(known.map(({ job }) => job));
		const [due, failedLastDay, read] = await Promise.all([
			this.nextInQueue(),
			this.history.failedSince(new Date(now.getTime() - DAY_MS)),
			Promise.all(known.map(async (job) => ({ job, runs: await this.history.runs(job.job, 2) }))),
		]);
		const stateOf = new Map(states.map((state) => [state.job, state]));
		return {
			at: now.toISOString(),
			failedLastDay,
			jobs: read.map(({ job, runs }) =>
				this.view(job, stateOf.get(job.job), runs, due.get(job.scheduler ?? ''), now),
			),
		};
	}

	/** One job and its kept runs; 404 for a name no process runs. */
	async one(name: string): Promise<OpsTimedJobRuns> {
		const known = this.known().find(({ job }) => job === name);
		if (!known)
			throw new NotFoundException(
				codedRefusal('timed_job_not_found', 'No server here runs a timed job of that name.'),
			);
		const {
			at: now,
			states: [state],
		} = await this.history.states([name]);
		const [due, totals, wrong, latest] = await Promise.all([
			this.nextInQueue(),
			this.history.totals(name),
			this.history.runs(name, RUNS_SHOWN, true),
			this.history.runs(name, RUNS_SHOWN),
		]);
		return {
			at: now.toISOString(),
			job: this.view(known, state, latest, due.get(known.scheduler ?? ''), now),
			keptDays: JOB_RUN_KEEP_DAYS,
			totals,
			wrong: wrong.map(runOf),
			latest: latest.map(runOf),
		};
	}
}

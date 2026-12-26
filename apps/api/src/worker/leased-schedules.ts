import { MEDIA_SCHEDULES, type MediaJobHandlers, type MediaSchedule } from '@saha-textile/adapters-queue-bullmq';
import type { JobLeasePort, JobRunOutcome, JobRunRepository } from '@saha-textile/core-domain';

import { recordCutShort } from '../infra/cluster';
import { maskPersonalData } from '../infra/log-masking';
import { runUnderLease } from './lease-run';

/** A scheduled run's lease: lapses this long after a worker stops, renewed every third of it while the run lasts. */
export const SCHEDULED_RUN_LEASE_MS = 120_000;
/** Runs this frequent write a run record only when they fail or lose their lease (2880 a day would bury the rest). */
const FREQUENT_MS = 2 * 60_000;
/** A run that waits for a held lease asks for it again this often. */
const LEASE_ASK_MS = 2_000;
/** The longest run detail kept in a run record. */
const DETAIL_LIMIT = 500;

/** The worker's lease on one recurring job (CONTRACTS.md: the BullMQ scheduler name prefixed `worker-`). */
export const scheduleLeaseName = (schedule: Pick<MediaSchedule, 'scheduler'>): string => `worker-${schedule.scheduler}`;

/** Whether each run leaves a row, or only one that failed or was cut short. */
export const recordsEveryRun = (schedule: Pick<MediaSchedule, 'when'>): boolean =>
	!('every' in schedule.when) || schedule.when.every > FREQUENT_MS;

/**
 * Whether a run that finds its lease held waits for it. A job whose next run comes within the lease's own time
 * (every 30 s, 1 minute, 2 minutes) does not: its next run does the work. A job at a set time, or every 15 minutes
 * or more, does: its next run is a quarter of an hour, a night or a week away.
 */
export const waitsForItsLease = (schedule: Pick<MediaSchedule, 'when'>): boolean =>
	!('every' in schedule.when) || schedule.when.every > SCHEDULED_RUN_LEASE_MS;

export interface LeasedSchedulesDeps {
	readonly leases: JobLeasePort;
	readonly runs: JobRunRepository;
	readonly holder: string;
	readonly warn: (message: string) => void;
	/**
	 * How long a run of a job that waits for its lease (`waitsForItsLease`) keeps asking: the lease's own time and
	 * one more ask by default, which outlasts the lease of a run whose worker was killed. 0: never waits.
	 */
	readonly waitForLeaseMs?: number;
	/** The pause between two asks (2 s by default). */
	readonly pause?: () => Promise<void>;
}

/** The pause between two asks, inside one job's run: nothing is kept between runs or shared between copies. */
const pauseBetweenAsks = (): Promise<void> =>
	new Promise((resume) => {
		setTimeout(resume, LEASE_ASK_MS);
	});

const describe = (value: unknown): string => {
	if (value === undefined) return '';
	const text = typeof value === 'string' ? value : JSON.stringify(value);
	return text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT - 1)}…` : text;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Every recurring job's handler, run under its own lease (N-15): BullMQ queues a scheduler's next run the moment the
 * current one starts, and a worker takes two jobs at a time, so a run longer than its interval (or two worker copies)
 * could run the same job twice at once. A run whose lease another run holds does not run beside it, and each run
 * leaves a record in `jobRuns` (frequent ones only when they fail). A failed run still fails its BullMQ job, so the
 * queue's retries work as before. On-demand jobs pass through unchanged.
 *
 * A held lease means one of two things, and the run cannot tell which: a run still going, or a run whose worker was
 * killed, whose lease lapses within its own time while the queue has already handed the job out again. A job whose
 * next run is close ends at once, marked skipped. A job at a set time, or every 15 minutes or more, keeps asking for
 * the lease's own time (`waitsForItsLease`): after a killed run it gets the lease when that lapses and does the
 * night's work (writing the killed run's cut-short record on the way); when the lease is still held after that, its
 * holder is alive and renewing it, and the run ends marked skipped. Without the wait the queue counted the skipped
 * run as done and the job waited for its next night or week.
 */
export function leaseScheduledHandlers(handlers: MediaJobHandlers, deps: LeasedSchedulesDeps): MediaJobHandlers {
	const leased: MediaJobHandlers = { ...handlers };
	for (const schedule of MEDIA_SCHEDULES) {
		const name = scheduleLeaseName(schedule);
		const recordEveryRun = recordsEveryRun(schedule);
		const run = handlers[schedule.type] as (job: { type: typeof schedule.type }) => Promise<unknown>;
		const waitMs = waitsForItsLease(schedule) ? (deps.waitForLeaseMs ?? SCHEDULED_RUN_LEASE_MS + LEASE_ASK_MS) : 0;
		const pause = deps.pause ?? pauseBetweenAsks;
		const guarded = async (job: { type: typeof schedule.type }): Promise<unknown> => {
			const ask = () =>
				runUnderLease(
					deps.leases,
					name,
					deps.holder,
					SCHEDULED_RUN_LEASE_MS,
					async (lease) => {
						await recordCutShort(deps.runs, name, lease, deps.holder, deps.warn);
						return run(job);
					},
					{
						onTrouble: deps.warn,
					},
				);
			let settled = await ask();
			for (let waited = 0; !settled && waited < waitMs; waited += LEASE_ASK_MS) {
				await pause();
				settled = await ask();
			}
			if (!settled) return { skipped: 'running-elsewhere' };
			const outcome: JobRunOutcome = settled.lost ? 'lost' : settled.ok ? 'done' : 'failed';
			if (recordEveryRun || outcome !== 'done') {
				await deps.runs
					.record({
						job: name,
						holder: settled.lease.holder,
						token: settled.lease.token,
						startedAt: settled.lease.acquiredAt,
						outcome,
						// Kept 14 days in the database: an error's text can carry an email, a phone number or a key.
						detail: maskPersonalData(settled.ok ? describe(settled.value) : messageOf(settled.error)),
					})
					.catch((error: unknown) => deps.warn(`Run of ${name} not recorded: ${messageOf(error)}`));
			}
			if (!settled.ok) throw settled.error;
			return settled.value;
		};
		Object.assign(leased, { [schedule.type]: guarded });
	}
	return leased;
}

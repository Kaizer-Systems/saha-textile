import { MEDIA_SCHEDULES, type MediaJobHandlers, type MediaSchedule } from '@saha-textile/adapters-queue-bullmq';
import type { JobLeasePort, JobRunOutcome, JobRunRepository } from '@saha-textile/core-domain';

import { recordCutShort } from '../infra/cluster';
import { runUnderLease } from './lease-run';

/** A scheduled run's lease: lapses this long after a worker stops, renewed every third of it while the run lasts. */
export const SCHEDULED_RUN_LEASE_MS = 120_000;
/** Runs this frequent write a run record only when they fail or lose their lease (2880 a day would bury the rest). */
const FREQUENT_MS = 2 * 60_000;
/** The longest run detail kept in a run record. */
const DETAIL_LIMIT = 500;

/** The worker's lease on one recurring job (CONTRACTS.md: the BullMQ scheduler name prefixed `worker-`). */
export const scheduleLeaseName = (schedule: Pick<MediaSchedule, 'scheduler'>): string => `worker-${schedule.scheduler}`;

/** Whether each run leaves a row, or only one that failed or was cut short. */
export const recordsEveryRun = (schedule: Pick<MediaSchedule, 'when'>): boolean =>
	!('every' in schedule.when) || schedule.when.every > FREQUENT_MS;

export interface LeasedSchedulesDeps {
	readonly leases: JobLeasePort;
	readonly runs: JobRunRepository;
	readonly holder: string;
	readonly warn: (message: string) => void;
}

const describe = (value: unknown): string => {
	if (value === undefined) return '';
	const text = typeof value === 'string' ? value : JSON.stringify(value);
	return text.length > DETAIL_LIMIT ? `${text.slice(0, DETAIL_LIMIT - 1)}…` : text;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Every recurring job's handler, run under its own lease (N-15): BullMQ queues a scheduler's next run the moment the
 * current one starts, and a worker takes two jobs at a time, so a run longer than its interval (or two worker copies)
 * could run the same job twice at once. Now a run whose lease another run holds ends at once, marked skipped, and
 * each run leaves a record in `jobRuns` (frequent ones only when they fail). A failed run still fails its BullMQ job,
 * so the queue's retries work as before. On-demand jobs pass through unchanged.
 */
export function leaseScheduledHandlers(handlers: MediaJobHandlers, deps: LeasedSchedulesDeps): MediaJobHandlers {
	const leased: MediaJobHandlers = { ...handlers };
	for (const schedule of MEDIA_SCHEDULES) {
		const name = scheduleLeaseName(schedule);
		const recordEveryRun = recordsEveryRun(schedule);
		const run = handlers[schedule.type] as (job: { type: typeof schedule.type }) => Promise<unknown>;
		const guarded = async (job: { type: typeof schedule.type }): Promise<unknown> => {
			const settled = await runUnderLease(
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
						detail: settled.ok ? describe(settled.value) : messageOf(settled.error),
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

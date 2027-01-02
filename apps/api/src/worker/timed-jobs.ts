import { MEDIA_SCHEDULES, type MediaSchedule } from '@saha-textile/adapters-queue-bullmq';

import { recordsEveryRun, scheduleLeaseName } from './leased-schedules';

export const SAFETY_NET = 'worker-safety-net';
/**
 * The Redis safety net runs this often in one worker copy (owner pick R3-D a: a lost job is made again within 10
 * minutes): every 5 minutes, looking at records unchanged for 2, so a lost job is queued again within about 7.
 */
export const SAFETY_NET_EVERY_MS = 5 * 60_000;

export const FILE_IMPORTS = 'worker-file-imports';
/** Looks for files to go on with this often. A round goes on by itself for up to 20 seconds while there is work. */
export const FILE_IMPORTS_EVERY_MS = 2_000;
/** A worker that was killed leaves its files to another one after this. */
export const FILE_IMPORTS_LEASE_MS = 30_000;

/** A timed job the worker runs, as the API's Schedules read needs to know it: the API registers none of these. */
export interface WorkerTimedJob {
	/** The name of its lease and its run records. */
	readonly job: string;
	readonly when: MediaSchedule['when'];
	/** The worker's queue holds its next due time under this name; null when its lease does. */
	readonly scheduler: string | null;
	/** A run leaves a row only when it failed, was cut short or, for the safety net, did something. */
	readonly quiet: boolean;
}

export const WORKER_TIMED_JOBS: readonly WorkerTimedJob[] = [
	...MEDIA_SCHEDULES.map((schedule) => ({
		job: scheduleLeaseName(schedule),
		when: schedule.when,
		scheduler: schedule.scheduler,
		quiet: !recordsEveryRun(schedule),
	})),
	{ job: SAFETY_NET, when: { every: SAFETY_NET_EVERY_MS }, scheduler: null, quiet: true },
	{ job: FILE_IMPORTS, when: { every: FILE_IMPORTS_EVERY_MS }, scheduler: null, quiet: true },
];

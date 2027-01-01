import { createHash } from 'node:crypto';

import type { MediaJob, MediaJobPresencePort, MediaJobQueuePort, QueuedJobState } from '@saha-textile/core-domain';
import { type Job, Queue, Worker } from 'bullmq';
import { z } from 'zod';

import { type RedisConnectionConfig, redisConnectionOptions } from './redis-connection.js';
import { queueTelemetry } from './telemetry';

export type { RedisConnectionConfig } from './redis-connection.js';

/** One queue for all media background work; job names are the job `type`. */
export const MEDIA_QUEUE_NAME = 'saha-textile-media';

/** Jobs that run on a schedule rather than on demand. */
export type ScheduledMediaJob =
	| { type: 'gc' }
	| { type: 'youtube-refresh' }
	| { type: 'reprocess-stale' }
	| { type: 'weekly-insight' }
	| { type: 'product-videos-check' }
	| { type: 'stock-alerts' }
	/** Sends waiting search changes (the search change queue). */
	| { type: 'search-outbox' }
	/** Lets the products of a changed attribute follow it, part by part. */
	| { type: 'attribute-changes' }
	/** Compares the database with the search index and queues any difference. */
	| { type: 'search-check' }
	/** Removes for good what has been in the Media page's Trash for 30 days. */
	| { type: 'trash-purge' }
	/** Removes uploads still waiting for their bytes a day after they started. */
	| { type: 'upload-sweep' }
	/** Deletes swatch cuts nothing uses, made over a day ago (a pop-up's cut never saved on a value). */
	| { type: 'cut-sweep' }
	/** Deletes files kept after a Replace once their 7 days are over (decision 11). */
	| { type: 'kept-files-sweep' }
	/** The nightly Spaces check (R5-5): missing pictures the website uses, files no record knows. */
	| { type: 'spaces-check' }
	/** Deletes .zip downloads past their 24 hours, and cancelled or failed ones (media step 5). */
	| { type: 'zip-sweep' }
	/** Page Builder Go Lives waiting for pictures still being made (E5): each goes once they are ready. */
	| { type: 'page-go-live-waiting' }
	/** Page Builder nightly check (SG-12) and History upkeep (Q12: last 20 Go Lives, drafts for 30 days). */
	| { type: 'page-builder-nightly' }
	/** The daily exchange-rate fetch, checked every 15 minutes against the time set in Admin › Currencies. */
	| { type: 'fx-fetch-due' }
	/** Business Insights: rewrites the daily summaries of orders changed since the last run (every 2 minutes). */
	| { type: 'insights-refresh' }
	/** Business Insights: re-derives the last 35 days' summaries, catching returns and payments (02:30 IST). */
	| { type: 'insights-nightly' }
	/** Compares kept balances with what they are added up from, and names what differs (05:00 IST). */
	| { type: 'balance-check' };
export type MediaQueueJob = MediaJob | ScheduledMediaJob;

/** The time zone of every recurring job's clock time. */
const SCHEDULE_TIME_ZONE = 'Asia/Kolkata';
/** How many times faster than real the intervals run (JOB_SPEED: 1, or 60 in the two-copy test stack). */
const JOB_SPEED = z.number().int().min(1).max(3_600).default(1);

/** One recurring job: its scheduler's name (the worker's lease for it is `worker-<scheduler>`), its job, and when. */
export interface MediaSchedule {
	readonly scheduler: string;
	readonly type: ScheduledMediaJob['type'];
	/** A cron pattern in India time, or an interval in milliseconds. */
	readonly when: { readonly pattern: string } | { readonly every: number };
}

/** Every recurring media job, in the order they are registered. */
export const MEDIA_SCHEDULES: readonly MediaSchedule[] = [
	// Media GC daily at 03:30 IST, outside shopping hours.
	{ scheduler: 'media-gc', type: 'gc', when: { pattern: '30 3 * * *' } },
	// YouTube rail refresh daily at 00:00 IST (owner lock).
	{ scheduler: 'youtube-refresh', type: 'youtube-refresh', when: { pattern: '0 0 * * *' } },
	// Stale derivatives every 15 minutes: a ladder edit is reprocessed in bounded batches, never one giant job.
	{ scheduler: 'reprocess-stale', type: 'reprocess-stale', when: { every: 15 * 60_000 } },
	{ scheduler: 'stock-alerts', type: 'stock-alerts', when: { every: 15 * 60_000 } },
	// Product videos made private or deleted on YouTube since they were added (Mondays 04:30 IST).
	{ scheduler: 'product-videos-check', type: 'product-videos-check', when: { pattern: '30 4 * * 1' } },
	// Search changes that could not be sent at save time wait here; 30 s keeps search close.
	{ scheduler: 'search-outbox', type: 'search-outbox', when: { every: 30_000 } },
	// The products of a changed attribute beyond the first few hundred, which follow right after its save.
	{ scheduler: 'attribute-changes', type: 'attribute-changes', when: { every: 30_000 } },
	// The nightly safety net for search, before the media GC (03:00 IST).
	{ scheduler: 'search-check', type: 'search-check', when: { pattern: '0 3 * * *' } },
	// The Media page's Trash: items 30 days old go for good (03:45 IST, after the media GC).
	{ scheduler: 'trash-purge', type: 'trash-purge', when: { pattern: '45 3 * * *' } },
	// Uploads never finished (a closed tab, a lost line): gone after a day (03:50 IST).
	{ scheduler: 'upload-sweep', type: 'upload-sweep', when: { pattern: '50 3 * * *' } },
	// Swatch cuts nothing uses, made over a day ago: deleted for good (03:52 IST).
	{ scheduler: 'cut-sweep', type: 'cut-sweep', when: { pattern: '52 3 * * *' } },
	// Files kept 7 days after a Replace (decision 11): deleted once due (03:55 IST).
	{ scheduler: 'kept-files-sweep', type: 'kept-files-sweep', when: { pattern: '55 3 * * *' } },
	// The nightly Spaces check, after the clean-ups so it sees what they left (04:15 IST).
	{ scheduler: 'spaces-check', type: 'spaces-check', when: { pattern: '15 4 * * *' } },
	// .zip downloads end 24 hours after they are ready: checked every hour.
	{ scheduler: 'zip-sweep', type: 'zip-sweep', when: { every: 60 * 60_000 } },
	{ scheduler: 'weekly-insight', type: 'weekly-insight', when: { pattern: '0 4 * * 1' } },
	// A Go Live waiting for a picture goes within a minute of it being ready (Page Builder E5).
	{ scheduler: 'page-go-live-waiting', type: 'page-go-live-waiting', when: { every: 60_000 } },
	// Live and scheduled layouts checked again, then History kept to its limits (04:30 IST, after the nightly Spaces
	// check, so a picture it found gone is caught too).
	{ scheduler: 'page-builder-nightly', type: 'page-builder-nightly', when: { pattern: '30 4 * * *' } },
	// Exchange rates (shipping rules brief fx01): the fetch time is set in the admin, so the job only checks every 15
	// minutes whether today's fetch is due; a missed time catches up.
	{ scheduler: 'fx-fetch-due', type: 'fx-fetch-due', when: { every: 15 * 60_000 } },
	// Business Insights (owner, 2026-11-29): changed orders every 2 minutes, recent ones again nightly.
	{ scheduler: 'insights-refresh', type: 'insights-refresh', when: { every: 2 * 60_000 } },
	{ scheduler: 'insights-nightly', type: 'insights-nightly', when: { pattern: '30 2 * * *' } },
	// Stock, wallets, gift cards, bills and the like beside their entries: names what differs, corrects nothing (05:00
	// IST, after the other nightly checks).
	{ scheduler: 'balance-check', type: 'balance-check', when: { pattern: '0 5 * * *' } },
];

/**
 * Retries with backoff, and bounded history: completed jobs are kept a day for debugging,
 * failed ones a week, so Redis (`noeviction`, AOF everysec) never grows without bound.
 */
const DEFAULT_JOB_OPTIONS = {
	attempts: 5,
	backoff: { type: 'exponential', delay: 10_000 },
	removeOnComplete: { age: 86_400, count: 2_000 },
	removeOnFail: { age: 7 * 86_400 },
} as const;

/**
 * Deletions carry long lists of files and nobody looks at one that is done, so it leaves the queue at once. Their
 * records are gone by then: a storage that is away gets them asked again for nearly two days (each wait is twice the
 * one before), and what is still there after that is in the nightly storage check's list.
 */
const DELETION_OPTIONS = { attempts: 15, removeOnComplete: true } as const;
const DELETIONS = new Set<MediaQueueJob['type']>(['delete-media', 'delete-objects']);

/**
 * A stable id per record, so a double-clicked "finalize" or a reprocess requested while one is still waiting collapses
 * into a single job, and the safety net can ask whether a record's job is still there. Separators are `-`: BullMQ
 * reserves `:`.
 */
const jobIdFor = (job: MediaQueueJob): string | undefined => {
	if (job.type === 'process') return `process-${job.assetId}`;
	if (job.type === 'reprocess') return `reprocess-${job.assetId}-${job.reason}`;
	if (job.type === 'replace') return `replace-${job.assetId}`;
	if (job.type === 'cut') return `cut-${job.assetId}`;
	if (job.type === 'zip') return `zip-${job.zipId}`;
	// The same photos asked for twice while the first job waits are deleted once. One put back, changed and deleted
	// anew has other files or another day in Trash, so it gets a job of its own.
	if (job.type === 'delete-media') {
		const what = JSON.stringify(job.photos.map((photo) => [photo.id, photo.trashedAt, photo.keys]));
		return `delete-media-${createHash('sha256').update(what).digest('hex').slice(0, 32)}`;
	}
	// One warm per page and switch moment, however often the schedule is saved (Page Builder FX-8).
	if (job.type === 'page-warm') return `page-warm-${job.pageType}-${Date.parse(job.at)}`;
	return undefined;
};

/**
 * Keyed work a person (or a Replace) can ask for again on the same record. A finished job keeps its id for a day of
 * history, which would silently swallow the next request, so a finished or failed one is cleared first.
 */
const ASKED_AGAIN = new Set<MediaQueueJob['type']>(['reprocess', 'replace', 'cut', 'delete-media']);

/** Work that a run already going has not seen, so it needs a run of its own after that one. */
const runsAfter = (job: MediaJob): boolean =>
	job.type === 'cut' ||
	// A deletion under way has already asked which photos are still there; one of them may have been put back and
	// deleted anew.
	job.type === 'delete-media' ||
	// A first photo's run that finds the photo taken only marks it; the run that has the photo asks for this one.
	(job.type === 'reprocess' && (job.reason === 'versions' || job.reason === 'primary'));

const keyOf = (job: MediaJob): string => {
	const jobId = jobIdFor(job);
	if (!jobId) throw new Error(`A ${job.type} job has no key, so the safety net cannot look for it.`);
	return jobId;
};

/** Clears a finished or failed job; answers the job when one is still waiting, delayed or running there. */
const unfinished = async (job: Job<MediaQueueJob> | undefined): Promise<Job<MediaQueueJob> | null> => {
	if (!job) return null;
	if ((await job.isCompleted()) || (await job.isFailed())) {
		await job.remove();
		return null;
	}
	return job;
};

/** `work`, or a refusal once it has taken `ms`: this connection waits for Redis for ever (`maxRetriesPerRequest: null`). */
const within = async <T>(work: Promise<T>, ms: number): Promise<T> => {
	let timer: NodeJS.Timeout | undefined;
	const expired = new Promise<never>((_, refuse) => {
		timer = setTimeout(() => refuse(new Error(`Redis did not answer within ${ms} ms`)), ms);
	});
	try {
		return await Promise.race([work, expired]);
	} finally {
		clearTimeout(timer);
	}
};

/**
 * BullMQ implementation of `MediaJobQueuePort`, used by the API to hand work to the worker, and of the safety net's
 * `MediaJobPresencePort`.
 */
export class BullMqMediaJobQueue implements MediaJobQueuePort, MediaJobPresencePort {
	private instance: Queue<MediaQueueJob> | null = null;

	/**
	 * With `answerWithinMs` (the API, where somebody waits for an answer) a job that Redis has not taken by then is
	 * refused; without it (the worker and the seeds) it waits for Redis.
	 */
	constructor(
		private readonly config: RedisConnectionConfig,
		private readonly limits: { answerWithinMs?: number } = {},
	) {}

	/**
	 * Connects on first use, not at construction: an API process that never touches media
	 * (a test, a docs build, a developer without Redis) must not open — and retry — a Redis
	 * connection just because the provider was composed.
	 */
	private get queue(): Queue<MediaQueueJob> {
		this.instance ??= new Queue<MediaQueueJob>(MEDIA_QUEUE_NAME, {
			connection: redisConnectionOptions(this.config),
			defaultJobOptions: DEFAULT_JOB_OPTIONS,
			telemetry: queueTelemetry,
		});
		return this.instance;
	}

	/** For the readiness probe, which must answer while Redis is away. */
	async isReachable(timeoutMs = 1500): Promise<boolean> {
		return within(this.queue.count(), timeoutMs).then(
			() => true,
			() => false,
		);
	}

	/** A job refused for its time may still arrive once Redis is back: it does nothing a second time (`MediaJob`). */
	enqueue(job: MediaJob, options?: { delayMs?: number }): Promise<void> {
		const taken = this.add(job, options);
		const { answerWithinMs } = this.limits;
		return answerWithinMs === undefined ? taken : within(taken, answerWithinMs);
	}

	private async add(job: MediaJob, options?: { delayMs?: number }): Promise<void> {
		let jobId = jobIdFor(job);
		if (jobId && ASKED_AGAIN.has(job.type)) {
			const earlier = await unfinished(await this.queue.getJob(jobId));
			// A cut asked for again while its earlier cut runs (a Replace of the photo just finished) runs after it, from
			// the new original, instead of folding into the run that read the old one. So does a version asked for while
			// a run makes the versions asked for before: that run took its list when it began.
			if (earlier && runsAfter(job) && (await earlier.isActive())) jobId = `${jobId}-${Date.now()}`;
		}
		await this.queue.add(job.type, job, {
			...(DELETIONS.has(job.type) ? DELETION_OPTIONS : {}),
			...(jobId ? { jobId } : {}),
			...(options?.delayMs ? { delay: options.delayMs } : {}),
		});
	}

	/** What the queue holds under this job's key (the safety net asks before it queues anything again). */
	async jobState(job: MediaJob): Promise<QueuedJobState> {
		return this.stateUnder(keyOf(job));
	}

	private async stateUnder(jobId: string): Promise<QueuedJobState> {
		const found = await this.queue.getJob(jobId);
		if (!found) return { state: 'missing' };
		const state = await found.getState();
		if (state === 'unknown') return { state: 'missing' };
		if (state === 'completed' || state === 'failed')
			return { state: 'finished', finishedAt: new Date(found.finishedOn ?? found.timestamp).toISOString() };
		return { state: 'live' };
	}

	/** Queues the job again under its key: a finished one is cleared first, one waiting or running absorbs it. */
	async remake(job: MediaJob): Promise<void> {
		const jobId = keyOf(job);
		await unfinished(await this.queue.getJob(jobId));
		await this.queue.add(job.type, job, { jobId });
	}

	/**
	 * Registers the recurring jobs of `MEDIA_SCHEDULES`. Idempotent (`upsertJobScheduler`), so every worker boot, and
	 * the safety net every few minutes, re-asserts the same schedule (a scheduler lost with Redis comes back), and an
	 * edited cron simply replaces the old one. `speed` (JOB_SPEED, 1 in every deployment) divides every interval, as the
	 * API's timed jobs do, so the two-copy test stack makes runs collide; clock times stay as they are.
	 *
	 * A run at a clock time that is due and still waits (every worker was off at its hour, or busy) is left to run: put
	 * in again, the schedule would drop it and name the next night, or for a weekly job the next week.
	 */
	async registerSchedules(options: { speed?: number } = {}): Promise<void> {
		const speed = JOB_SPEED.parse(options.speed);
		for (const schedule of MEDIA_SCHEDULES) {
			if (await this.dueAndWaiting(schedule)) continue;
			await this.queue.upsertJobScheduler(
				schedule.scheduler,
				'pattern' in schedule.when
					? { pattern: schedule.when.pattern, tz: SCHEDULE_TIME_ZONE }
					: { every: Math.max(1, Math.round(schedule.when.every / speed)) },
				{ name: schedule.type, data: { type: schedule.type } },
			);
		}
	}

	/** Whether this schedule, unchanged, has a run whose clock time has come and that no worker has taken yet. */
	private async dueAndWaiting({ scheduler, when }: MediaSchedule): Promise<boolean> {
		if (!('pattern' in when)) return false;
		const held = await this.queue.getJobScheduler(scheduler);
		if (!held?.next || held.next > Date.now()) return false;
		if (held.pattern !== when.pattern || held.tz !== SCHEDULE_TIME_ZONE) return false;
		// The queue's own name for a schedule's run.
		return (await this.stateUnder(`repeat:${scheduler}:${held.next}`)).state === 'live';
	}

	/** Liveness for `/health`: true when Redis answers a queue read. */
	async ping(): Promise<boolean> {
		try {
			await this.queue.count();
			return true;
		} catch {
			return false;
		}
	}

	/** How many worker processes are consuming — zero means uploads will sit in `queued`. */
	async workerCount(): Promise<number> {
		return this.queue.getWorkersCount();
	}

	async close(): Promise<void> {
		await this.instance?.close();
		this.instance = null;
	}
}

export type MediaJobHandlers = {
	[K in MediaQueueJob['type']]: (job: Extract<MediaQueueJob, { type: K }>) => Promise<unknown>;
};

/**
 * Starts the worker process's consumer. `concurrency` stays low (2) on the shared droplet so
 * an upload burst can never starve the storefront's SSR (owner lock, droplet sizing).
 */
export const startMediaWorker = (input: {
	connection: RedisConnectionConfig;
	handlers: MediaJobHandlers;
	concurrency: number;
	onFailed?: (job: Job<MediaQueueJob> | undefined, error: Error) => void;
}): Worker<MediaQueueJob> => {
	const worker = new Worker<MediaQueueJob>(
		MEDIA_QUEUE_NAME,
		async (job) => {
			const data = job.data;
			const handler = input.handlers[data.type] as (payload: MediaQueueJob) => Promise<unknown>;
			return handler(data);
		},
		{
			connection: redisConnectionOptions(input.connection),
			concurrency: input.concurrency,
			telemetry: queueTelemetry,
		},
	);
	if (input.onFailed) worker.on('failed', input.onFailed);
	return worker;
};

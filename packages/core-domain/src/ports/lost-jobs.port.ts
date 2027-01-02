import type { MediaJob } from './media-job-queue.port';

/**
 * The Redis safety net (owner pick R3-D a): MongoDB holds every fact, Redis only the queue. When a job is lost (a
 * Redis failover, a Redis wiped, an enqueue that failed while Redis was away, a worker stopped mid-job), the record
 * still says the work is waiting, and these ports let the worker find it and queue it again under the same key.
 */

/** What the queue holds under one job's key. */
export type QueuedJobState =
	/** Waiting, delayed or running: the work will happen, nothing to do. */
	| { readonly state: 'live' }
	/** Ran and ended (done or failed for good) at `finishedAt`; its history is still kept. */
	| { readonly state: 'finished'; readonly finishedAt: string }
	/** Nothing under the key: never queued, lost, or its history already cleared. */
	| { readonly state: 'missing' };

/** The media queue as the safety net sees it. */
export interface MediaJobPresencePort {
	/** What the queue holds for this job's key. */
	jobState(job: MediaJob): Promise<QueuedJobState>;
	/** Queues the job again under its key: a finished one is cleared first; one waiting or running absorbs it. */
	remake(job: MediaJob): Promise<void>;
}

/** A photo or swatch cut whose record says it waits for the worker. */
export interface WaitingMediaAsset {
	readonly assetId: string;
	/** A swatch cut: its job (`cut`) cuts the square from the photo first. */
	readonly cut: boolean;
	/** The record's last change; a reset applies only if nothing changed it since. */
	readonly changedAt: string;
	/** How many times a worker took it (each take counts one). */
	readonly attempts: number;
}

/** A photo with a Replace waiting (`queued`) or being made (`making`). */
export interface WaitingMediaReplace {
	readonly assetId: string;
	readonly phase: 'queued' | 'making';
	readonly changedAt: string;
	/** When the Replace was asked for. */
	readonly startedAt: string;
	/** How often it was put back before, each time because a worker stopped in the middle of it. */
	readonly stops: number;
}

/** The records that say media work is waiting (MongoDB), read in small batches, oldest first. */
export interface MediaWaitingWorkPort {
	/** Photos and cuts no worker has taken yet (`queued`), unchanged since before `before`. */
	queuedAssets(before: string, limit: number): Promise<WaitingMediaAsset[]>;
	/** Photos and cuts a worker took (`processing`) and never finished, unchanged since before `before`. */
	processingAssets(before: string, limit: number): Promise<WaitingMediaAsset[]>;
	/**
	 * Photos and cuts that are ready but have a version waiting to be made (asked for on a photo that has others, or a cut
	 * whose photo was replaced), unchanged since before `before`.
	 */
	versionsWaiting(before: string, limit: number): Promise<WaitingMediaAsset[]>;
	/** Back to `queued`, if still `processing` and unchanged since `changedAt`. False when something moved it. */
	requeueProcessing(assetId: string, changedAt: string): Promise<boolean>;
	/**
	 * Ends it with `reason`, if it isn't ready and unchanged since `changedAt`: the versions being made as `failed`, and the photo
	 * too, unless it was ready before: that one is ready again, with the pictures it had.
	 */
	failProcessing(assetId: string, changedAt: string, reason: string): Promise<boolean>;
	/** Replaces waiting or being made, unchanged since before `before`. */
	replacingAssets(before: string, limit: number): Promise<WaitingMediaReplace[]>;
	/** Back to `queued`, with one stop more, if still `making` and unchanged since `changedAt`. */
	requeueReplace(assetId: string, changedAt: string): Promise<boolean>;
	/** Ends a Replace being made as `failed` with `reason`, if still `making` and unchanged since `changedAt`. */
	failReplace(assetId: string, changedAt: string, reason: string): Promise<boolean>;
	/** .zip downloads still being made, asked for between `after` and `before`. */
	zipsBeingMade(after: string, before: string, limit: number): Promise<string[]>;
}

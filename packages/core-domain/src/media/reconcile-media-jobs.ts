import type {
	MediaJobPresencePort,
	MediaWaitingWorkPort,
	QueuedJobState,
	WaitingMediaAsset,
} from '../ports/lost-jobs.port';
import type { MediaJob } from '../ports/media-job-queue.port';
import type { MediaAssetRepository } from '../ports/media.repository';
import { wasReady } from './process-asset';
import { ZIP_KEEP_HOURS } from './zip';

/**
 * How long a record must sit unchanged before the safety net looks at it: the API writes `queued` a moment before it
 * queues the job, and a worker writes `processing` a moment after it takes one.
 */
export const LOST_JOB_GRACE_MS = 2 * 60_000;
/** A photo or a Replace a worker took this many times and never finished ends as failed (the queue itself tries 5 times). */
export const LOST_JOB_MAX_TAKES = 5;
/** A Replace lost while being made is queued again for an hour after it was asked for, then ends as failed. */
export const LOST_REPLACE_RETRY_MS = 60 * 60_000;
/** The reason shown on work the safety net ended: a worker stopped in the middle of it, too often or too long ago. */
export const WORKER_STOPPED = 'worker_stopped';
/** Records read per kind on each pass; the next pass takes the rest. */
export const LOST_JOB_BATCH = 100;

type ReprocessReason = Extract<MediaJob, { type: 'reprocess' }>['reason'];
/** Every reprocess reason (a record lists them all, so a new reason cannot be missed here). */
const REPROCESS_REASONS: Record<ReprocessReason, true> = {
	ladder: true,
	slug: true,
	primary: true,
	manual: true,
	versions: true,
};

export interface ReconcileMediaJobsDeps {
	waiting: MediaWaitingWorkPort;
	jobs: MediaJobPresencePort;
	now: () => Date;
}

export interface ReconcileMediaJobsResult {
	/** Jobs queued again for work no worker had taken. */
	remade: number;
	/** Work a worker took and lost, put back in the queue. */
	requeued: number;
	/** Work ended as failed: taken too many times (photos) or asked for too long ago (Replaces). */
	failed: number;
}

/** The job that takes a waiting photo or cut. */
const takeJob = (asset: WaitingMediaAsset): MediaJob =>
	asset.cut ? { type: 'cut', assetId: asset.assetId } : { type: 'process', assetId: asset.assetId };

/** The job that makes the versions waiting on a photo that is ready, and a cut's again after its photo was replaced. */
const versionsJob = (asset: WaitingMediaAsset): MediaJob =>
	asset.cut ? takeJob(asset) : { type: 'reprocess', assetId: asset.assetId, reason: 'versions' };

/** Every job that may hold a photo in `processing`. */
const holdingJobs = (asset: WaitingMediaAsset): MediaJob[] => [
	takeJob(asset),
	...(Object.keys(REPROCESS_REASONS) as ReprocessReason[]).map((reason): MediaJob => ({
		type: 'reprocess',
		assetId: asset.assetId,
		reason,
	})),
];

/**
 * Waiting work needs its job again when the queue holds nothing under its key, or only a run that ended before the
 * record was last changed (that run belonged to an earlier request; this one was swallowed or lost). A run that ended
 * after the change saw this request and left it as it is: queuing it again would only repeat that.
 */
const needsJob = (state: QueuedJobState, changedAt: string): boolean =>
	state.state === 'missing' || (state.state === 'finished' && Date.parse(state.finishedAt) < Date.parse(changedAt));

const anyLive = async (jobs: MediaJobPresencePort, candidates: readonly MediaJob[]): Promise<boolean> => {
	for (const job of candidates) if ((await jobs.jobState(job)).state === 'live') return true;
	return false;
};

/**
 * The media queue's safety net (owner pick R3-D a): every record that says media work waits, but whose job the queue
 * no longer holds, is queued again under the job's own key, so it is never doubled. Run every few minutes by one
 * worker copy; a pass reads at most `limit` records of each kind.
 *
 * - Photos and cuts no worker took: queued again.
 * - Photos and cuts a worker took and never finished (it stopped, or its job was lost): put back to `queued` and
 *   queued again, up to `LOST_JOB_MAX_TAKES` takes; then ended as failed. Put back, they have the worker to themselves.
 * - Versions waiting on a photo that is ready: queued again, unless a job that holds the photo is there, which makes them too.
 * - Replaces waiting: queued again. Replaces being made whose job is gone: queued again, as many takes as a photo has and
 *   for an hour after they were asked for, then ended as failed (the photo keeps its old pictures, and the person can press
 *   Replace again).
 * - .zip downloads still being made within their 24 hours whose job is gone: queued again.
 *
 * Every reset is conditional on the record being unchanged since it was read, so a worker finishing at that moment
 * always wins.
 */
export async function reconcileMediaJobs(
	deps: ReconcileMediaJobsDeps,
	limit = LOST_JOB_BATCH,
): Promise<ReconcileMediaJobsResult> {
	const now = deps.now().getTime();
	const before = new Date(now - LOST_JOB_GRACE_MS).toISOString();
	const result: ReconcileMediaJobsResult = { remade: 0, requeued: 0, failed: 0 };

	for (const asset of await deps.waiting.queuedAssets(before, limit)) {
		const job = takeJob(asset);
		if (!needsJob(await deps.jobs.jobState(job), asset.changedAt)) continue;
		await deps.jobs.remake(job);
		result.remade += 1;
	}

	for (const asset of await deps.waiting.processingAssets(before, limit)) {
		if (await anyLive(deps.jobs, holdingJobs(asset))) continue;
		if (asset.attempts >= LOST_JOB_MAX_TAKES) {
			if (await deps.waiting.failProcessing(asset.assetId, asset.changedAt, WORKER_STOPPED)) result.failed += 1;
			continue;
		}
		if (!(await deps.waiting.requeueProcessing(asset.assetId, asset.changedAt))) continue;
		await deps.jobs.remake(takeJob(asset));
		result.requeued += 1;
	}

	for (const asset of await deps.waiting.versionsWaiting(before, limit)) {
		if (await anyLive(deps.jobs, holdingJobs(asset))) continue;
		const job = versionsJob(asset);
		if (!needsJob(await deps.jobs.jobState(job), asset.changedAt)) continue;
		await deps.jobs.remake(job);
		result.remade += 1;
	}

	for (const replace of await deps.waiting.replacingAssets(before, limit)) {
		const job: MediaJob = { type: 'replace', assetId: replace.assetId };
		const state = await deps.jobs.jobState(job);
		if (replace.phase === 'queued') {
			if (!needsJob(state, replace.changedAt)) continue;
			await deps.jobs.remake(job);
			result.remade += 1;
			continue;
		}
		if (state.state === 'live') continue;
		const takes = replace.stops + 1;
		if (takes >= LOST_JOB_MAX_TAKES || now - Date.parse(replace.startedAt) > LOST_REPLACE_RETRY_MS) {
			if (await deps.waiting.failReplace(replace.assetId, replace.changedAt, WORKER_STOPPED)) result.failed += 1;
			continue;
		}
		if (!(await deps.waiting.requeueReplace(replace.assetId, replace.changedAt))) continue;
		await deps.jobs.remake(job);
		result.requeued += 1;
	}

	const zipsFrom = new Date(now - ZIP_KEEP_HOURS * 3_600_000).toISOString();
	for (const zipId of await deps.waiting.zipsBeingMade(zipsFrom, before, limit)) {
		const job: MediaJob = { type: 'zip', zipId };
		if ((await deps.jobs.jobState(job)).state !== 'missing') continue;
		await deps.jobs.remake(job);
		result.remade += 1;
	}

	return result;
}

/**
 * A photo or cut whose job failed for good, with its reason: its versions don't stay "being made", which would keep any other from
 * being added, and one that was ready before is ready again. One a worker still holds is the safety net's. Answers whether it had
 * to be settled.
 */
export async function settleFailedPhoto(
	deps: { assets: Pick<MediaAssetRepository, 'findById'>; waiting: Pick<MediaWaitingWorkPort, 'failProcessing'> },
	assetId: string,
	reason: string,
): Promise<boolean> {
	const photo = await deps.assets.findById(assetId);
	// A cut waits as `queued` until its square is cut.
	const ended = photo?.processing.state === 'failed' || (photo?.processing.state === 'queued' && !!photo.cutFrom);
	if (!photo?.updatedAt || !ended) return false;
	if (!wasReady(photo) && !photo.versions?.some((version) => version.state === 'making')) return false;
	return deps.waiting.failProcessing(assetId, photo.updatedAt, reason);
}

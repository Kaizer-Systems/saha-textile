import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
	type FileDeletions,
	type FilesThatGo,
	type FilesToDelete,
	type MediaAssetRepository,
	type MediaJob,
	type MediaJobQueuePort,
	type TransactionContext,
	WARM_AFTER_MS,
	type WaitingMessage,
	wearsItsName,
} from '@saha-textile/core-domain';

import { MEDIA_ASSET_REPOSITORY, MEDIA_JOB_QUEUE } from './tokens';
import { WaitingMessages, type WaitingMessageOutcome } from './waiting-messages';

/** Work for the image worker that follows a save and that no saved record tells of. */
export type FollowingMediaJob =
	/** A product's first photo gets the sizes only such a photo needs. */
	| { type: 'reprocess'; assetId: string; reason: 'primary' }
	/** A photo's files are made again under the web file name a save gave it. */
	| { type: 'reprocess'; assetId: string; reason: 'slug' }
	/** A swatch cut a save replaced goes, once nothing uses it. */
	| { type: 'drop-cut'; assetId: string }
	/** The CDN forgets the addresses of a file made private. */
	| { type: 'purge'; assetId: string; urls: string[] }
	/** The files of a record that went with the save; `notBefore` when somebody may still be sending one of them. */
	| (FilesToDelete & { notBefore?: string })
	/** The shop is asked for a page just after a switch on it. */
	| Extract<MediaJob, { type: 'page-warm' }>;

/** Work whose own record says that it waits: an upload, a cut, a version, a Replace, a .zip. */
export type RecordedMediaJob =
	| Extract<MediaJob, { type: 'process' | 'cut' | 'drop-cut' | 'replace' | 'zip' }>
	| { type: 'reprocess'; assetId: string; reason: 'versions' };

/** Of use however late it is done: a Redis that is away for a long weekend loses none. */
const KEPT_MS = 30 * 24 * 3_600_000;

const logger = new Logger('WaitingMediaJobs');

/**
 * Asks the image worker for work that a saved record tells of. The save stands whatever happens here: a job that Redis
 * doesn't take is found by the worker's safety net, or by the sweep of the cuts nothing uses, so whoever saved is told
 * that it is saved. Only for these kinds: nothing would ever find the others (`WaitingMediaJobs`).
 */
export const askWorker = async (queue: MediaJobQueuePort, job: RecordedMediaJob): Promise<void> => {
	await queue.enqueue(job).catch((error: unknown) => {
		logger.warn(`${job.type} ${'zipId' in job ? job.zipId : job.assetId} waits: ${(error as Error).message}`);
	});
};

/**
 * Where a job waits. Asked for again before it is handed over, a photo's is still one row, and so is a page's for one
 * moment. Files and addresses get a row of their own each time: a file made public and private again has to be forgotten
 * again, and the copy that handed the first request over must not take the second one off.
 */
const rowOf = (job: FollowingMediaJob): WaitingMessage => {
	const row = (place: string, recordId: string, more: Pick<WaitingMessage, 'about' | 'files'>): WaitingMessage => ({
		id: `media_job:${place}`,
		kind: 'media_job',
		recordId,
		...more,
	});
	const { type } = job;
	switch (type) {
		case 'reprocess':
			return row(`${job.reason}:${job.assetId}`, job.assetId, { about: { type, reason: job.reason } });
		case 'drop-cut':
			return row(`${type}:${job.assetId}`, job.assetId, { about: { type } });
		case 'page-warm':
			return row(`${type}:${job.pageType}:${job.at}`, job.pageType, { about: { type, at: job.at } });
		case 'purge':
			return row(`${type}:${randomUUID()}`, job.assetId, {
				about: { type },
				files: { keys: [], urls: job.urls },
			});
		case 'delete-objects': {
			const { keys, urls, notBefore } = job;
			const about = { type, ...(notBefore ? { notBefore } : {}) };
			return row(`${type}:${randomUUID()}`, keys[0] as string, { about, files: { keys, urls } });
		}
	}
};

/**
 * Jobs for the image worker that follow a save. Redis takes them there, and it may be away: so each is written down in
 * the save's own step (`keep`) and handed over right after it (`send`), as the messages are that follow a change
 * (`WaitingMessages`). One that Redis doesn't take waits, and the round hands it over within about a minute of Redis
 * being back. A job whose record says itself that it waits (an upload, a Replace, a .zip) needs no row (`askWorker`).
 *
 * A row may be handed over twice, when the copy that did it stops before taking it off. The second time does nothing:
 *
 * - the main photo's sizes: the run that makes them has marked the photo, so they aren't asked for again; while the
 *   first job still waits, the queue keeps one of them;
 * - a new web file name: a photo whose files all carry the name its record has isn't asked for again, and the worker asks
 *   the same before it makes any (`giveNewName`);
 * - a cut that goes, and files that go: they have gone;
 * - an address the CDN has forgotten: it forgets it once more, and the next visitor is told the file is private;
 * - a page asked for after a switch: the queue keeps one job for each page and moment, and asking changes nothing.
 */
@Injectable()
export class WaitingMediaJobs implements FilesThatGo {
	constructor(
		private readonly waiting: WaitingMessages,
		@Inject(MEDIA_JOB_QUEUE) private readonly queue: MediaJobQueuePort,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly assets: Pick<MediaAssetRepository, 'findById'>,
	) {
		waiting.onSend('media_job', (row) => this.handOver(row));
	}

	/** Writes the jobs down in the step of the save they follow (`context`), and answers what `send` takes after it. */
	async keep(
		jobs: readonly FollowingMediaJob[],
		context: TransactionContext | undefined,
	): Promise<readonly WaitingMessage[]> {
		const rows = jobs.map(rowOf);
		for (const row of rows) await this.waiting.keep(row, context ?? {}, KEPT_MS);
		return rows;
	}

	/** What removes records in a step asks here for their files, and the `rows` are sent after the step. */
	deletionsIn(context: TransactionContext | undefined): { queue: FileDeletions; rows: WaitingMessage[] } {
		const rows: WaitingMessage[] = [];
		return {
			rows,
			// Kept with the records' removal, so the job needn't wait to see whether they went.
			queue: { enqueue: async (job) => void rows.push(...(await this.keep([job], context))) },
		};
	}

	/** Hands them over at once, all together, so that with Redis away the answer waits for its one limit once. */
	async send(rows: readonly WaitingMessage[]): Promise<void> {
		await Promise.all(rows.map((row) => this.waiting.send(row)));
	}

	private async handOver(row: WaitingMessage): Promise<WaitingMessageOutcome> {
		const job = await this.jobOf(row);
		if (!job) return 'done';
		const { notBefore } = row.about;
		const until = (moment: string) => Math.max(0, Date.parse(moment) - Date.now());
		let wait: { delayMs: number } | undefined;
		if (job.type === 'page-warm') wait = { delayMs: until(job.at) + WARM_AFTER_MS };
		else if (notBefore) wait = { delayMs: until(notBefore) };
		const asked = wait ? this.queue.enqueue(job, wait) : this.queue.enqueue(job);
		return asked.then(
			() => 'done',
			() => 'held',
		);
	}

	/** What is still to do, as the record stands now. */
	private async jobOf({ recordId, about, files }: WaitingMessage): Promise<MediaJob | null> {
		const type = about['type'] as FollowingMediaJob['type'];
		const [keys, urls] = [[...(files?.keys ?? [])], [...(files?.urls ?? [])]];
		switch (type) {
			case 'drop-cut':
				return { type, assetId: recordId };
			case 'purge':
				return { type, urls };
			case 'delete-objects':
				return { type, keys, urls };
			case 'page-warm':
				return { type, pageType: recordId, at: about['at'] as string };
			case 'reprocess':
				return this.runOf(recordId, about['reason'] as 'primary' | 'slug');
		}
	}

	private async runOf(assetId: string, reason: 'primary' | 'slug'): Promise<MediaJob | null> {
		const photo = await this.assets.findById(assetId);
		if (!photo) return null;
		const made = reason === 'primary' ? photo.servesAsPrimary : wearsItsName(photo);
		return made ? null : { type: 'reprocess', assetId, reason };
	}
}

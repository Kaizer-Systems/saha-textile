import { Inject, Injectable } from '@nestjs/common';
import type {
	MediaAssetRepository,
	MediaJob,
	MediaJobQueuePort,
	TransactionContext,
	WaitingMessage,
} from '@saha-textile/core-domain';

import { MEDIA_ASSET_REPOSITORY, MEDIA_JOB_QUEUE } from './tokens';
import { WaitingMessages, type WaitingMessageOutcome } from './waiting-messages';

/** Work for the image worker that follows a save and that no saved record tells of. */
export type FollowingMediaJob =
	/** A product's first photo gets the sizes only such a photo needs. */
	| { type: 'reprocess'; assetId: string; reason: 'primary' }
	/** A swatch cut a save replaced goes, once nothing uses it. */
	| { type: 'drop-cut'; assetId: string };

/** The same place from every save and every copy: asked for again before it is handed over, it is still one row. */
const rowOf = ({ type, assetId }: FollowingMediaJob): WaitingMessage => ({
	id: `media_job:${type}:${assetId}`,
	kind: 'media_job',
	recordId: assetId,
	about: { type },
});

/**
 * Jobs for the image worker that follow a save. Redis takes them there, and it may be away: so each is written down in
 * the save's own step (`keep`) and handed over right after it (`send`), as the messages are that follow a change
 * (`WaitingMessages`). One that Redis doesn't take waits, and the round hands it over within about a minute of Redis
 * being back. A job whose record says itself that it waits (an upload, a Replace, a .zip) needs no row: the worker's
 * safety net finds it.
 *
 * A row may be handed over twice, when the copy that did it stops before taking it off. The second time does nothing:
 *
 * - the main photo's sizes: the run that makes them has marked the photo, so they aren't asked for again; while the
 *   first job still waits, the queue keeps one of them;
 * - a cut that goes: it has gone.
 */
@Injectable()
export class WaitingMediaJobs {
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
		for (const row of rows) await this.waiting.keep(row, context ?? {});
		return rows;
	}

	/** Hands them over at once, all together, so that with Redis away the answer waits for its one limit once. */
	async send(rows: readonly WaitingMessage[]): Promise<void> {
		await Promise.all(rows.map((row) => this.waiting.send(row)));
	}

	private async handOver(row: WaitingMessage): Promise<WaitingMessageOutcome> {
		const job = await this.jobOf(row);
		if (!job) return 'done';
		return this.queue.enqueue(job).then(
			() => 'done',
			() => 'held',
		);
	}

	/** What is still to do, as the record stands now. */
	private async jobOf({ recordId: assetId, about }: WaitingMessage): Promise<MediaJob | null> {
		if (about['type'] === 'drop-cut') return { type: 'drop-cut', assetId };
		const photo = await this.assets.findById(assetId);
		return photo && !photo.servesAsPrimary ? { type: 'reprocess', assetId, reason: 'primary' } : null;
	}
}

import type { MediaJobHandlers, MediaQueueJob } from '@saha-textile/adapters-queue-bullmq';
import { FILES_WAIT_MS, type JobRow, PhotoBusy, type WaitingMessageRepository } from '@saha-textile/core-domain';

import { maskPersonalData } from '../infra/log-masking';
import { STUCK_AGAIN_MS } from '../infra/waiting-messages';

type Rows = Pick<WaitingMessageRepository, 'remove' | 'lookAgain' | 'stuck'>;

const rowOf = (job: MediaQueueJob | undefined): JobRow | undefined => (job && 'waits' in job ? job.waits : undefined);

/**
 * The worker's side of a job that was written down with the save it follows (`WaitingMediaJobs`): its row goes once the
 * work is done, and not before. So a job that Redis loses on the way is asked for again, and the second time does nothing.
 *
 * - Files that wait for a photo being made: the row is looked at again in five minutes, and so is a new web file name
 *   that waits for one.
 * - A photo another run has: the row stays, and the round looks an hour after the job was handed over what is left to do.
 * - A row that can't be taken off is found by that round as well. The work isn't done again for it here.
 */
export function rowsGoWithTheirJobs(
	handlers: MediaJobHandlers,
	rows: Rows,
	warn: (message: string) => void,
): MediaJobHandlers {
	const told = (row: JobRow, change: Promise<void>): Promise<void> =>
		change.catch((error: unknown) => warn(`${row.id} is looked at again: ${String(error)}`));
	const withRow =
		(run: (job: MediaQueueJob) => Promise<unknown>) =>
		async (job: MediaQueueJob): Promise<unknown> => {
			const row = rowOf(job);
			if (!row) return run(job);
			try {
				const became = await run(job);
				const { status, waiting } = Object(became) as { status?: unknown; waiting?: unknown };
				if (waiting) await told(row, rows.lookAgain(row, FILES_WAIT_MS));
				else if (status !== 'not_claimed') await told(row, rows.remove(row.id, row.request));
				return became;
			} catch (error) {
				if (!(error instanceof PhotoBusy)) throw error;
				await told(row, rows.lookAgain(row, FILES_WAIT_MS));
				return { status: 'busy' };
			}
		};
	return Object.fromEntries(
		Object.entries(handlers).map(([type, run]) => [type, withRow(run as (job: MediaQueueJob) => Promise<unknown>)]),
	) as MediaJobHandlers;
}

/** After a job's last try: its row says that it is stuck and why, and is tried again a day later. */
export async function rowIsStuck(rows: Rows, job: MediaQueueJob, error: Error): Promise<void> {
	const row = rowOf(job);
	// Kept in the database: an error's text can carry an address or a key.
	if (row) await rows.stuck(row, maskPersonalData(error.message).slice(0, 300), STUCK_AGAIN_MS);
}

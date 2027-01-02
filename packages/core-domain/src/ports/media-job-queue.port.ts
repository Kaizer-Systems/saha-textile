import type { EmailPicture } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';
import type { JobRow, WaitingMessage } from './waiting-message.repository';

/**
 * One photo or file on its way out: its record's id and since when it was in Trash, its stored objects, the public
 * addresses the CDN may hold, and its email pictures, which stay and are noted for Clean up once the photo has gone.
 */
export interface DeletedMedia {
	id: string;
	trashedAt: string;
	keys: string[];
	urls: string[];
	emailPictures: EmailPicture[];
}

/**
 * Background media work. Each job is idempotent: running it twice leaves the same state. `waits` names the row of a job that
 * was written down with the save it follows: the worker takes it off once the work is done.
 */
export type MediaJob = MediaWork & { waits?: JobRow };

type MediaWork =
	/** Decode, validate, and render every role for a freshly uploaded asset. */
	| { type: 'process'; assetId: string }
	/**
	 * Re-render stale roles (ladder edit, slug change, primary-only roles on promotion); for a photo with versions,
	 * make the versions asked for and any missing per-photo pictures (`versions`).
	 */
	| { type: 'reprocess'; assetId: string; reason: 'ladder' | 'slug' | 'primary' | 'manual' | 'versions' }
	/** Replace (media step 3b): remake every version from the new original, then swap it in. */
	| { type: 'replace'; assetId: string }
	/** A swatch cut (brief P11): cut its square from the photo's original, then make its swatch sizes. */
	| { type: 'cut'; assetId: string }
	/** A swatch cut replaced on a value: deleted for good, with its files, once nothing uses it. */
	| { type: 'drop-cut'; assetId: string }
	/**
	 * Photos deleted for good: the records of those still in Trash as they were (should the request have stopped before
	 * it removed them), then each one's stored files and their public URLs at the CDN. A photo put back meanwhile keeps
	 * all. `action` and `by` (null: the nightly Trash purge) are for the line of the records the worker removes.
	 */
	| { type: 'delete-media'; photos: DeletedMedia[]; action?: string; by?: string | null }
	/**
	 * Delete storage objects as far as no record names them, then purge their public URLs from the CDN (`deleteFiles`).
	 * Queued before the record goes, it waits `FILES_WAIT_MS`: a record still there then keeps its files.
	 */
	| { type: 'delete-objects'; keys: string[]; urls: string[] }
	| { type: 'purge'; urls: string[] }
	/** Admin's "Refresh now": the daily YouTube refresh, run at once. */
	| { type: 'youtube-refresh' }
	/** A folder download (media step 5, A30): the .zip is written into Spaces, file by file. */
	| { type: 'zip'; zipId: string }
	/** Page Builder words check (SG-1): measure the nine word spots of one photo version, once. */
	| { type: 'word-spots'; assetId: string; versionId: string }
	/** Page Builder FX-8: just after a switch at `at`, ask the shop for the page in each shop language. */
	| { type: 'page-warm'; pageType: string; at: string };

/** Stored files to delete, with their public addresses. */
export type FilesToDelete = Extract<MediaJob, { type: 'delete-objects' }>;

/** Who is asked for the files of a record that goes: the queue itself, or the step that removes the record. */
export interface FileDeletions {
	enqueue(job: FilesToDelete, options?: { delayMs?: number }): Promise<void>;
}

/**
 * Files that go with their records: written down in the step that removes these (`deletionsIn`) and handed to the worker
 * after it (`send`). So a stop leaves no record without its files, and no file without its record.
 */
export interface FilesThatGo {
	deletionsIn(context: TransactionContext | undefined): { queue: FileDeletions; rows: readonly WaitingMessage[] };
	send(rows: readonly WaitingMessage[]): Promise<void>;
}

/**
 * Enqueue port for media jobs (`MediaJobQueuePort`), implemented with BullMQ + Redis at the
 * edge. Core enqueues and returns; the worker process runs the matching use case.
 */
export interface MediaJobQueuePort {
	/** Refused in the API when the queue doesn't answer in time, so that no request waits for Redis. */
	enqueue(job: MediaJob, options?: { delayMs?: number }): Promise<void>;
}

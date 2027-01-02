import {
	type GiftCardDesignRepository,
	type StoragePort,
	TRASH_PURGE_BATCH,
	UNFINISHED_UPLOAD_HOURS,
} from '@saha-textile/core-domain';

/** Where the browser puts a design's picture before it is saved. */
export const GIFT_CARD_UPLOADS = 'gift-cards/uploads/';

/** False for a file of unknown age: it can be saved, and is never swept. */
const olderThan = (hours: number, storedAt: Date | undefined, now: Date): boolean =>
	!!storedAt && now.getTime() - storedAt.getTime() > hours * 3_600_000;

/**
 * Whether an upload is too old for a design's save. That is an hour before the sweep takes it, so a save that began in
 * time has its file until it is done, however the two fall together and on whichever server.
 */
export const tooOldToSave = (storedAt: Date | undefined, now: Date): boolean =>
	olderThan(UNFINISHED_UPLOAD_HOURS - 1, storedAt, now);

export interface UnusedUploadsDeps {
	storage: Pick<StoragePort, 'listKeys' | 'delete'>;
	designs: Pick<GiftCardDesignRepository, 'namesFile'>;
	record: (action: string, metadata: Record<string, unknown>) => Promise<unknown>;
}

/**
 * Deletes the pictures uploaded for a gift card design that no save took, a day after they were stored: the form was closed, or
 * its save refused. Nothing outside their folder, and none a design names, asked right before it goes. Two runs at once
 * delete the same files, which is no error. Returns how many went.
 */
export async function sweepUnusedUploads({ storage, designs, record }: UnusedUploadsDeps, now: Date): Promise<number> {
	const files: string[] = [];
	try {
		for await (const { key, storedAt } of storage.listKeys(GIFT_CARD_UPLOADS)) {
			if (!olderThan(UNFINISHED_UPLOAD_HOURS, storedAt, now) || (await designs.namesFile(key))) continue;
			await storage.delete(key);
			if (files.push(key) === TRASH_PURGE_BATCH) break;
		}
	} finally {
		// Also when storage stopped answering half way: the line says what has gone by then.
		if (files.length) await record('media.unfinished_swept', { files });
	}
	return files.length;
}

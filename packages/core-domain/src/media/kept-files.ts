import type { ImageDerivative, MediaAsset, MediaKeptFiles } from '@saha-textile/contracts';

import type { MediaJobQueuePort } from '../ports/media-job-queue.port';
import type { MediaAssetRepository } from '../ports/media.repository';
import type { StoragePort } from '../ports/storage.port';
import { isEmailPictureKey } from './storage-keys';

/**
 * Files a photo no longer shows, listed on its record (`keptFiles`) until they are deleted: those a Replace left, for 7
 * days, and those nobody needs any more, at once. A file a run is about to write is listed too until the photo shows it. The list is written with the change that leaves them, so a stop right
 * after it loses no file: the daily sweep goes through the lists.
 */

/** An entry for files that go at once; null when there are none. */
export const keptNow = (
	files: readonly ImageDerivative[],
	originalStorageKey: string | null,
	now: Date,
): MediaKeptFiles | null => {
	const keys = [...files.map((row) => row.storageKey), ...(originalStorageKey ? [originalStorageKey] : [])];
	if (!keys.length) return null;
	const bytes = files.reduce((sum, row) => sum + row.byteSize, 0);
	return { keys, bytes, deleteAfter: now.toISOString(), reason: 'removed' };
};

/**
 * The files of an entry that may be deleted. Email pictures a Replace left stay for good (R6-1); one a run wrote and
 * never finished (`removed`) was in no email, and the deletion asks Clean up's list once more.
 */
export const keysThatGo = (row: MediaKeptFiles): string[] =>
	row.keys.filter((key) => row.reason === 'removed' || !isEmailPictureKey(key));

/** Every stored file a photo shows or is about to show: these are never deleted by the kept-files sweep. */
function liveKeys(asset: Pick<MediaAsset, 'originalStorageKey' | 'derivatives' | 'replacing'>): Set<string> {
	const keys = new Set(asset.derivatives.map((row) => row.storageKey));
	if (asset.originalStorageKey) keys.add(asset.originalStorageKey);
	if (asset.replacing?.key) keys.add(asset.replacing.key);
	return keys;
}

export interface KeptFilesDeps {
	assets: Pick<MediaAssetRepository, 'dropKept'>;
	queue: Pick<MediaJobQueuePort, 'enqueue'>;
	storage: Pick<StoragePort, 'getUrl'>;
}

/** One photo's kept files whose day has come are sent for deletion, then forgotten. */
export const deleteKeptDue = async (deps: KeptFilesDeps, asset: MediaAsset, now: Date): Promise<void> => {
	const before = now.toISOString();
	const rows = (asset.keptFiles ?? []).filter((row) => row.deleteAfter <= before);
	if (!rows.length) return;
	// A file the photo shows again (same bytes, same address) stays, whatever the list says.
	const live = liveKeys(asset);
	const keys = rows.flatMap(keysThatGo).filter((key) => !live.has(key));
	if (keys.length) {
		const pictures = keys.filter((key) => !/\/original[.-]/.test(key));
		await deps.queue.enqueue({
			type: 'delete-objects',
			keys,
			urls: asset.visibility === 'public' ? pictures.map((key) => deps.storage.getUrl(key)) : [],
		});
	}
	await deps.assets.dropKept(asset.id, before);
};

/**
 * The daily sweep (decision 11): files kept after a Replace whose 7 days are over are sent for deletion, then
 * forgotten. Answers how many photos it cleared.
 */
export const sweepKeptFiles = async (
	deps: KeptFilesDeps & { assets: Pick<MediaAssetRepository, 'listKeptDue'> },
	now: Date,
	limit = 200,
): Promise<number> => {
	const due = await deps.assets.listKeptDue(now.toISOString(), limit);
	for (const asset of due) await deleteKeptDue(deps, asset, now);
	return due.length;
};

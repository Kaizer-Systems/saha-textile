import type { MediaAsset } from '@saha-textile/contracts';

import type { CdnPurgePort } from '../ports/cdn-purge.port';
import type { MediaJob, MediaJobQueuePort } from '../ports/media-job-queue.port';
import type { MediaAssetRepository } from '../ports/media.repository';
import type { SiteSettingsRepository } from '../ports/site-settings.repository';
import type { StoragePort } from '../ports/storage.port';

/** A photo's pictures are being made: its files wait this long before they are asked about again. */
export const FILES_WAIT_MS = 5 * 60_000;

/** The photo a stored file belongs to; null for a file of no photo. */
const photoOf = (key: string): string | null => /^media\/(?:email\/)?([^/]+)\//.exec(key)?.[1] ?? null;

/**
 * Every stored file a photo's record names: what it shows, its original, a new photo being uploaded, and what a Replace left
 * until its day comes. The new photo of a Replace that failed is not among them.
 */
export function filesNamed(asset: MediaAsset, now: Date): Set<string> {
	return new Set(
		[
			asset.originalStorageKey,
			asset.replacing?.phase === 'uploading' ? asset.replacing.key : null,
			asset.hlsPlaylistKey,
			...asset.derivatives.map((row) => row.storageKey),
			...asset.renditions.map((row) => row.storageKey),
			...(asset.keptFiles ?? []).flatMap((row) => (Date.parse(row.deleteAfter) > now.getTime() ? row.keys : [])),
		].filter((key): key is string => !!key),
	);
}

/** Files are being written for this photo that its record doesn't name yet. */
const beingMade = (asset: MediaAsset): boolean =>
	asset.processing.state === 'queued' ||
	asset.processing.state === 'processing' ||
	asset.replacing?.phase === 'queued' ||
	asset.replacing?.phase === 'making' ||
	!!asset.versions?.some((version) => version.state === 'making');

export interface DeleteFilesDeps {
	assets: Pick<MediaAssetRepository, 'findManyByIds'>;
	settings: Pick<SiteSettingsRepository, 'get'>;
	storage: Pick<StoragePort, 'deleteMany'>;
	cdn: CdnPurgePort;
	queue: Pick<MediaJobQueuePort, 'enqueue'>;
	now: () => Date;
}

/**
 * The worker's `delete-objects` job: deletes stored files, as far as nothing names them, then clears their addresses at the
 * CDN.
 *
 * A file's address is made of what is in it, so a picture made again alike gets the address it had. A Replace that fails on
 * its last version has written files the photo shows today; a deletion that waited for storage to answer finds a version
 * made again meanwhile. So who names a file is asked here, just before it goes:
 *
 * - a file its photo's record names stays;
 * - files of a photo whose pictures are being made wait until that is done, then they are asked about again;
 * - files of a photo deleted with them (`gone`) go, whatever its record still says;
 * - a video's picture the shop shows stays.
 */
export async function deleteFiles(
	deps: DeleteFilesDeps,
	job: Extract<MediaJob, { type: 'delete-objects' }>,
): Promise<{ deleted: number; kept: number; waiting: number }> {
	const gone = new Set(job.gone);
	const ids = new Set(job.keys.flatMap((key) => photoOf(key) ?? []).filter((id) => !gone.has(id)));
	const photos = new Map(
		(ids.size ? await deps.assets.findManyByIds([...ids]) : []).map((photo) => [photo.id, photo]),
	);
	const feed = job.keys.some((key) => key.startsWith('youtube/')) ? await deps.settings.get('youtube.feed') : null;
	const named = new Set([...(feed?.videos ?? []), ...(feed?.shorts ?? [])].flatMap((row) => row.posterKey ?? []));
	const now = deps.now();
	for (const photo of photos.values()) for (const key of filesNamed(photo, now)) named.add(key);

	const free = job.keys.filter((key) => !named.has(key));
	const waits = (key: string): boolean => {
		const photo = photos.get(photoOf(key) ?? '');
		return !!photo && beingMade(photo);
	};
	const keys = free.filter((key) => !waits(key));
	const later = free.filter(waits);
	if (keys.length) await deps.storage.deleteMany(keys);
	if (job.urls.length) await deps.cdn.purgeUrls(job.urls);
	// Last: a job tried again because storage or the CDN didn't answer hasn't queued these yet.
	if (later.length) await deps.queue.enqueue({ ...job, keys: later }, { delayMs: FILES_WAIT_MS });
	return { deleted: keys.length, kept: job.keys.length - free.length, waiting: later.length };
}

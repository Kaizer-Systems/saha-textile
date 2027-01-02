import type { MediaAsset } from '@saha-textile/contracts';

import type { CdnPurgePort } from '../ports/cdn-purge.port';
import type { EmailPictureRepository } from '../ports/email-picture.repository';
import type { MediaJob, MediaJobQueuePort } from '../ports/media-job-queue.port';
import type { MediaBrowseRepository } from '../ports/media-library.repository';
import type { MediaAssetRepository } from '../ports/media.repository';
import type { StoragePort } from '../ports/storage.port';
import { isEmailPictureKey } from './storage-keys';

/**
 * How long files wait: those of a photo whose pictures are being made, before they are asked about again, and those of a record
 * about to be deleted, until it has gone.
 */
export const FILES_WAIT_MS = 5 * 60_000;

/** How long storage may take over one deletion. */
export const DELETE_WITHIN_MS = 60_000;
/** How long a deletion at most holds back a run that would make the photo's pictures: a minute more than it may take itself. */
export const HOLD_FILES_MS = 2 * DELETE_WITHIN_MS;

/**
 * The photo a stored file belongs to (`media/<photo>/…`, an email picture's `media/email/<photo>/…`); null for a file at any
 * other address, whose owner this job can't ask, and for a folder.
 */
const photoOf = (key: string): string | null =>
	/^media\/(?:email\/)?(?!email\/)([^/]+)\/(?:.*[^/])$/.exec(key)?.[1] ?? null;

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
	assets: Pick<MediaAssetRepository, 'findManyByIds' | 'holdFiles' | 'releaseFiles'> &
		Pick<MediaBrowseRepository, 'whereUsed'>;
	emailPictures: Pick<EmailPictureRepository, 'findByKeys'>;
	storage: Pick<StoragePort, 'deleteMany'>;
	cdn: CdnPurgePort;
	queue: Pick<MediaJobQueuePort, 'enqueue'>;
	now: () => Date;
}

/**
 * The worker's `delete-objects` job: deletes stored files of photos, as far as nothing names them, then clears their addresses
 * at the CDN.
 *
 * A file's address is made of what is in it, so a picture made again alike gets the address it had. A Replace that fails on
 * its last version has written files the photo shows today; a deletion that waited for storage to answer finds a version
 * made again meanwhile. So who names a file is asked here, just before it goes:
 *
 * - a file its photo's record names stays, and so does an email picture that Clean up lists;
 * - a photo's record has gone, and a product, a page, an order or anything else still names the photo: its files stay, as
 *   an order shows its picture by the address it kept;
 * - files of a photo whose pictures are being made wait until that is done, then they are asked about again;
 * - a file at an address this job can't ask about stays. Each of those has its own owner, who deletes it: a video's poster
 *   (`copyYouTubePosters`), a .zip download, a gift card's picture, a signature, the Brand Kit's files.
 *
 * Between the question and the deletion nothing can start to need a file: the photos are held first, and a run that would make
 * their pictures gets its photo once the hold has ended. A run that took its photo before is seen in the record. A deletion
 * storage doesn't answer is given up a minute before its hold runs out, and the job is tried again.
 */
export async function deleteFiles(
	deps: DeleteFilesDeps,
	job: Extract<MediaJob, { type: 'delete-objects' }>,
): Promise<{ deleted: number; kept: number; waiting: number; unknown: string[] }> {
	const unknown = job.keys.filter((key) => !photoOf(key));
	const asked = job.keys.flatMap((key) => {
		const photo = photoOf(key);
		return photo ? [{ key, photo }] : [];
	});
	const ids = [...new Set(asked.map((file) => file.photo))];
	const hold = await deps.assets.holdFiles(ids, HOLD_FILES_MS);
	const photos = new Map((await deps.assets.findManyByIds(ids)).map((photo) => [photo.id, photo]));
	const listed = await deps.emailPictures.findByKeys(asked.map((file) => file.key).filter(isEmailPictureKey));
	const named = new Set(listed.map((row) => row.key));
	const now = deps.now();
	for (const photo of photos.values()) for (const key of filesNamed(photo, now)) named.add(key);
	// An email picture outlives its photo: only Clean up's list speaks for it.
	const used = await deps.assets.whereUsed(ids.filter((id) => !photos.has(id)));
	for (const file of asked) if (used.has(file.photo) && !isEmailPictureKey(file.key)) named.add(file.key);

	const free = asked.filter((file) => !named.has(file.key));
	const inHand = new Set([...photos.values()].filter(beingMade).map((photo) => photo.id));
	const keys = free.flatMap((file) => (inHand.has(file.photo) ? [] : [file.key]));
	const later = free.flatMap((file) => (inHand.has(file.photo) ? [file.key] : []));
	if (keys.length) await deps.storage.deleteMany(keys, { withinMs: DELETE_WITHIN_MS });
	// Not when the deletion failed: storage may still carry it out, so its hold runs out by itself.
	await deps.assets.releaseFiles(ids, hold);
	if (job.urls.length) await deps.cdn.purgeUrls(job.urls);
	// Last: a job tried again because storage or the CDN didn't answer hasn't queued these yet. One with a row isn't queued
	// again: its row stays, and the files are asked about again with it.
	if (later.length && !job.waits) await deps.queue.enqueue({ ...job, keys: later }, { delayMs: FILES_WAIT_MS });
	return { deleted: keys.length, kept: asked.length - free.length, waiting: later.length, unknown };
}

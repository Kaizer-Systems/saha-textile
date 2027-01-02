import type { MediaAsset, MediaFolder } from '@saha-textile/contracts';

import type { CdnPurgePort } from '../ports/cdn-purge.port';
import type { DeletedMedia, MediaJob, MediaJobQueuePort } from '../ports/media-job-queue.port';
import type {
	MediaBrowseRepository,
	MediaFavouriteRepository,
	MediaFolderRepository,
	ShareLinkRepository,
} from '../ports/media-library.repository';
import type { EmailPictureRepository } from '../ports/email-picture.repository';
import type { MediaAssetRepository } from '../ports/media.repository';
import { type OneStepDeps, inOneStep } from '../ports/one-step';
import type { StoragePort } from '../ports/storage.port';
import { FILES_WAIT_MS } from './delete-files';
import { TRASH_DAYS } from './library';
import { emailPicturesLeaving } from './email-pictures';
import { isEmailPictureKey } from './storage-keys';

/** What deleting for good needs; the API and the nightly worker both compose it. */
export interface DeleteForeverDeps extends OneStepDeps {
	folders: MediaFolderRepository;
	files: MediaBrowseRepository;
	assets: MediaAssetRepository;
	stars: MediaFavouriteRepository;
	links: Pick<ShareLinkRepository, 'removeForAssets'>;
	queue: MediaJobQueuePort;
	/** A stored object's public address, so the CDN forgets it too. */
	publicUrl: (key: string) => string;
	/** Writes the audit line (Activity), in the step of what it tells. */
	record: (action: string, metadata: Record<string, unknown>) => Promise<unknown>;
	/** Email pictures of deleted photos are recorded for Clean up, never deleted (R6-1); absent in scripts. */
	emailPictures?: Pick<EmailPictureRepository, 'keep'>;
	/** Who is deleting (null for the nightly Trash purge), for Clean up's “Photo deleted … by”. */
	actor?: string | null;
}

export type DeleteForeverResult =
	{ ok: true; done: number; files: string[]; folders: string[] } | { ok: false; reason: 'not_in_trash' };

/** Every stored object of one file: its original, its picture sizes and its video files. */
export function storedKeys(asset: MediaAsset): string[] {
	// Email pictures are kept for good (R6-1): only Clean up › Email pictures deletes them.
	return [
		asset.originalStorageKey,
		...asset.derivatives.map((row) => row.storageKey),
		...asset.renditions.map((row) => row.storageKey),
		asset.hlsPlaylistKey,
		// Files kept after a Replace (decision 11), and a replacement still on its way in (S7).
		...(asset.keptFiles ?? []).flatMap((row) => row.keys),
		asset.replacing?.key,
	].filter((key): key is string => !!key && !isEmailPictureKey(key));
}

/**
 * The addresses the CDN may hold for a file: picture sizes of a public file, and the original of a
 * public plain file. A photo's original is private and never on the CDN.
 */
export function publicKeys(asset: MediaAsset): string[] {
	if (asset.visibility !== 'public') return [];
	const keys = asset.derivatives.map((row) => row.storageKey).filter((key) => !isEmailPictureKey(key));
	if (asset.kind === 'file' && asset.originalStorageKey) keys.push(asset.originalStorageKey);
	// Kept picture sizes from before a Replace are public too (an original is not, and is left out by its name).
	for (const row of asset.keptFiles ?? []) keys.push(...row.keys.filter((key) => !/\/original[.-]/.test(key)));
	return keys;
}

/**
 * So many photos go with one job. A photo has 30 to 60 files, each with its key and address: about 10 KB. In one job,
 * 5,000 photos were 50 MB of the queue's memory.
 */
export const DELETE_TOGETHER = 100;

function* inGroups(ids: readonly string[]): Generator<string[]> {
	for (let at = 0; at < ids.length; at += DELETE_TOGETHER) yield ids.slice(at, at + DELETE_TOGETHER);
}

/**
 * The records of these photos go, as far as they still lie in Trash as they did, with what hangs on them: stars, share
 * links, and the email pictures noted for Clean up. Runs in its caller's step, which also writes the line of what
 * `removed` names. `gone` are the photos that have no record any more: one that somebody put back meanwhile isn't among
 * them, nor one put back and moved to Trash anew. The request and the worker may both do it: the second finds none to
 * remove and writes no line.
 */
async function removeRecords(
	deps: Pick<DeleteForeverDeps, 'assets' | 'stars' | 'links' | 'emailPictures'>,
	photos: readonly DeletedMedia[],
): Promise<{ gone: DeletedMedia[]; removed: string[] }> {
	const stored = await deps.assets.findManyByIds(photos.map((photo) => photo.id));
	const since = new Map(stored.map((asset) => [asset.id, asset.trashedAt ?? null]));
	const leaving = photos.filter((photo) => since.get(photo.id) === photo.trashedAt);
	const removed = leaving.map((photo) => photo.id);
	if (removed.length) {
		await deps.assets.hardDeleteTrashed(leaving);
		await deps.emailPictures?.keep(leaving.flatMap((photo) => photo.emailPictures));
		await deps.stars.removeTargets('file', removed);
		await deps.links.removeForAssets(removed);
	}
	return { gone: photos.filter((photo) => !since.has(photo.id) || removed.includes(photo.id)), removed };
}

/**
 * Deletes for good what is in Trash: chosen files, and chosen folders with everything inside them that is in Trash.
 * Anything chosen that is not in Trash refuses the whole request.
 *
 * A hundred photos at a time: first the queued job that deletes their files and clears them from the CDN, then, in one
 * step, their records and the line about them; the folders go with the last hundred. Stopped anywhere, a photo is either
 * still whole in Trash or its job is in the queue, and the worker does the rest (`finishDeletion`). Pressed twice, the
 * second finds what the first has left; the same hundred asked for twice is one job.
 */
export async function deleteMediaForever(
	deps: DeleteForeverDeps,
	selection: { fileIds: readonly string[]; folderIds: readonly string[] },
	action = 'media.delete_forever',
): Promise<DeleteForeverResult> {
	const folders = await deps.folders.findManyByIds(selection.folderIds);
	if (folders.some((folder) => !folder.trashedAt)) return { ok: false, reason: 'not_in_trash' };
	/** What is asked for, and since when it is in Trash: one put back while this runs is not that any more. */
	const asked = new Map<string, string>();
	for (const ids of inGroups(selection.fileIds)) {
		for (const file of await deps.assets.findManyByIds(ids)) {
			if (!file.trashedAt) return { ok: false, reason: 'not_in_trash' };
			asked.set(file.id, file.trashedAt);
		}
	}
	const chosen = new Set(asked.keys());
	const folderIds = await withThoseInside(deps, folders);
	// Only what is itself in Trash: a file the website uses never goes there, so it never goes here.
	const inside = folderIds.length ? await deps.files.trashedIn(folderIds) : [];
	for (const file of inside) asked.set(file.id, file.trashedAt);

	const by = deps.actor ?? null;
	const result = { files: [] as string[], folders: [] as string[] };
	// In the order of their ids: a second press makes the same hundreds. Folders without a file are a group of their own.
	const groups = asked.size ? [...inGroups([...asked.keys()].sort())] : [[]];
	for (const [at, ids] of groups.entries()) {
		// Read when their turn has come: what has gone or was put back since stays out.
		const photos = (await deps.assets.findManyByIds(ids))
			.filter((asset) => asset.trashedAt === asked.get(asset.id))
			.map((asset) => ({
				id: asset.id,
				trashedAt: asked.get(asset.id) as string,
				keys: storedKeys(asset),
				urls: publicKeys(asset).map(deps.publicUrl),
				emailPictures: emailPicturesLeaving(asset, new Set(), 'deleted', new Date(), by),
			}));
		if (photos.length) await deps.queue.enqueue({ type: 'delete-media', photos, action, by });
		const done = await inOneStep(deps, async () => {
			const { gone, removed } = await removeRecords(deps, photos);
			const left: string[] = [];
			if (folderIds.length && at === groups.length - 1) {
				// Read again: a folder somebody put back meanwhile stays.
				const still = await deps.folders.findManyByIds(selection.folderIds);
				left.push(
					...(await withThoseInside(
						deps,
						still.filter((folder) => folder.trashedAt),
					)),
				);
			}
			if (left.length) {
				await deps.folders.hardDelete(left);
				await deps.stars.removeTargets('folder', left);
			}
			if (removed.length + left.length) await deps.record(action, { files: removed, folders: left });
			return { files: gone.map((photo) => photo.id), folders: left };
		});
		result.files.push(...done.files);
		result.folders.push(...done.folders);
	}
	return { ok: true, done: folders.length + result.files.filter((id) => chosen.has(id)).length, ...result };
}

/** The ids of these folders and of every folder inside them. */
async function withThoseInside(
	deps: Pick<DeleteForeverDeps, 'folders'>,
	folders: readonly MediaFolder[],
): Promise<string[]> {
	const found = new Set<string>();
	for (const folder of folders) for (const row of await deps.folders.listSubtree(folder.id)) found.add(row.id);
	return [...found];
}

/** What the worker needs for the queued half of deleting for good. */
export interface FinishDeletionDeps
	extends OneStepDeps, Pick<DeleteForeverDeps, 'assets' | 'stars' | 'links' | 'emailPictures'> {
	storage: Pick<StoragePort, 'deleteMany'>;
	cdn: CdnPurgePort;
	/** Writes the line for who asked (null: the nightly Trash purge), in the step of what it tells. */
	record: (action: string, metadata: Record<string, unknown>, by: string | null) => Promise<unknown>;
}

/**
 * The queued half: the records that a stopped request left behind, with their line, in one step; then the files of every
 * photo that has no record any more, and their addresses at the CDN. Files already gone are no fault, so a job tried
 * again ends well.
 */
export async function finishDeletion(
	deps: FinishDeletionDeps,
	job: Extract<MediaJob, { type: 'delete-media' }>,
): Promise<{ photos: number; files: number }> {
	const photos = await inOneStep(deps, async () => {
		const { gone, removed } = await removeRecords(deps, job.photos);
		if (removed.length)
			await deps.record(job.action ?? 'media.delete_forever', { files: removed, folders: [] }, job.by ?? null);
		return gone;
	});
	const keys = photos.flatMap((photo) => photo.keys);
	const urls = photos.flatMap((photo) => photo.urls);
	if (keys.length) await deps.storage.deleteMany(keys);
	if (urls.length) await deps.cdn.purgeUrls(urls);
	return { photos: photos.length, files: keys.length };
}

/** How many Trash items one nightly run removes; the rest wait for the next night. */
export const TRASH_PURGE_BATCH = 500;

/** Removes for good what has been in Trash for 30 days (the worker runs this every night). */
export async function purgeMediaTrash(deps: DeleteForeverDeps, now: Date): Promise<{ files: number; folders: number }> {
	const cutoff = new Date(now.getTime() - TRASH_DAYS * 86_400_000).toISOString();
	const files = await deps.files.listTrashedBefore(cutoff, TRASH_PURGE_BATCH);
	const folders = (await deps.folders.listTrashed()).filter((row) => !!row.trashedAt && row.trashedAt <= cutoff);
	if (!files.length && !folders.length) return { files: 0, folders: 0 };
	const result = await deleteMediaForever(
		deps,
		{ fileIds: files.map((row) => row.id), folderIds: folders.map((row) => row.id) },
		'media.trash_purged',
	);
	return result.ok ? { files: result.files.length, folders: result.folders.length } : { files: 0, folders: 0 };
}

/** An upload not finished a day after it started was abandoned: a closed tab, a lost line. */
export const UNFINISHED_UPLOAD_HOURS = 24;

export interface UnfinishedSweepDeps extends OneStepDeps {
	files: Pick<MediaBrowseRepository, 'listUnfinishedBefore'>;
	assets: Pick<MediaAssetRepository, 'hardDelete'>;
	queue: MediaJobQueuePort;
	/** Ends the upload's storage hold, `res_<assetId>`, if it is still there. */
	release: (holdId: string) => Promise<void>;
	record: (action: string, metadata: Record<string, unknown>) => Promise<unknown>;
}

/**
 * Removes uploads still waiting for their bytes a day after they started (the worker runs this every
 * night): the record, anything that reached Spaces, and the hold. Nothing else is touched.
 */
export async function sweepUnfinishedUploads(deps: UnfinishedSweepDeps, now: Date): Promise<number> {
	const cutoff = new Date(now.getTime() - UNFINISHED_UPLOAD_HOURS * 3_600_000).toISOString();
	const left = await deps.files.listUnfinishedBefore(cutoff, TRASH_PURGE_BATCH);
	if (!left.length) return 0;
	const keys = left.flatMap((asset) => (asset.originalStorageKey ? [asset.originalStorageKey] : []));
	// Private and never public: there is nothing at the CDN to forget.
	if (keys.length) await deps.queue.enqueue({ type: 'delete-objects', keys, urls: [] }, { delayMs: FILES_WAIT_MS });
	const gone = await inOneStep(deps, async () => {
		const files: string[] = [];
		// One that finished since it was read stays, and its file with it: its record names it when the job runs.
		for (const { id } of left) if (await deps.assets.hardDelete(id, ['awaiting_upload'])) files.push(id);
		if (files.length) await deps.record('media.unfinished_swept', { files });
		return files;
	});
	// After the step: a hold that a stop leaves behind runs out by itself within the hour.
	for (const id of gone) await deps.release(`res_${id}`);
	return gone.length;
}

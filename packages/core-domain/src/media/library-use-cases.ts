import type { MediaAsset, MediaFolder } from '@saha-textile/contracts';

import type { DeletedMedia, FilesThatGo, MediaJob, MediaJobQueuePort } from '../ports/media-job-queue.port';
import type {
	MediaBrowseRepository,
	MediaFavouriteRepository,
	MediaFolderRepository,
	ShareLinkRepository,
} from '../ports/media-library.repository';
import type { EmailPictureRepository } from '../ports/email-picture.repository';
import type { MediaAssetRepository } from '../ports/media.repository';
import { type OneStepDeps, inOneStep } from '../ports/one-step';
import { type DeleteFilesDeps, FILES_WAIT_MS, deleteFiles } from './delete-files';
import { TRASH_DAYS } from './library';
import { emailPicturesLeaving } from './email-pictures';
import { keysThatGo } from './kept-files';
import { isEmailPictureKey } from './storage-keys';

/** What deleting for good needs; the API and the nightly worker both compose it. */
export interface DeleteForeverDeps extends OneStepDeps {
	folders: MediaFolderRepository;
	files: MediaBrowseRepository;
	assets: Pick<MediaAssetRepository, 'findManyByIds' | 'hardDeleteTrashed'>;
	stars: MediaFavouriteRepository;
	links: Pick<ShareLinkRepository, 'removeForAssets'>;
	filesGo: FilesThatGo;
	/** A stored object's public address, so the CDN forgets it too. */
	publicUrl: (key: string) => string;
	/** Writes the audit line (Activity), in the step of what it tells. */
	record: (action: string, metadata: Record<string, unknown>) => Promise<unknown>;
	/** Email pictures of deleted photos are recorded for Clean up, never deleted (R6-1); absent in scripts. */
	emailPictures?: Pick<EmailPictureRepository, 'keep'>;
	/** Who is deleting (null for the nightly Trash purge), for Clean up's “Photo deleted … by”. */
	actor?: string | null;
}

/** A photo that stays in Trash because something uses it by now, and what does. */
export interface KeptInTrash {
	asset: MediaAsset;
	usedOn: string[];
}

export type DeleteForeverResult =
	| { ok: true; done: number; files: string[]; folders: string[]; inUse: KeptInTrash[] }
	| { ok: false; reason: 'not_in_trash' };

/** Every stored object of one file: its original, its picture sizes and its video files. */
export function storedKeys(asset: MediaAsset): string[] {
	// Email pictures are kept for good (R6-1): only Clean up › Email pictures deletes them.
	return (
		[
			asset.originalStorageKey,
			...asset.derivatives.map((row) => row.storageKey),
			...asset.renditions.map((row) => row.storageKey),
			asset.hlsPlaylistKey,
			// A replacement still on its way in (S7).
			asset.replacing?.key,
		]
			.filter((key): key is string => !!key && !isEmailPictureKey(key))
			// Files kept after a Replace (decision 11), and those of a run that stopped.
			.concat((asset.keptFiles ?? []).flatMap(keysThatGo))
	);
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
 * So many photos go in one step, and their files with one job. A photo has 30 to 60 files, each with its key and address:
 * about 10 KB. In one job, 5,000 photos were 50 MB of the queue's memory.
 */
export const DELETE_TOGETHER = 100;

function* inGroups(ids: readonly string[]): Generator<string[]> {
	for (let at = 0; at < ids.length; at += DELETE_TOGETHER) yield ids.slice(at, at + DELETE_TOGETHER);
}

/** The records of these photos go, with what hangs on them: stars, share links, and the email pictures noted for Clean up. */
async function removeRecords(
	deps: Pick<DeleteForeverDeps, 'assets' | 'stars' | 'links' | 'emailPictures'>,
	leaving: ReadonlyArray<Pick<DeletedMedia, 'id' | 'trashedAt' | 'emailPictures'>>,
): Promise<string[]> {
	const removed = leaving.map((photo) => photo.id);
	if (removed.length) {
		await deps.assets.hardDeleteTrashed(leaving);
		await deps.emailPictures?.keep(leaving.flatMap((photo) => photo.emailPictures));
		await deps.stars.removeTargets('file', removed);
		await deps.links.removeForAssets(removed);
	}
	return removed;
}

/**
 * Deletes for good what is in Trash: chosen files, and chosen folders with everything inside them that is in Trash.
 * Anything chosen that is not in Trash refuses the whole request.
 *
 * A hundred photos at a time, each hundred in one step: their records, the line about them, and the names of their files,
 * which the worker deletes after it (`deleteFiles`); the folders go with the last hundred. Stopped anywhere, a photo is
 * either whole in Trash or gone with its files asked for. Pressed twice, the second finds what the first has left.
 *
 * A photo that something uses by now (a form that was open when it went to Trash) stays there, and so does its folder.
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
	const folderIds = (await withThoseInside(deps, folders)).map((folder) => folder.id);
	// Only what is itself in Trash: a file the website uses never goes there, so it never goes here.
	const inside = folderIds.length ? await deps.files.trashedIn(folderIds) : [];
	for (const file of inside) asked.set(file.id, file.trashedAt);

	const result = { files: [] as string[], folders: [] as string[], inUse: [] as KeptInTrash[] };
	/** Folders that stay because of a photo in them; known with the last hundred. */
	let holding = new Set<string>();
	// In the order of their ids. Folders without a file are a group of their own.
	const groups = asked.size ? [...inGroups([...asked.keys()].sort())] : [[]];
	for (const [at, ids] of groups.entries()) {
		const done = await inOneStep(deps, async (context) => {
			const { queue, rows } = deps.filesGo.deletionsIn(context);
			const stored = await deps.assets.findManyByIds(ids);
			// What was put back since stays, also when it was moved to Trash anew.
			const inTrash = stored.filter((asset) => asset.trashedAt === asked.get(asset.id));
			const used = await deps.files.whereUsed(inTrash.map((asset) => asset.id));
			const inUse = inTrash.flatMap((asset) => {
				const usedOn = used.get(asset.id);
				return usedOn ? [{ asset, usedOn }] : [];
			});
			const leaving = inTrash.filter((asset) => !used.has(asset.id));
			const removed = await removeRecords(
				deps,
				leaving.map((asset) => ({
					id: asset.id,
					trashedAt: asked.get(asset.id) as string,
					emailPictures: emailPicturesLeaving(asset, new Set(), 'deleted', new Date(), deps.actor ?? null),
				})),
			);
			const keys = leaving.flatMap(storedKeys);
			if (keys.length)
				await queue.enqueue({
					type: 'delete-objects',
					keys,
					urls: leaving.flatMap(publicKeys).map(deps.publicUrl),
				});
			const gone = new Set(removed);
			const files = ids.filter((id) => gone.has(id) || !stored.some((asset) => asset.id === id));
			const left: string[] = [];
			const stay = new Set<string>();
			if (folderIds.length && at === groups.length - 1) {
				// Read again: a folder somebody put back meanwhile stays, and so does one with a photo that stays.
				const still = await deps.folders.findManyByIds(selection.folderIds);
				const rest = await withThoseInside(
					deps,
					still.filter((folder) => folder.trashedAt),
				);
				const places = new Set([...result.inUse, ...inUse].map(({ asset }) => asset.folderId));
				for (const folder of rest)
					if (places.has(folder.id)) for (const id of [folder.id, ...folder.ancestors]) stay.add(id);
				left.push(...rest.map((folder) => folder.id).filter((id) => !stay.has(id)));
			}
			if (left.length) {
				await deps.folders.hardDelete(left);
				await deps.stars.removeTargets('folder', left);
			}
			if (removed.length + left.length) await deps.record(action, { files: removed, folders: left });
			return { rows, files, inUse, folders: left, stay };
		});
		await deps.filesGo.send(done.rows);
		result.files.push(...done.files);
		result.folders.push(...done.folders);
		result.inUse.push(...done.inUse);
		holding = done.stay;
	}
	const foldersDone = folders.filter((folder) => !holding.has(folder.id)).length;
	return { ok: true, done: foldersDone + result.files.filter((id) => chosen.has(id)).length, ...result };
}

/** These folders and every folder inside them, each once. */
async function withThoseInside(
	deps: Pick<DeleteForeverDeps, 'folders'>,
	folders: readonly MediaFolder[],
): Promise<MediaFolder[]> {
	const found = new Map<string, MediaFolder>();
	for (const folder of folders) for (const row of await deps.folders.listSubtree(folder.id)) found.set(row.id, row);
	return [...found.values()];
}

/** What the worker needs to finish a `delete-media` job. */
export interface FinishDeletionDeps
	extends OneStepDeps, Omit<DeleteFilesDeps, 'assets' | 'emailPictures'>, Pick<DeleteForeverDeps, 'stars' | 'links'> {
	assets: DeleteFilesDeps['assets'] & DeleteForeverDeps['assets'];
	emailPictures: DeleteFilesDeps['emailPictures'] & Pick<EmailPictureRepository, 'keep'>;
	/** Writes the line for who asked (null: the nightly Trash purge), in the step of what it tells. */
	record: (action: string, metadata: Record<string, unknown>, by: string | null) => Promise<unknown>;
}

/**
 * A `delete-media` job that an earlier version left in the queue (nothing asks for one any more): the records its request
 * had not removed yet go, with their line, in one step; then the files of every photo that has no record any more, as far
 * as nothing names them (`deleteFiles`). A photo put back meanwhile, or used by now, keeps all. Files already gone are no
 * fault, so a job tried again ends well.
 */
export async function finishDeletion(
	deps: FinishDeletionDeps,
	job: Extract<MediaJob, { type: 'delete-media' }>,
): Promise<{ photos: number; files: number }> {
	const photos = await inOneStep(deps, async () => {
		const stored = await deps.assets.findManyByIds(job.photos.map((photo) => photo.id));
		const since = new Map(stored.map((asset) => [asset.id, asset.trashedAt ?? null]));
		const inTrash = job.photos.filter((photo) => since.get(photo.id) === photo.trashedAt);
		const used = await deps.assets.whereUsed(inTrash.map((photo) => photo.id));
		const removed = await removeRecords(
			deps,
			inTrash.filter((photo) => !used.has(photo.id)),
		);
		if (removed.length)
			await deps.record(job.action ?? 'media.delete_forever', { files: removed, folders: [] }, job.by ?? null);
		return job.photos.filter((photo) => !since.has(photo.id) || removed.includes(photo.id));
	});
	const keys = photos.flatMap((photo) => photo.keys);
	const urls = photos.flatMap((photo) => photo.urls);
	const { deleted } = await deleteFiles(deps, { type: 'delete-objects', keys, urls });
	return { photos: photos.length, files: deleted };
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

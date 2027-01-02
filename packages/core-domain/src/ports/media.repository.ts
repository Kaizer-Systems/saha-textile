import type {
	ImageDerivative,
	MediaAsset,
	MediaKeptFiles,
	MediaReplacement,
	MediaVersion,
} from '@saha-textile/contracts';

import type { PageQuery, Paginated } from './pagination';

/** What a step changes on a picture or file: only what is named here is written, the rest stays as stored. */
export type MediaAssetChange = Partial<
	Pick<
		MediaAsset,
		| 'slug'
		| 'width'
		| 'height'
		| 'originalStorageKey'
		| 'originalByteSize'
		| 'derivatives'
		| 'versions'
		| 'keptFiles'
		| 'dominantColor'
		| 'thumbHash'
		| 'visibility'
		| 'warnings'
		| 'servesAsPrimary'
		| 'status'
	>
> & {
	/** The parts of the worker's state that change; the others, such as the number of tries, stay as stored. */
	processing?: Partial<MediaAsset['processing']>;
	/** Each text given (alt, title or caption) replaces that text in every language; the others stay as stored. */
	text?: Partial<MediaAsset['text']>;
};

export interface MediaAssetFilter extends PageQuery {
	kind?: MediaAsset['kind'];
	status?: MediaAsset['status'];
	purpose?: MediaAsset['purpose'];
	/** Matches the SEO slug and alt text. */
	search?: string;
	/** Include soft-deleted assets — admin/GC surfaces only. */
	includeDeleted?: boolean;
}

/**
 * Media asset store (`mediaAssets`).
 *
 * Assets are first-class and REUSABLE: owners hold references, so deleting an owner must
 * never delete an asset another owner still points at. `countReferences` is what makes
 * orphan collection safe, and `listOrphans` drives the GC job — assets are soft-deleted
 * first and only hard-deleted after the grace period (`DEC-DELETE-RETENTION`).
 */
export interface MediaAssetRepository {
	findById(assetId: string): Promise<MediaAsset | null>;
	findManyByIds(assetIds: readonly string[]): Promise<MediaAsset[]>;
	/** The next records after this id, deleted ones too, in id order: '' begins, and an empty list is the end. */
	listAfter(assetId: string, limit: number): Promise<MediaAsset[]>;
	list(filter: MediaAssetFilter): Promise<Paginated<MediaAsset>>;
	create(asset: MediaAsset): Promise<MediaAsset>;
	/**
	 * Writes one step's own fields and answers the picture as stored then. The worker takes seconds over a picture's
	 * sizes, so what somebody saved meanwhile (a text, a folder, Trash) stays, and so do the sizes when a person's step
	 * ends last. With `from`, only while the picture is in one of those states; null when it isn't, or is gone.
	 */
	change(
		assetId: string,
		change: MediaAssetChange,
		from?: readonly MediaAsset['processing']['state'][],
	): Promise<MediaAsset | null>;
	/**
	 * How many owners currently reference this asset; zero means it is an orphan.
	 *
	 * Driven by the adapter's owner registry — every persisted media reference is registered
	 * there, and a schema-walking test fails CI when a new one is not.
	 */
	countReferences(assetId: string): Promise<number>;
	/**
	 * Atomically moves an asset from `queued` (or a retryable `failed`) to `processing` and
	 * returns it, or null when another worker already holds it — so a duplicated job is a no-op.
	 * Counts the takes since the photo was last ready: one that was ready starts at 1 again.
	 */
	claimForProcessing(assetId: string, options?: { allowReady?: boolean }): Promise<MediaAsset | null>;
	/**
	 * Says that stored files of these photos are about to be deleted, for at most `ms` by the database's clock. A run that
	 * starts to make a photo's pictures meanwhile (`claimForProcessing`, `moveReplace` to `making`) gets its photo only once
	 * that is over, so nothing is written to an address that is being deleted. Answers the name to end it with.
	 */
	holdFiles(assetIds: readonly string[], ms: number): Promise<string>;
	/** Ends one hold; those of other deletions of the same photos stay. */
	releaseFiles(assetIds: readonly string[], hold: string): Promise<void>;
	/**
	 * Puts a picture file among the photo's kept files, due at `now`, just before a run writes it. The write that makes it
	 * one of the photo's own files (`change`, `settleVersions`, `finishReplace`) takes it off again. So a run that stops in
	 * between leaves no file that nothing names, also when its next try writes under another web file name.
	 */
	aboutToWrite(assetId: string, file: { key: string; bytes: number }, now: string): Promise<void>;
	/**
	 * Records a versions run (media step 2b) without overwriting what changed meanwhile: sets the photo's facts and
	 * processing state, adds the new files and takes them off the kept files (`aboutToWrite`), and replaces only the
	 * versions this run made, so a version asked for during the run stays asked for. Returns the photo as stored afterwards.
	 */
	settleVersions(input: {
		assetId: string;
		set: Partial<
			Pick<MediaAsset, 'width' | 'height' | 'dominantColor' | 'thumbHash' | 'warnings' | 'originalStorageKey'>
		> &
			Pick<MediaAsset, 'processing'>;
		addDerivatives: readonly ImageDerivative[];
		versions: readonly MediaVersion[];
	}): Promise<MediaAsset | null>;
	/**
	 * Reprocess (media step 3): adds versions to a photo as `making`, and puts failed ones asked again back to
	 * `making`. Atomic: when another admin added one of the same versions meanwhile, nothing is written and null comes
	 * back, so the caller reads the photo again; a version is never made twice.
	 */
	addVersions(input: {
		assetId: string;
		add: readonly MediaVersion[];
		retry: readonly MediaVersion[];
	}): Promise<MediaAsset | null>;
	/**
	 * Takes one version and its files off a photo, only while neither that version nor a Replace of the photo is being
	 * made. In the same write the files go among the photo's kept files, due at `now`. Returns the photo as it is then;
	 * null when there was nothing to remove.
	 */
	removeVersion(assetId: string, versionId: string, now: string): Promise<MediaAsset | null>;
	/**
	 * Replace (media step 3b): records a new original on its way in, only while no other Replace runs and no version
	 * is being made. Null when that isn't so.
	 */
	startReplace(assetId: string, replacing: MediaReplacement): Promise<MediaAsset | null>;
	/**
	 * Moves a Replace on, only from one of the phases given: changes some of its fields, or clears it (null). Clearing one
	 * puts its new photo's file among the kept files, due at once, in the same write; the photo's own original, which a
	 * focal point, a new name and a refresh run on, is never put there. Answers the photo afterwards, or null when the
	 * Replace wasn't in one of those phases.
	 */
	moveReplace(
		assetId: string,
		from: readonly MediaReplacement['phase'][],
		change: Partial<MediaReplacement> | null,
	): Promise<MediaAsset | null>;
	/**
	 * Puts the new photo in place in one write, only while its Replace is being made: the original and its facts,
	 * every file, the versions, and the whole kept-files list (see `keptAfterSwap`); the Replace is cleared.
	 */
	finishReplace(input: {
		assetId: string;
		set: Pick<MediaAsset, 'originalStorageKey' | 'originalFormat' | 'originalByteSize' | 'width' | 'height'> &
			Partial<Pick<MediaAsset, 'dominantColor' | 'thumbHash' | 'warnings' | 'sha256' | 'slug'>>;
		derivatives: readonly ImageDerivative[];
		versions: readonly MediaVersion[];
		keptFiles: readonly MediaKeptFiles[];
	}): Promise<MediaAsset | null>;
	/**
	 * “Bring older versions up to date” (F02): photos (not deleted, not in Trash) holding a ready version of this profile
	 * made before `version`, in id order after `after`.
	 */
	listWithOlderVersions(input: {
		profileKey: string;
		version: number;
		after: string | null;
		limit: number;
	}): Promise<MediaAsset[]>;
	/** Where bringing a profile up to date stands: photos still holding older versions, runs queued or under way, and failed runs. */
	refreshCounts(profileKey: string, version: number): Promise<{ older: number; running: number; failed: number }>;
	/** Records a photo's focal point (S10); null puts crops back on the middle. */
	setFocal(assetId: string, focal: { x: number; y: number } | null): Promise<void>;
	/** Photos holding kept files due for deletion by `before` (the daily sweep). */
	listKeptDue(before: string, limit: number): Promise<MediaAsset[]>;
	/** Forgets the kept files due by `before`, once they have been sent for deletion. */
	dropKept(assetId: string, before: string): Promise<void>;
	/** Assets holding a derivative of `role` older than `version` — the reprocess work list. */ /** Assets holding a derivative of `role` older than `version` — the reprocess work list. */
	listStaleForRole(input: { role: string; version: number; limit: number }): Promise<MediaAsset[]>;
	/** Live (not soft-deleted) assets created before the cutoff — GC soft-delete candidates. */
	listLiveCreatedBefore(input: {
		createdBefore: string;
		afterId: string | null;
		limit: number;
	}): Promise<MediaAsset[]>;
	/** Soft-deleted, unreferenced assets whose grace period has elapsed. */
	listOrphans(input: { deletedBefore: string; limit: number }): Promise<MediaAsset[]>;
	softDelete(assetId: string, at: string): Promise<void>;
	/** Clears a soft delete when an asset gains an owner again inside its grace period. */
	restore(assetId: string): Promise<void>;
	/**
	 * Hard delete — only for a GC'd orphan or an explicit privacy/legal purge. With `from`, only while the photo or file is in
	 * one of those states; false when there was nothing to delete.
	 */
	hardDelete(assetId: string, from?: readonly MediaAsset['processing']['state'][]): Promise<boolean>;
	/** Hard delete of these, each only while it is in Trash since that moment: one put back meanwhile stays. */
	hardDeleteTrashed(photos: ReadonlyArray<{ id: string; trashedAt: string }>): Promise<void>;
}

/** A photo's swatch cuts (owner, 21 Nov 2026, brief P11): the pictures cut from it, not in Trash or deleted. */
export interface MediaCutRepository {
	findCutsOf(photoId: string): Promise<MediaAsset[]>;
	/** Every swatch cut made before this moment, not deleted: what the daily sweep checks. */
	findCutsMadeBefore(before: Date): Promise<MediaAsset[]>;
}

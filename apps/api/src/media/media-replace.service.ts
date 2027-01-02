import { randomUUID } from 'node:crypto';

import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	AuditLog,
	MediaAsset,
	MediaProfile,
	MediaProfileRefresh,
	MediaProfileRefreshStarted,
	MediaReplaceRequest,
	MediaReplacement,
	MediaReplaceStatus,
	MediaReplaceUpload,
	MediaVersion,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type MediaAssetRepository,
	type MediaBrowseRepository,
	type MediaJobQueuePort,
	type MediaProfileRepository,
	MEDIA_INGEST_POLICY,
	type StoragePort,
	type ReplaceCheck,
	type TransactionContext,
	type TransactionManagerPort,
	checkReplace,
	deleteKeptDue,
	estimateVersionBytes,
	olderVersions,
	replacementOriginalKey,
} from '@saha-textile/core-domain';

import { domainRefusal } from '../auth/domain-refusal';
import { codedRefusal } from '../common/coded-refusal';
import {
	AUDIT_LOG_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	MEDIA_BROWSE_REPOSITORY,
	MEDIA_JOB_QUEUE,
	MEDIA_PROFILE_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { askWorker } from '../infra/waiting-media-jobs';
import { fileName } from './media-library.service';
import { LIMIT_VALUES, PHOTO_LIMIT_WORDS, tooManyPixels } from './media-refusal';
import { MediaStorageService } from './media-storage.service';

/** English fallbacks; the Media page names each refusal in its own words. */
const REFUSALS = {
	not_a_photo: 'Only photos can be replaced here',
	no_versions: 'This photo has no versions to remake',
	replacing: 'This photo is already being replaced',
	versions_making: 'Wait until this photo’s versions are made',
	photo_type_waits: `Only these photo types can replace a photo: ${PHOTO_LIMIT_WORDS.processedTypes}`,
	type_not_accepted: `Only these photo types are processed: ${PHOTO_LIMIT_WORDS.processedTypes}`,
	too_large: `The photo is over ${PHOTO_LIMIT_WORDS.megabytes} MB`,
	versions_refused: 'The new photo can’t make every version this photo has',
	not_uploading: 'There is no upload waiting to finish',
	not_cancellable: 'This Replace is already under way',
	focal_waits: 'Wait until this photo’s versions are made or its Replace is done',
	rename_waits: 'Wait until this photo’s versions are made or its Replace is done, then change its web file name',
} as const;
type RefusalCode = keyof typeof REFUSALS;
/** Every refusal has its own words: checkReplace answers only codes listed here. */
const refuse = (code: RefusalCode, versions: ReplaceCheck['versions'] = []) =>
	versions.length
		? domainRefusal(
				code,
				`${REFUSALS[code]}: ${versions.map((row) => `${row.versionId} (${row.refusal})`).join(', ')}`,
				{ count: versions.length },
			)
		: domainRefusal(code, REFUSALS[code], LIMIT_VALUES[code]);
/** A new web file name waits while the worker is making the photo's files under the name it has. */
export const renameWaits = () => refuse('rename_waits');

/**
 * Replace a photo (media step 3b; brief S7, C05, C08; S6's “Replace the existing file”, B12, B13). The new photo
 * uploads beside the old one; the worker remakes every version from it and swaps it in at once, so every page using
 * the photo switches together. The old files are kept 7 days (decision 11), then swept.
 */
@Injectable()
export class MediaReplaceService {
	constructor(
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly assets: MediaAssetRepository,
		@Inject(MEDIA_BROWSE_REPOSITORY) private readonly files: Pick<MediaBrowseRepository, 'whereUsed'>,
		@Inject(MEDIA_PROFILE_REPOSITORY) private readonly profiles: Pick<MediaProfileRepository, 'findByKey'>,
		@Inject(STORAGE_PORT) private readonly storage: StoragePort,
		@Inject(MEDIA_JOB_QUEUE) private readonly queue: MediaJobQueuePort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		private readonly storageCheck: MediaStorageService,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/**
	 * Starts a Replace (C05 → C08 step 1): the new photo is checked against every version before a byte moves, the
	 * storage check counts it and every version to remake, and an upload address beside the old original comes back.
	 */
	async start(
		actor: string,
		id: string,
		request: MediaReplaceRequest,
		now = new Date(),
	): Promise<MediaReplaceUpload> {
		const asset = await this.photo(id);
		const profiles = new Map<string, MediaProfile>();
		for (const key of new Set((asset.versions ?? []).map((version) => version.profileKey))) {
			const profile = await this.profiles.findByKey(key);
			if (profile) profiles.set(key, profile);
		}
		const check = checkReplace({ asset, profiles, photo: request });
		if (check.refusal === 'too_many_pixels') throw tooManyPixels(request.contentType);
		if (check.refusal) throw refuse(check.refusal as RefusalCode, check.versions);
		// checkReplace refuses a photo without versions, so it has its list here.
		const versions = (asset.versions as MediaVersion[]).length;
		const bytes = request.byteSize + estimateVersionBytes(request, versions);
		await this.storageCheck.admit(actor, bytes, request.reservationId, holdId(id), now);
		const key = replacementOriginalKey(id, request.contentType, now);
		const started = await this.assets.startReplace(id, {
			key,
			contentType: request.contentType,
			byteSize: request.byteSize,
			width: request.width,
			height: request.height,
			sha256: request.sha256 ?? null,
			phase: 'uploading',
			reason: 'replace',
			made: 0,
			total: 0,
			error: null,
			startedAt: now.toISOString(),
			by: actor,
		});
		if (!started) {
			await this.storageCheck.release(holdId(id));
			throw refuse('replacing');
		}
		const ttl = MEDIA_INGEST_POLICY.uploadUrlTtlSeconds;
		const signed = await this.storage.createSignedUploadUrl({
			key,
			contentType: request.contentType,
			expiresInSeconds: ttl,
			visibility: 'private',
		});
		return {
			uploadUrl: signed.url,
			headers: signed.headers ?? {},
			expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
		};
	}

	/**
	 * A photo's focal point (S10, C06): saved, then its Crop versions are remade around it (new files; the old ones
	 * are kept 7 days). Other versions and the original are untouched. A photo with no Crop version just keeps the
	 * point for crops made later.
	 *
	 * The point, its line and the run that remakes the crops are one step: a photo that became busy meanwhile keeps the
	 * point it had.
	 */
	async setFocal(
		actor: string,
		id: string,
		focal: { x: number; y: number } | null,
		now = new Date(),
	): Promise<MediaReplaceStatus> {
		const crops = cropsOf(await this.freeForFocal(id));
		if (crops) await this.storageCheck.admit(actor, crops.bytes, undefined, holdId(id), now);
		const remade = await this.step(async (context) => {
			const asset = await this.freeForFocal(id);
			await this.assets.setFocal(id, focal);
			await this.record(actor, 'media.focal', { name: fileName(asset), focal }, id, context);
			const again = cropsOf(asset);
			if (!again) return false;
			const run = ownOriginal(again.photo, { reason: 'focal' }, actor, now);
			if (!(await this.assets.startReplace(id, run))) throw refuse('focal_waits');
			return true;
		}).finally(() => (crops ? this.storageCheck.release(holdId(id)) : undefined));
		if (remade) await askWorker(this.queue, { type: 'replace', assetId: id });
		return this.status(id);
	}

	/** A photo whose focal point may move now: nothing of it is being made. */
	private async freeForFocal(id: string): Promise<MediaAsset> {
		const asset = await this.photo(id);
		if (asset.kind !== 'image' || !asset.originalStorageKey) throw refuse('not_a_photo');
		if (
			(asset.replacing && asset.replacing.phase !== 'failed') ||
			asset.versions?.some((version) => version.state === 'making')
		)
			throw refuse('focal_waits');
		return asset;
	}

	/**
	 * Whether a new web file name goes through the Replace machinery (R5-6): a photo with versions. Refused while its
	 * versions are being made or a Replace runs, before anything is saved.
	 */
	renames(asset: MediaAsset): boolean {
		if (asset.kind !== 'image' || !asset.originalStorageKey || !(asset.versions ?? []).length) return false;
		if (
			(asset.replacing && asset.replacing.phase !== 'failed') ||
			// The line above returned for a photo without versions.
			(asset.versions as MediaVersion[]).some((version) => version.state === 'making')
		) {
			throw refuse('rename_waits');
		}
		return true;
	}

	/**
	 * A new web file name (R5-6): every file is made again under it from the same original, the pages switch when the
	 * new files are in place, and the old files are kept 7 days, as after a Replace. The name changes with the files.
	 * What the same press saves besides (`alongside`: the photo's words) is saved in the step that starts the run.
	 */
	async rename(
		actor: string,
		id: string,
		slug: string,
		alongside: (context?: TransactionContext) => Promise<void>,
		now = new Date(),
	): Promise<MediaReplaceStatus> {
		const asset = await this.photo(id);
		if (!this.renames(asset) || !isMeasured(asset)) throw refuse('not_a_photo');
		const bytes = asset.derivatives.reduce((sum, row) => sum + row.byteSize, 0);
		await this.storageCheck.admit(actor, bytes, undefined, holdId(id), now);
		const run = ownOriginal(asset, { reason: 'rename', slug }, actor, now);
		const named = { name: fileName(asset), from: asset.slug, to: slug };
		await this.step(async (context) => {
			if (!(await this.assets.startReplace(id, run))) throw refuse('rename_waits');
			await alongside(context);
			await this.record(actor, 'media.rename', named, id, context);
		}).finally(() => this.storageCheck.release(holdId(id)));
		await askWorker(this.queue, { type: 'replace', assetId: id });
		return this.status(id);
	}

	/**
	 * “Bring older versions up to date” (F02), before it starts: the photos whose versions of this profile were made
	 * with earlier settings and that today's settings can still make, with an estimate of the bytes.
	 */
	async refreshPreview(key: string): Promise<MediaProfileRefresh> {
		const profile = await this.profile(key);
		let photos = 0;
		let versions = 0;
		let bytes = 0;
		await this.eachOlder(profile, async (asset, older) => {
			photos += 1;
			versions += older.length;
			bytes += estimateVersionBytes(asset, older.length);
		});
		const counts = await this.assets.refreshCounts(profile.key, profile.version);
		return { photos, versions, bytes, running: counts.running, failed: counts.failed };
	}

	/**
	 * Starts bringing a profile's older versions up to date: one storage check for the whole run, then each photo runs
	 * like a Replace on its own original (only those versions are remade, the pages switch when each photo is done,
	 * the old files are kept 7 days). A photo busy with versions or a Replace is left for a later run.
	 *
	 * The line in the edit log is written first, so no photo is made again without one. Each photo is started by itself:
	 * after a stop the same press starts those that are left.
	 */
	async refresh(actor: string, key: string, now = new Date()): Promise<MediaProfileRefreshStarted> {
		const profile = await this.profile(key);
		const preview = await this.refreshPreview(key);
		if (!preview.photos) return { started: 0, busy: 0 };
		const hold = `res_refresh_${profile.key}`;
		await this.storageCheck.admit(actor, preview.bytes, undefined, hold, now);
		let started = 0;
		let busy = 0;
		try {
			const asked = { profile: profile.key, photos: preview.photos, versions: preview.versions };
			await this.record(actor, 'media.profile.refresh', asked, profile.key);
			await this.eachOlder(profile, async (asset) => {
				if (!isMeasured(asset)) return;
				const run = ownOriginal(asset, { reason: 'refresh', profileKey: profile.key }, actor, now);
				if (!(await this.assets.startReplace(asset.id, run))) {
					busy += 1;
					return;
				}
				started += 1;
				await askWorker(this.queue, { type: 'replace', assetId: asset.id });
			});
		} finally {
			await this.storageCheck.release(hold);
		}
		return { started, busy };
	}

	private async profile(key: string): Promise<MediaProfile> {
		const profile = await this.profiles.findByKey(key);
		if (!profile)
			throw new NotFoundException(codedRefusal('image_profile_not_found', 'No such image profile', 'profile'));
		return profile;
	}

	/** Every photo with versions of this profile that today's settings can make again, page by page. */
	private async eachOlder(
		profile: MediaProfile,
		visit: (asset: MediaAsset, older: MediaVersion[]) => Promise<void>,
	): Promise<void> {
		let after: string | null = null;
		for (;;) {
			const page = await this.assets.listWithOlderVersions({
				profileKey: profile.key,
				version: profile.version,
				after,
				limit: REFRESH_PAGE,
			});
			for (const asset of page) {
				const older = olderVersions(asset, profile);
				if (older.length) await visit(asset, older);
			}
			if (page.length < REFRESH_PAGE) return;
			// A full page has a last row.
			after = (page[page.length - 1] as MediaAsset).id;
		}
	}

	/** The upload finished (C08 step 2 starts): the worker takes it from here. */
	async finish(actor: string, id: string): Promise<MediaReplaceStatus> {
		await this.step(async (context) => {
			const asset = await this.assets.moveReplace(id, ['uploading'], { phase: 'queued' });
			if (!asset?.replacing) throw refuse('not_uploading');
			const { byteSize: bytes } = asset.replacing;
			const replaced = { name: fileName(asset), bytes, versions: (asset.versions ?? []).length };
			await this.record(actor, 'media.replace', replaced, id, context);
		});
		await askWorker(this.queue, { type: 'replace', assetId: id });
		await this.storageCheck.release(holdId(id));
		return this.status(id);
	}

	/** C08: where the Replace has got. `done` when nothing is running (it finished, or there was none). */
	async status(id: string): Promise<MediaReplaceStatus> {
		const asset = await this.assets.findById(id);
		if (!asset || asset.deletedAt)
			throw new NotFoundException(codedRefusal('media_file_not_found', 'File not found', 'file'));
		const places = ((await this.files.whereUsed([id])).get(id) ?? []).length;
		const next = asset.replacing;
		// Done: every size the photo now has was made by the Replace, so that is the count C08 ends on.
		if (!next) {
			const sizes = asset.derivatives.length;
			return { phase: 'done', made: sizes, total: sizes, error: null, places };
		}
		return { phase: next.phase, made: next.made, total: next.total, error: next.error, places };
	}

	/**
	 * Stops a Replace still uploading, or clears one that failed; the new photo's file goes. A focal point, a new name and
	 * a refresh run on the photo's own original, which stays. The write that clears the Replace puts the file among the
	 * photo's kept files, due at once: with the queue away it waits there for the daily sweep.
	 */
	async cancel(id: string): Promise<void> {
		const asset = await this.assets.findById(id);
		if (!asset || asset.deletedAt)
			throw new NotFoundException(codedRefusal('media_file_not_found', 'File not found', 'file'));
		const cleared = await this.assets.moveReplace(id, ['uploading', 'failed'], null);
		if (!cleared) {
			if (!asset.replacing) return;
			throw refuse('not_cancellable');
		}
		const { assets, queue, storage } = this;
		await deleteKeptDue({ assets, queue, storage }, cleared, new Date()).catch(() => undefined);
		await this.storageCheck.release(holdId(id));
	}

	private async photo(id: string): Promise<MediaAsset> {
		const asset = await this.assets.findById(id);
		if (!asset || asset.deletedAt || asset.trashedAt)
			throw new NotFoundException(codedRefusal('media_file_not_found', 'File not found', 'file'));
		return asset;
	}

	/** What is saved and its line in the edit log are one step. A service made by hand has no steps; the app wires them. */
	private step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	private async record(
		actor: string,
		action: string,
		metadata: Record<string, unknown>,
		entityId: string,
		context?: TransactionContext,
	) {
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: actor === 'system' ? null : actor,
			targetUserId: null,
			audience: actor === 'system' ? 'system' : 'admin',
			action,
			entityType: 'media',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}

/** A photo that can be made again from its own original. */
type MeasuredPhoto = MediaAsset & { originalStorageKey: string; width: number; height: number };
const isMeasured = (asset: MediaAsset): asset is MeasuredPhoto =>
	!!asset.originalStorageKey && !!asset.width && !!asset.height;

/** What a new focal point makes again: the photo's crops. Null when it has none, or can't be made again. */
const cropsOf = (asset: MediaAsset): { photo: MeasuredPhoto; bytes: number } | null => {
	const crops = (asset.versions ?? []).filter((version) => version.fill === 'crop').length;
	return crops && isMeasured(asset) ? { photo: asset, bytes: estimateVersionBytes(asset, crops) } : null;
};

/** A run on the photo's own original: a focal point, a new name or today's profile settings. */
const ownOriginal = (
	asset: MeasuredPhoto,
	why: Pick<MediaReplacement, 'reason' | 'slug' | 'profileKey'>,
	by: string,
	now: Date,
): MediaReplacement => ({
	key: asset.originalStorageKey,
	contentType: asset.originalFormat,
	byteSize: asset.originalByteSize,
	width: asset.width,
	height: asset.height,
	sha256: asset.sha256 ?? null,
	phase: 'queued',
	...why,
	made: 0,
	total: 0,
	error: null,
	startedAt: now.toISOString(),
	by,
});

/** Photos read at a time while bringing a profile up to date. */
const REFRESH_PAGE = 200;

/** The storage hold a Replace runs under, given back when the upload finishes or is cancelled. */
const holdId = (id: string) => `res_replace_${id}`;

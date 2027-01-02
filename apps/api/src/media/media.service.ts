import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, NotFoundException, Optional, type OnModuleInit } from '@nestjs/common';
import { type HttpException, HttpStatus } from '@nestjs/common';
import type {
	AuditLog,
	MediaAsset,
	MediaAssetTextUpdate,
	MediaLibraryItem,
	MediaLibraryQuery,
	MediaLibraryResponse,
	MediaPresignRequest,
	MediaPresignResponse,
	MediaPurpose,
	MediaRoleDefinition,
	MediaRoleUpdate,
	MediaUploadRules,
	MediaUploadStatus,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	MEDIA_INGEST_POLICY,
	type MediaAssetRepository,
	type MediaBrowseRepository,
	type MediaFolderRepository,
	type MediaJobQueuePort,
	type MediaRoleRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
	checkIngest,
	cleanMediaName,
	freeName,
	reconcileSeededRoles,
	mediaSlug,
	originalStorageKey,
	resolveImage,
	staleRolesOf,
	wasReady,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy, refuseOlderText } from '../common/coded-refusal';
import { StartupTasks } from '../infra/cluster/startup-tasks';
import { type RefusalValues, mediaRefusal, megabytes, photoTypeNames } from './media-refusal';
import { MediaReplaceService, renameWaits } from './media-replace.service';
import { MediaStorageService } from './media-storage.service';
import { LanguageStore } from '../languages/language-store';
import {
	AUDIT_LOG_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	MEDIA_BROWSE_REPOSITORY,
	MEDIA_FOLDER_REPOSITORY,
	MEDIA_JOB_QUEUE,
	MEDIA_ROLE_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { WaitingMediaJobs, askWorker } from '../infra/waiting-media-jobs';

/** A photo's own words, each in every language. */
const PHOTO_TEXTS = ['alt', 'title', 'caption'] as const;

/** Who is uploading: an operator in admin, or a customer attaching review photos. */
export type MediaUploader = { type: 'admin'; id: string } | { type: 'customer'; id: string };

type IngestRefusal = NonNullable<ReturnType<typeof checkIngest>['refusal']>;

/** A refusal in words, with the figures the refusal itself carries and the policy's own list of types. */
const refusedUpload = (refusal: IngestRefusal): HttpException => {
	const refuse = (message: string, values: RefusalValues) =>
		mediaRefusal(HttpStatus.UNPROCESSABLE_ENTITY, refusal.code, message, values);
	switch (refusal.code) {
		case 'type_not_accepted': {
			const types = photoTypeNames(MEDIA_INGEST_POLICY.acceptedTypes);
			return refuse(`Upload a picture of one of these types: ${types}.`, { types });
		}
		case 'too_large': {
			const mb = megabytes(refusal.maxBytes);
			return refuse(`The file is larger than ${mb} MB.`, { mb });
		}
		case 'too_many_pixels': {
			const { maxLongEdge: px, maxMegapixels: mp } = refusal;
			return refuse(`The image is larger than ${px} px on its long edge or ${mp} megapixels.`, { px, mp });
		}
		case 'below_minimum': {
			const px = refusal.minShortEdge;
			return refuse(`Product and category photos need at least ${px} px on the short edge.`, { px });
		}
	}
};

/**
 * The media library and upload lifecycle (owner log § Media).
 *
 * Upload: presign (policy checked against the browser-decoded size, original written
 * private) → the browser PUTs straight to Spaces → finalize (queues processing) → the worker
 * decodes, validates again, and renders every role → the uploader polls status.
 */
@Injectable()
export class MediaService implements OnModuleInit {
	private readonly logger = new Logger(MediaService.name);

	constructor(
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly assets: MediaAssetRepository,
		@Inject(MEDIA_ROLE_REPOSITORY) private readonly roles: MediaRoleRepository,
		@Inject(STORAGE_PORT) private readonly storage: StoragePort,
		@Inject(MEDIA_JOB_QUEUE) private readonly queue: MediaJobQueuePort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		private readonly languages: LanguageStore,
		@Inject(MEDIA_BROWSE_REPOSITORY) private readonly browse: MediaBrowseRepository,
		@Inject(MEDIA_FOLDER_REPOSITORY) private readonly folders: MediaFolderRepository,
		private readonly storageCheck: MediaStorageService,
		/** A photo with versions gets a new web file name through the Replace machinery (R5-6); absent in scripts. */
		@Optional() private readonly renamer?: MediaReplaceService,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
		/** Not optional where the app wires it. */
		@Inject(WaitingMediaJobs) private readonly follows: WaitingMediaJobs | null = null,
	) {}

	/** The seeded roles are reconciled at every start in every copy: the same result twice (safeTwice keyed). */
	onModuleInit(): void {
		this.startup?.register({ name: 'media-roles', safeTwice: 'keyed', run: () => this.reconcileRolesAtStart() });
	}

	/**
	 * Inserts missing seeded roles and applies code changes to their fixed shape (fit, aspect,
	 * format), bumping the version so old derivatives regenerate; never touches an operator's
	 * widths, quality or label. Non-fatal without Mongo.
	 */
	async reconcileRolesAtStart(): Promise<void> {
		if (process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1') return;
		try {
			const reconciled = await reconcileSeededRoles(this.roles);
			if (reconciled.length > 0) this.logger.log(`Media roles reconciled: ${reconciled.join(', ')}`);
		} catch (error) {
			this.logger.warn(`Media roles not seeded (${(error as Error).message})`);
		}
	}

	uploadRules(): MediaUploadRules {
		const policy = MEDIA_INGEST_POLICY;
		return {
			maxBytes: policy.maxBytes,
			reviewMaxBytes: policy.reviewMaxBytes,
			maxLongEdge: policy.maxLongEdge,
			maxMegapixels: policy.maxMegapixels,
			minShortEdge: { ...policy.minShortEdge },
			aspectWarnTolerance: policy.aspectWarnTolerance,
			targetAspect: { ...policy.targetAspect },
			reviewWarnBelowLongEdge: policy.reviewWarnBelowLongEdge,
			maxReviewPhotos: policy.maxReviewPhotos,
			acceptedTypes: [...policy.acceptedTypes],
		};
	}

	/** Creates the asset record and a presigned PUT for its private original. */
	async presign(
		uploader: MediaUploader,
		request: Omit<MediaPresignRequest, 'kind'> & { slug?: string },
	): Promise<MediaPresignResponse> {
		const check = checkIngest({
			purpose: request.purpose,
			contentType: request.contentType,
			byteSize: request.byteSize,
			width: request.width,
			height: request.height,
		});
		if (check.refusal) throw refusedUpload(check.refusal);

		const id = `med_${randomUUID()}`;
		const place = await this.mediaPagePlace(request);
		// Every admin upload passes the storage check (R4-7); a customer's review photo does not.
		if (uploader.type === 'admin') {
			await this.storageCheck.admit(uploader.id, request.byteSize, request.reservationId, `res_${id}`);
		}
		const storageKey = originalStorageKey(id, request.contentType);
		const asset: MediaAsset = {
			id,
			kind: 'image',
			purpose: request.purpose,
			originalStorageKey: storageKey,
			originalFormat: request.contentType,
			originalByteSize: request.byteSize,
			width: request.width,
			height: request.height,
			slug: request.slug ?? mediaSlug(request.fileName),
			derivatives: [],
			dominantColor: null,
			thumbHash: null,
			// Customer uploads are quarantined until a moderator approves them.
			visibility: uploader.type === 'customer' ? 'private' : 'public',
			processing: { state: 'awaiting_upload', attempts: 0, error: null, processedAt: null },
			warnings: check.warnings,
			servesAsPrimary: false,
			maxDisplayWidth: request.maxDisplayWidth ?? null,
			renditions: [],
			hlsPlaylistKey: null,
			durationSeconds: null,
			text: { alt: {}, title: {}, caption: {} },
			status: 'draft',
			uploadedBy: uploader,
			deletedAt: null,
			...place,
		};
		await this.assets.create(asset);

		const ttl = MEDIA_INGEST_POLICY.uploadUrlTtlSeconds;
		const signed = await this.storage.createSignedUploadUrl({
			key: storageKey,
			contentType: request.contentType,
			expiresInSeconds: ttl,
			visibility: 'private',
		});
		return {
			assetId: id,
			uploadUrl: signed.url,
			headers: signed.headers ?? {},
			expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
			warnings: check.warnings,
		};
	}

	/** The browser finished its PUT: queue processing. Two calls at one moment queue it once. */
	async finalize(uploader: MediaUploader, assetId: string): Promise<MediaUploadStatus> {
		const asset = await this.ownedAsset(uploader, assetId);
		if (
			asset.processing.state === 'awaiting_upload' &&
			(await this.assets.change(assetId, { processing: { state: 'queued' } }, ['awaiting_upload']))
		) {
			await askWorker(this.queue, { type: 'process', assetId });
			if (uploader.type === 'admin') await this.storageCheck.release(`res_${assetId}`);
		}
		return this.status(uploader, assetId);
	}

	/**
	 * An upload from the Media page names its folder: the photo gets its Media name there (“(1)”
	 * when taken) and its SHA-256 for the duplicate check (S6). Other screens' uploads stay in My files.
	 */
	private async mediaPagePlace(
		request: Pick<MediaPresignRequest, 'folderId' | 'fileName' | 'sha256'>,
	): Promise<Partial<MediaAsset>> {
		if (request.folderId === undefined) return {};
		if (request.folderId) {
			const folder = await this.folders.findById(request.folderId);
			if (!folder || folder.trashedAt) {
				throw mediaRefusal(
					HttpStatus.UNPROCESSABLE_ENTITY,
					'target_in_trash',
					'That folder is gone or in Trash.',
				);
			}
		}
		const cleaned = cleanMediaName(request.fileName);
		if (!cleaned.ok) {
			throw mediaRefusal(
				HttpStatus.UNPROCESSABLE_ENTITY,
				'bad_name',
				'This file name cannot be used. Rename it and try again.',
			);
		}
		return {
			folderId: request.folderId,
			displayName: freeName(cleaned.name, await this.browse.namesIn(request.folderId)),
			sha256: request.sha256 ?? null,
			trashedAt: null,
			trashedFrom: null,
		};
	}

	async status(uploader: MediaUploader, assetId: string): Promise<MediaUploadStatus> {
		const asset = await this.ownedAsset(uploader, assetId);
		return {
			assetId,
			state: asset.processing.state,
			error: asset.processing.error,
			warnings: asset.warnings,
			previewUrl: await this.previewUrl(asset),
		};
	}

	async library(query: MediaLibraryQuery): Promise<MediaLibraryResponse> {
		const page = await this.assets.list({
			kind: 'image',
			purpose: query.purpose,
			search: query.search,
			page: query.page,
			pageSize: query.pageSize,
		});
		const versions = await this.roleVersions();
		const items = await Promise.all(page.items.map((asset) => this.libraryItem(asset, versions)));
		return { items, total: page.total, page: page.page, pageSize: page.pageSize };
	}

	async get(assetId: string): Promise<MediaLibraryItem> {
		return this.libraryItem(await this.requireAsset(assetId), await this.roleVersions());
	}

	/**
	 * SEO identity edits. A new slug renames every file: on a photo with versions it runs like a Replace (R5-6: new
	 * files under the new name, pages switch together, old files kept 7 days, the name changes with the files);
	 * refused before anything is saved while that photo is busy. A photo without versions queues a reprocess, and is
	 * refused the same way while the worker is making its files.
	 *
	 * The words, the new name or the run that gives it, and their lines are one step. So is the request for files under
	 * the new name, for every photo that had files, also one whose last run failed: the run that comes reads the name the
	 * record has then, so the newest one wins.
	 */
	async updateText(actorId: string, assetId: string, update: MediaAssetTextUpdate): Promise<MediaLibraryItem> {
		const asset = await this.requireAsset(assetId);
		const slugChanged = update.slug !== undefined && update.slug !== asset.slug;
		const renames = slugChanged && !!this.renamer?.renames(asset);
		// Without versions the name changes here: only while the photo stands as it was read and isn't being made.
		const renamed = slugChanged && !renames;
		const standing = asset.processing.state === 'processing' ? [] : [asset.processing.state];
		const save = async (context?: TransactionContext): Promise<readonly WaitingMessage[]> => {
			// Read again in the step: of two saves at the same moment, the second reads what the first one wrote.
			const now = await this.requireAsset(assetId);
			if (update.slug !== undefined) refuseOlderCopy(update.asRead.slug ?? null, now.slug ?? null);
			for (const field of PHOTO_TEXTS) if (update[field]) refuseOlderText(update.asRead[field], now.text[field]);
			// The run that was making its files has ended since it was read: it has versions, which a Replace renames.
			if (renamed && this.renamer?.renames(now)) throw renameWaits();
			const saved = await this.assets.change(
				assetId,
				{
					slug: renamed ? update.slug : undefined,
					text: { alt: update.alt, title: update.title, caption: update.caption },
				},
				renamed ? standing : undefined,
			);
			if (renamed && !saved) throw renameWaits();
			await this.record(actorId, 'media.asset.text.update', assetId, { slugChanged }, context);
			const hadFiles = now.processing.state === 'ready' || wasReady(now);
			if (!renamed || !hadFiles || !this.follows) return [];
			return this.follows.keep([{ type: 'reprocess', assetId, reason: 'slug' }], context);
		};
		if (renames && update.slug && this.renamer) {
			await this.renamer.rename(actorId, assetId, update.slug, async (context) => void (await save(context)));
		} else {
			// Saved first, on a line of its own: inside `follows?.send(…)` it wouldn't run without `follows`.
			const rows = await this.step(save);
			await this.follows?.send(rows);
		}
		return this.get(assetId);
	}

	async reprocess(actorId: string, assetId: string): Promise<MediaLibraryItem> {
		const asset = await this.requireAsset(assetId);
		if (!asset.originalStorageKey) {
			throw mediaRefusal(
				HttpStatus.CONFLICT,
				'no_original',
				'This image has no retained original to regenerate from.',
			);
		}
		await this.queue.enqueue({ type: 'reprocess', assetId, reason: 'manual' });
		await this.record(actorId, 'media.asset.reprocess', assetId, {});
		return this.get(assetId);
	}

	/**
	 * Library delete. Refused while anything still uses the asset; otherwise a soft delete —
	 * the daily GC removes the files after the 30-day grace, so a mistaken delete is undoable.
	 */
	async remove(actorId: string, assetId: string): Promise<void> {
		await this.requireAsset(assetId);
		const usage = await this.assets.countReferences(assetId);
		if (usage > 0) {
			throw mediaRefusal(HttpStatus.CONFLICT, 'in_use', `This image is used in ${usage} place(s).`, {
				count: usage,
			});
		}
		await this.step(async (context) => {
			await this.assets.softDelete(assetId, new Date().toISOString());
			await this.record(actorId, 'media.asset.delete', assetId, {}, context);
		});
	}

	listRoles(): Promise<MediaRoleDefinition[]> {
		return this.roles.list();
	}

	/**
	 * Ladder edit. Changing widths or quality bumps the role's version, which marks every
	 * derivative of the old version stale; the 15-minute sweep then reprocesses them in
	 * batches, deleting and purging the old files as it goes (owner lock 4.2).
	 */
	updateRole(actorId: string, key: string, update: MediaRoleUpdate): Promise<MediaRoleDefinition> {
		return this.step((context) => this.saveRole(actorId, key, update, context));
	}

	private async saveRole(
		actorId: string,
		key: string,
		update: MediaRoleUpdate,
		context?: TransactionContext,
	): Promise<MediaRoleDefinition> {
		const role = await this.roles.findByKey(key);
		if (!role) throw new NotFoundException('No such media role');
		refuseOlderCopy(update.expectedUpdatedAt, role.updatedAt ?? null);
		const sameWidths =
			!update.widths ||
			[...update.widths].sort((a, b) => a - b).join() === [...role.widths].sort((a, b) => a - b).join();
		const sameQuality = update.quality === undefined || update.quality === role.quality;
		const next: MediaRoleDefinition = {
			...role,
			label: update.label ?? role.label,
			widths: update.widths ? [...new Set(update.widths)].sort((a, b) => a - b) : role.widths,
			quality: update.quality ?? role.quality,
			version: sameWidths && sameQuality ? role.version : role.version + 1,
		};
		const saved = await this.roles.save(next);
		const widths = { from: role.widths, to: next.widths, version: next.version };
		await this.record(actorId, 'media.role.update', key, widths, context);
		return saved;
	}

	private async libraryItem(asset: MediaAsset, versions: ReadonlyMap<string, number>): Promise<MediaLibraryItem> {
		return {
			asset,
			preview: resolveImage({
				asset,
				getUrl: (key) => this.storage.getUrl(key),
				locale: 'en',
				fallbackLocale: 'en',
			}),
			usageCount: await this.assets.countReferences(asset.id),
			staleRoles: staleRolesOf(asset, versions),
		};
	}

	/** Smallest visual: a public thumbnail, or a short-lived signed one for a private photo. */
	private async previewUrl(asset: MediaAsset): Promise<string | null> {
		const order = ['thumb', 'review_thumb', 'card', 'banner', 'blog', 'category_icon', 'avatar'];
		const candidates = [...asset.derivatives].sort(
			(a, b) => (order.indexOf(a.role) + 1 || 99) - (order.indexOf(b.role) + 1 || 99) || b.width - a.width,
		);
		const pick = candidates[0];
		if (!pick) return null;
		if (asset.visibility === 'public') return this.storage.getUrl(pick.storageKey);
		return this.storage.createSignedDownloadUrl({
			key: pick.storageKey,
			expiresInSeconds: MEDIA_INGEST_POLICY.signedPreviewTtlSeconds,
		});
	}

	/** BOLA: a customer can only see or finalize an upload they started. */
	private async ownedAsset(uploader: MediaUploader, assetId: string): Promise<MediaAsset> {
		const asset = await this.assets.findById(assetId);
		const owned =
			asset &&
			(uploader.type === 'admin'
				? asset.uploadedBy?.type !== 'customer'
				: asset.uploadedBy?.type === 'customer' && asset.uploadedBy.id === uploader.id);
		if (!asset || !owned)
			throw new NotFoundException(codedRefusal('media_upload_not_found', 'Upload not found', 'file'));
		return asset;
	}

	private async requireAsset(assetId: string): Promise<MediaAsset> {
		const asset = await this.assets.findById(assetId);
		if (!asset || asset.deletedAt)
			throw new NotFoundException(codedRefusal('media_file_not_found', 'File not found', 'file'));
		return asset;
	}

	private async roleVersions(): Promise<Map<string, number>> {
		return new Map((await this.roles.list()).map((role) => [role.key, role.version]));
	}

	/** What is saved and its line in the edit log are one step. A service made by hand has no steps; the app wires them. */
	private step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	private async record(
		actorId: string,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	) {
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: actorId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'mediaAsset',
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

	/** Purposes an operator may upload from the admin library. */
	static readonly ADMIN_PURPOSES: readonly MediaPurpose[] = [
		'product',
		'category',
		'banner',
		'blog',
		'avatar',
		'icon',
	];

	/** For tests and health: the active locale list. */
	get activeLocales(): string[] {
		return this.languages.shop();
	}
}

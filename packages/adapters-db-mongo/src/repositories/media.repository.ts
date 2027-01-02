import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

import type { MediaAsset, MediaReplacement, SpotLuminance } from '@saha-textile/contracts';
import {
	type MediaAssetChange,
	type MediaAssetFilter,
	type MediaAssetRepository,
	type MediaCutRepository,
	type WordSpotsRepository,
	type MediaBrowseFilter,
	type MediaBrowseRepository,
	type Paginated,
	mediaCategory,
	searchWords,
} from '@saha-textile/core-domain';

import { IS_TEXT, MediaAssetModel, type MediaAssetDoc } from '../models/index';
import { photoIdsIn } from '../photo-ids';
import { sessionFrom } from '../transaction-manager';
import { MEDIA_OWNER_REGISTRY, type MediaOwnerEntry } from './media-owner-registry';

const iso = (value?: Date): string | undefined => (value ? new Date(value).toISOString() : undefined);
const isoOrNull = (value?: Date | null): string | null => (value ? new Date(value).toISOString() : null);
const dateOrNull = (value: string | null): Date | null => (value ? new Date(value) : null);
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every text that begins with `med_`, as a range an index can answer: the backtick comes right after the underscore. */
const PHOTO_ID = { $gte: 'med_', $lt: 'med`' } as const;

/** What "used by" says of a record after the kind it is (`MediaOwnerEntry.says`). */
const whoItIs = (says: MediaOwnerEntry['says'], record: Record<string, unknown>): string => {
	if (says === 'nothing') return '';
	const named =
		says === 'name' &&
		((record['title'] as Record<string, string> | undefined)?.['en'] ??
			(record['name'] as Record<string, string> | undefined)?.['en'] ??
			(record['key'] as string | undefined) ??
			(record['slug'] as string | undefined));
	return named || String(record['_id']);
};

const toAsset = (doc: MediaAssetDoc): MediaAsset =>
	({
		id: doc._id,
		kind: doc.kind,
		purpose: doc.purpose ?? 'product',
		originalStorageKey: doc.originalStorageKey ?? null,
		originalFormat: doc.originalFormat,
		originalByteSize: doc.originalByteSize,
		width: doc.width ?? null,
		height: doc.height ?? null,
		slug: doc.slug ?? 'image',
		derivatives: doc.derivatives ?? [],
		versions: doc.versions ?? [],
		replacing: doc.replacing ?? null,
		focal: doc.focal ?? null,
		cutFrom: doc.cutFrom ?? null,
		keptFiles: doc.keptFiles ?? [],
		dominantColor: doc.dominantColor ?? null,
		thumbHash: doc.thumbHash ?? null,
		visibility: doc.visibility ?? 'public',
		processing: {
			state: doc.processing?.state ?? 'awaiting_upload',
			attempts: doc.processing?.attempts ?? 0,
			error: doc.processing?.error ?? null,
			processedAt: isoOrNull(doc.processing?.processedAt),
		},
		warnings: doc.warnings ?? [],
		servesAsPrimary: doc.servesAsPrimary ?? false,
		maxDisplayWidth: doc.maxDisplayWidth ?? null,
		renditions: doc.renditions ?? [],
		hlsPlaylistKey: doc.hlsPlaylistKey ?? null,
		durationSeconds: doc.durationSeconds ?? null,
		text: { alt: {}, title: {}, caption: {}, ...doc.text },
		status: doc.status,
		uploadedBy: doc.uploadedBy ?? null,
		deletedAt: isoOrNull(doc.deletedAt),
		folderId: doc.folderId ?? null,
		displayName: doc.displayName ?? null,
		sha256: doc.sha256 ?? null,
		trashedAt: isoOrNull(doc.trashedAt),
		trashedFrom: doc.trashedFrom ?? null,
		createdAt: iso(doc.createdAt),
		updatedAt: iso(doc.updatedAt),
	}) as MediaAsset;

/** The persisted shape of an asset, minus the id and timestamps Mongo owns. */
const toDoc = (asset: MediaAsset) => {
	const { id: _id, deletedAt, createdAt: _createdAt, updatedAt: _updatedAt, processing, trashedAt, ...rest } = asset;
	return {
		...rest,
		processing: { ...processing, processedAt: dateOrNull(processing.processedAt) },
		deletedAt: dateOrNull(deletedAt),
		folderId: asset.folderId ?? null,
		displayName: asset.displayName ?? null,
		sha256: asset.sha256 ?? null,
		trashedAt: dateOrNull(trashedAt ?? null),
		trashedFrom: asset.trashedFrom ?? null,
		// Stored so the Media page can filter by it with an index.
		category: mediaCategory(asset.originalFormat, asset.displayName ?? asset.slug),
	};
};

/** The bytes an asset takes, for the size sort. */
const sizeField = {
	$add: [
		{ $ifNull: ['$originalByteSize', 0] },
		{ $sum: { $map: { input: { $ifNull: ['$derivatives', []] }, as: 'd', in: { $ifNull: ['$$d.byteSize', 0] } } } },
	],
};

/** Photos (not deleted, not in Trash) holding a ready version of this profile made with settings before `version`. */
const olderVersionsFilter = (profileKey: string, version: number) => ({
	deletedAt: null,
	trashedAt: null,
	versions: { $elemMatch: { profileKey, state: 'ready', profileVersion: { $lt: version } } },
});

/** A run that waits for a photo's files to be deleted asks again this often. */
const HELD_ASK_MS = 250;

/**
 * A Replace cleared in one write: the file of its new photo goes among the kept files, due now, so that nothing that stops
 * afterwards can leave it behind. A Replace on the photo's own original (a focal point, a new name, a refresh) leaves no file.
 */
const clearedReplace = (now: string) => {
	const kept = { $ifNull: ['$keptFiles', []] };
	const left = { keys: ['$replacing.key'], bytes: 0, deleteAfter: now, reason: '$replacing.reason' };
	return {
		replacing: null,
		keptFiles: {
			$cond: [
				{ $eq: ['$replacing.key', { $ifNull: ['$originalStorageKey', null] }] },
				kept,
				{ $concatArrays: [kept, [left]] },
			],
		},
	};
};

export class MongoMediaAssetRepository
	implements MediaAssetRepository, MediaBrowseRepository, WordSpotsRepository, MediaCutRepository
{
	/** The words check's measurement on one version (Page Builder SG-1); the rest of the photo is left as it is. */
	async setWordSpots(assetId: string, versionId: string, spots: SpotLuminance[]): Promise<void> {
		await MediaAssetModel.collection.updateOne(
			{ _id: assetId as never, 'versions.id': versionId },
			{ $set: { 'versions.$.wordSpots': spots } },
		);
	}

	async findById(assetId: string): Promise<MediaAsset | null> {
		const doc = await MediaAssetModel.findById(assetId)
			.session(sessionFrom() ?? null)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	async findManyByIds(assetIds: readonly string[]): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({ _id: { $in: [...assetIds] } })
			.session(sessionFrom() ?? null)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async listAfter(assetId: string, limit: number): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({ _id: { $gt: assetId } })
			.sort({ _id: 1 })
			.limit(limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async list(filter: MediaAssetFilter): Promise<Paginated<MediaAsset>> {
		const query: Record<string, unknown> = {};
		if (filter.kind) query.kind = filter.kind;
		if (filter.status) query.status = filter.status;
		if (filter.purpose) query.purpose = filter.purpose;
		// Soft-deleted assets are hidden unless the caller is a GC/admin surface asking for them.
		if (!filter.includeDeleted) query.deletedAt = null;
		if (filter.search) {
			const pattern = new RegExp(escapeRegex(filter.search), 'i');
			query.$or = [{ slug: pattern }, { 'text.alt.en': pattern }, { _id: pattern }];
		}

		const page = filter.page && filter.page > 0 ? filter.page : 1;
		const pageSize = filter.pageSize && filter.pageSize > 0 ? filter.pageSize : 24;

		const [docs, total] = await Promise.all([
			MediaAssetModel.find(query)
				.sort({ createdAt: -1, _id: -1 })
				.skip((page - 1) * pageSize)
				.limit(pageSize)
				.lean<MediaAssetDoc[]>()
				.exec(),
			MediaAssetModel.countDocuments(query).exec(),
		]);

		return { items: docs.map(toAsset), total, page, pageSize };
	}

	async create(asset: MediaAsset): Promise<MediaAsset> {
		await MediaAssetModel.create([{ _id: asset.id, ...toDoc(asset) }], { session: sessionFrom() });
		return asset;
	}

	async change(
		assetId: string,
		{ processing, text, ...fields }: MediaAssetChange,
		from?: readonly MediaAsset['processing']['state'][],
	): Promise<MediaAsset | null> {
		const named = (part: object | undefined, under = ''): [string, unknown][] =>
			Object.entries(part ?? {})
				.filter(([, value]) => value !== undefined)
				.map(([field, value]) => [`${under}${field}`, value]);
		const doc = await MediaAssetModel.findOneAndUpdate(
			{ _id: assetId, ...(from ? { 'processing.state': { $in: [...from] } } : {}) },
			// The model reads `processedAt`, given as text, as the moment it is.
			{
				$set: Object.fromEntries([
					...named(fields),
					...named(processing, 'processing.'),
					...named(text, 'text.'),
				]),
			},
			{ returnDocument: 'after', session: sessionFrom() },
		)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	/**
	 * Counts the owners currently pointing at this asset, across every registered path
	 * (`MEDIA_OWNER_REGISTRY`). Assets are REUSABLE, so detaching one owner must never delete
	 * bytes another still renders.
	 */
	/** A photo's swatch cuts (brief P11), oldest first; not ones in Trash or deleted. */
	async findCutsOf(photoId: string): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({ 'cutFrom.assetId': photoId, deletedAt: null, trashedAt: null })
			.sort({ createdAt: 1 })
			.session(sessionFrom() ?? null)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	/** Swatch cuts made before this moment and not deleted (the daily sweep checks each one's uses). */
	async findCutsMadeBefore(before: Date): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({
			'cutFrom.assetId': IS_TEXT,
			deletedAt: null,
			createdAt: { $lt: before },
		})
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async countReferences(assetId: string): Promise<number> {
		let count = 0;
		// Straight to the collection: a place the model doesn't declare would be dropped from mongoose's own filter,
		// and every record would count. One after the other, as it may be asked inside a step.
		for (const { model, path } of MEDIA_OWNER_REGISTRY)
			count += await model.collection.countDocuments({ [path]: assetId } as never, { session: sessionFrom() });
		return count;
	}

	async claimForProcessing(assetId: string, options?: { allowReady?: boolean }): Promise<MediaAsset | null> {
		const states = ['queued', 'failed', ...(options?.allowReady ? ['ready'] : [])];
		const doc = await MediaAssetModel.findOneAndUpdate(
			{ _id: assetId, 'processing.state': { $in: states }, deletedAt: null },
			[
				{
					$set: {
						'processing.state': 'processing',
						'processing.attempts': {
							$cond: [
								{ $eq: ['$processing.state', 'ready'] },
								1,
								{ $add: [{ $ifNull: ['$processing.attempts', 0] }, 1] },
							],
						},
					},
				},
			],
			{ returnDocument: 'after', updatePipeline: true },
		)
			.lean<MediaAssetDoc>()
			.exec();
		if (!doc) return null;
		await this.filesGone(assetId);
		return toAsset(doc);
	}

	/** The time of a change stays as it was: the safety net puts waiting work back by it. */
	async holdFiles(assetIds: readonly string[], ms: number): Promise<string> {
		const hold = randomUUID();
		const running = {
			$filter: {
				input: { $ifNull: ['$filesHeld', []] },
				as: 'one',
				cond: { $gt: ['$$one.until', '$$NOW'] },
			},
		};
		await MediaAssetModel.updateMany(
			{ _id: { $in: [...assetIds] } },
			[{ $set: { filesHeld: { $concatArrays: [running, [{ hold, until: { $add: ['$$NOW', ms] } }]] } } }],
			{ updatePipeline: true, timestamps: false },
		).exec();
		return hold;
	}

	async releaseFiles(assetIds: readonly string[], hold: string): Promise<void> {
		await MediaAssetModel.updateMany(
			{ _id: { $in: [...assetIds] } },
			{ $pull: { filesHeld: { hold } } },
			{ timestamps: false },
		).exec();
	}

	/**
	 * Answers once no deletion of the photo's files is under way. Asked after the photo was taken, so that a deletion that
	 * starts later sees in the record that its pictures are being made.
	 */
	private async filesGone(assetId: string): Promise<void> {
		const held = { _id: assetId, $expr: { $gt: [{ $max: '$filesHeld.until' }, '$$NOW'] } };
		while (await MediaAssetModel.exists(held).exec()) await pause(HELD_ASK_MS);
	}

	/** One entry a file, so that the write that ends the run can take off exactly its own. The time of a change stays. */
	async aboutToWrite(assetId: string, { key, bytes }: { key: string; bytes: number }, now: string): Promise<void> {
		await MediaAssetModel.updateOne(
			{ _id: assetId },
			{ $push: { keptFiles: { keys: [key], bytes, deleteAfter: now, reason: 'removed' } } },
			{ timestamps: false },
		).exec();
	}

	async settleVersions(input: Parameters<MediaAssetRepository['settleVersions']>[0]): Promise<MediaAsset | null> {
		const { processing, ...facts } = input.set;
		const $set: Record<string, unknown> = {
			...facts,
			'processing.state': processing.state,
			'processing.error': processing.error,
			'processing.processedAt': dateOrNull(processing.processedAt),
		};
		const arrayFilters = input.versions.map((version, index) => ({ [`v${index}.id`]: version.id }));
		input.versions.forEach((version, index) => {
			$set[`versions.$[v${index}]`] = version;
		});
		const doc = await MediaAssetModel.findOneAndUpdate(
			{ _id: input.assetId },
			{
				$set,
				...(input.addDerivatives.length
					? {
							$push: { derivatives: { $each: [...input.addDerivatives] } },
							$pull: {
								keptFiles: { keys: { $in: input.addDerivatives.map((file) => [file.storageKey]) } },
							},
						}
					: {}),
			},
			{ arrayFilters, returnDocument: 'after' },
		)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	/**
	 * One write for Reprocess: new versions must still be missing and retried ones still failed, or nothing changes
	 * (another admin got there first; the caller reads the photo again). A pipeline update, because a push and an
	 * in-place change to the same list can't share one ordinary update.
	 */
	async addVersions(input: Parameters<MediaAssetRepository['addVersions']>[0]): Promise<MediaAsset | null> {
		if (!input.add.length && !input.retry.length) return this.findById(input.assetId);
		const guards: Record<string, unknown>[] = [];
		if (input.add.length) guards.push({ 'versions.id': { $nin: input.add.map((version) => version.id) } });
		for (const version of input.retry)
			guards.push({ versions: { $elemMatch: { id: version.id, state: 'failed' } } });
		const current = { $ifNull: ['$versions', []] };
		const kept = input.retry.length
			? {
					$map: {
						input: current,
						as: 'v',
						in: {
							$switch: {
								branches: input.retry.map((version) => ({
									case: { $eq: ['$$v.id', version.id] },
									then: { $literal: version },
								})),
								default: '$$v',
							},
						},
					},
				}
			: current;
		// Not while a Replace runs: its swap writes every version at once (step 3b).
		guards.push({ $or: [{ replacing: null }, { 'replacing.phase': 'failed' }] });
		const doc = await MediaAssetModel.findOneAndUpdate(
			{ _id: input.assetId, deletedAt: null, $and: guards },
			[{ $set: { versions: { $concatArrays: [kept, { $literal: [...input.add] }] } } }],
			{ returnDocument: 'after', updatePipeline: true, session: sessionFrom() },
		)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	async startReplace(assetId: string, replacing: MediaReplacement): Promise<MediaAsset | null> {
		const doc = await MediaAssetModel.findOneAndUpdate(
			{
				_id: assetId,
				deletedAt: null,
				$or: [{ replacing: null }, { 'replacing.phase': 'failed' }],
				'versions.state': { $ne: 'making' },
			},
			{ $set: { replacing } },
			{ returnDocument: 'after', session: sessionFrom() },
		)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	async moveReplace(
		assetId: string,
		from: readonly MediaReplacement['phase'][],
		change: Partial<MediaReplacement> | null,
	): Promise<MediaAsset | null> {
		const inPhase = { _id: assetId, 'replacing.phase': { $in: [...from] } };
		const moving = change
			? MediaAssetModel.findOneAndUpdate(
					inPhase,
					{
						$set: Object.fromEntries(
							Object.entries(change).map(([field, value]) => [`replacing.${field}`, value]),
						),
					},
					{ returnDocument: 'after', session: sessionFrom() },
				)
			: MediaAssetModel.findOneAndUpdate(inPhase, [{ $set: clearedReplace(new Date().toISOString()) }], {
					returnDocument: 'after',
					updatePipeline: true,
					session: sessionFrom(),
				});
		const doc = await moving.lean<MediaAssetDoc>().exec();
		if (!doc) return null;
		if (change?.phase === 'making') await this.filesGone(assetId);
		return toAsset(doc);
	}

	async finishReplace(input: Parameters<MediaAssetRepository['finishReplace']>[0]): Promise<MediaAsset | null> {
		const doc = await MediaAssetModel.findOneAndUpdate(
			{ _id: input.assetId, 'replacing.phase': 'making' },
			{
				$set: {
					...input.set,
					derivatives: [...input.derivatives],
					versions: [...input.versions],
					keptFiles: [...input.keptFiles],
					replacing: null,
				},
			},
			{ returnDocument: 'after', session: sessionFrom() },
		)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	async listWithOlderVersions(input: {
		profileKey: string;
		version: number;
		after: string | null;
		limit: number;
	}): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({
			...olderVersionsFilter(input.profileKey, input.version),
			...(input.after ? { _id: { $gt: input.after } } : {}),
		})
			.sort({ _id: 1 })
			.limit(input.limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async refreshCounts(
		profileKey: string,
		version: number,
	): Promise<{ older: number; running: number; failed: number }> {
		const mine = { 'replacing.reason': 'refresh', 'replacing.profileKey': profileKey, deletedAt: null };
		const [older, running, failed] = await Promise.all([
			MediaAssetModel.countDocuments(olderVersionsFilter(profileKey, version)).exec(),
			MediaAssetModel.countDocuments({ ...mine, 'replacing.phase': { $in: ['queued', 'making'] } }).exec(),
			MediaAssetModel.countDocuments({ ...mine, 'replacing.phase': 'failed' }).exec(),
		]);
		return { older, running, failed };
	}

	async setFocal(assetId: string, focal: { x: number; y: number } | null): Promise<void> {
		await MediaAssetModel.updateOne({ _id: assetId }, { $set: { focal } }, { session: sessionFrom() }).exec();
	}

	async listKeptDue(before: string, limit: number): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({ 'keptFiles.deleteAfter': { $lte: before } })
			.limit(limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async dropKept(assetId: string, before: string): Promise<void> {
		await MediaAssetModel.updateOne(
			{ _id: assetId },
			{ $pull: { keptFiles: { deleteAfter: { $lte: before } } } },
		).exec();
	}

	async removeVersion(assetId: string, versionId: string, now: string): Promise<MediaAsset | null> {
		const versions = { $ifNull: ['$versions', []] };
		const derivatives = { $ifNull: ['$derivatives', []] };
		const own = { $filter: { input: derivatives, as: 'd', cond: { $eq: ['$$d.versionId', versionId] } } };
		const gone = {
			keys: { $map: { input: own, as: 'd', in: '$$d.storageKey' } },
			bytes: { $sum: { $map: { input: own, as: 'd', in: '$$d.byteSize' } } },
			deleteAfter: now,
			reason: 'removed',
		};
		const doc = await MediaAssetModel.findOneAndUpdate(
			{
				_id: assetId,
				versions: { $elemMatch: { id: versionId, state: { $ne: 'making' } } },
				// A Replace that is being made writes every version at once.
				'replacing.phase': { $nin: ['queued', 'making'] },
			},
			[
				{
					$set: {
						versions: { $filter: { input: versions, as: 'v', cond: { $ne: ['$$v.id', versionId] } } },
						derivatives: {
							$filter: { input: derivatives, as: 'd', cond: { $ne: ['$$d.versionId', versionId] } },
						},
						keptFiles: {
							$concatArrays: [
								{ $ifNull: ['$keptFiles', []] },
								{ $cond: [{ $eq: [own, []] }, [], [gone]] },
							],
						},
					},
				},
			],
			{ returnDocument: 'after', updatePipeline: true, session: sessionFrom() },
		)
			.lean<MediaAssetDoc>()
			.exec();
		return doc ? toAsset(doc) : null;
	}

	/**
	 * Files made before photo versions existed, older than their role's settings. Files of a version are written
	 * once (Media brief R4-1): a ladder edit applies to versions made afterwards, never to these.
	 */
	async listStaleForRole(input: { role: string; version: number; limit: number }): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({
			deletedAt: null,
			derivatives: {
				$elemMatch: { role: input.role, roleVersion: { $lt: input.version }, versionId: { $exists: false } },
			},
		})
			.limit(input.limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async listLiveCreatedBefore(input: {
		createdBefore: string;
		afterId: string | null;
		limit: number;
	}): Promise<MediaAsset[]> {
		const query: Record<string, unknown> = { deletedAt: null, createdAt: { $lt: new Date(input.createdBefore) } };
		if (input.afterId) query._id = { $gt: input.afterId };
		const docs = await MediaAssetModel.find(query)
			.sort({ _id: 1 })
			.limit(input.limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	/** Soft-deleted before the cutoff — the GC job's work list. */
	async listOrphans(input: { deletedBefore: string; limit: number }): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({
			deletedAt: { $ne: null, $lte: new Date(input.deletedBefore) },
		})
			.sort({ _id: 1 })
			.limit(input.limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async softDelete(assetId: string, at: string): Promise<void> {
		await MediaAssetModel.updateOne(
			{ _id: assetId },
			{ $set: { deletedAt: new Date(at) } },
			{ session: sessionFrom() },
		).exec();
	}

	async restore(assetId: string): Promise<void> {
		await MediaAssetModel.updateOne(
			{ _id: assetId },
			{ $set: { deletedAt: null } },
			{ session: sessionFrom() },
		).exec();
	}

	/**
	 * Hard delete — only for a GC'd orphan or an explicit privacy/legal purge. The caller
	 * must have confirmed `countReferences === 0` and that the grace period elapsed;
	 * removing the Spaces objects is the caller's job too, since storage is a separate port.
	 */
	async hardDelete(assetId: string, from?: readonly MediaAsset['processing']['state'][]): Promise<boolean> {
		const { deletedCount } = await MediaAssetModel.deleteOne(
			{ _id: assetId, ...(from ? { 'processing.state': { $in: [...from] } } : {}) },
			{ session: sessionFrom() },
		).exec();
		return deletedCount > 0;
	}

	async hardDeleteTrashed(photos: ReadonlyArray<{ id: string; trashedAt: string }>): Promise<void> {
		await MediaAssetModel.bulkWrite(
			photos.map(({ id, trashedAt }) => ({
				deleteOne: { filter: { _id: id, trashedAt: new Date(trashedAt) } },
			})),
			{ ordered: false, session: sessionFrom() },
		);
	}

	// --- The Media page (step 1) ------------------------------------------------------------

	async browse(filter: MediaBrowseFilter): Promise<Paginated<MediaAsset>> {
		const query: Record<string, unknown> = { deletedAt: null, trashedAt: filter.trashed ? { $ne: null } : null };
		if (filter.folderId !== undefined) query.folderId = filter.folderId;
		if (filter.withinFolders) query.folderId = { $in: [...filter.withinFolders] };
		if (filter.categories?.length) {
			const wanted = filter.category
				? filter.categories.filter((one) => one === filter.category)
				: filter.categories;
			query.category = { $in: [...wanted] };
		} else if (filter.category) query.category = filter.category;
		if (filter.ids || filter.excludeIds) {
			query._id = {
				...(filter.ids ? { $in: [...filter.ids] } : {}),
				...(filter.excludeIds ? { $nin: [...filter.excludeIds] } : {}),
			};
		}
		if (filter.states?.length) query['processing.state'] = { $in: [...filter.states] };
		if (filter.minBytes !== undefined || filter.maxBytes !== undefined) {
			query.originalByteSize = {
				...(filter.minBytes !== undefined ? { $gte: filter.minBytes } : {}),
				...(filter.maxBytes !== undefined ? { $lt: filter.maxBytes } : {}),
			};
		}
		if (filter.createdSince || filter.createdBefore) {
			query.createdAt = {
				...(filter.createdSince ? { $gte: new Date(filter.createdSince) } : {}),
				...(filter.createdBefore ? { $lt: new Date(filter.createdBefore) } : {}),
			};
		}
		if (filter.kinds?.length) query.kind = { $in: [...filter.kinds] };
		if (filter.withVersionOf) {
			query.versions = { $elemMatch: { profileKey: filter.withVersionOf, state: 'ready' } };
		} else if (filter.withoutVersionOf) {
			query.versions = { $not: { $elemMatch: { profileKey: filter.withoutVersionOf, state: 'ready' } } };
		}
		// Search (4e): every word must be in the name, the web file name, the alt text or caption in any language,
		// or the name of the file's folder or a folder above it.
		const words = searchWords(filter.search);
		if (words.length) {
			// Language codes become field names, so only plain codes are read (“en”, “bn”, “pt-BR”).
			const locales = (filter.searchLocales?.length ? filter.searchLocales : ['en', 'bn']).filter((code) =>
				/^[a-z]{2,8}(?:-[a-z0-9]{2,8})*$/i.test(code),
			);
			query.$and = words.map((word) => {
				const pattern = new RegExp(escapeRegex(word), 'i');
				const folders = filter.searchFolders?.[word.toLowerCase()] ?? [];
				return {
					$or: [
						{ displayName: pattern },
						{ slug: pattern },
						...locales.flatMap((locale) => [
							{ [`text.alt.${locale}`]: pattern },
							{ [`text.caption.${locale}`]: pattern },
						]),
						...(folders.length ? [{ folderId: { $in: [...folders] } }] : []),
					],
				};
			});
		}
		const direction = filter.direction === 'desc' ? -1 : 1;
		const page = Math.max(1, filter.page);
		const pageSize = Math.max(1, filter.pageSize);
		const sort: Record<string, 1 | -1> =
			filter.sort === 'created'
				? { createdAt: direction, _id: direction }
				: filter.sort === 'size'
					? { size: direction, _id: 1 }
					: { sortName: direction, _id: 1 };
		const [rows, total] = await Promise.all([
			MediaAssetModel.aggregate<MediaAssetDoc>([
				{ $match: query },
				{ $addFields: { size: sizeField, sortName: { $toLower: { $ifNull: ['$displayName', '$slug'] } } } },
				{ $sort: sort },
				{ $skip: (page - 1) * pageSize },
				{ $limit: pageSize },
			]).exec(),
			MediaAssetModel.countDocuments(query).exec(),
		]);
		return { items: rows.map(toAsset), total, page, pageSize };
	}

	async findBySha256(hashes: readonly string[]): Promise<MediaAsset[]> {
		if (!hashes.length) return [];
		const docs = await MediaAssetModel.find({ sha256: { $in: [...hashes] }, deletedAt: null, trashedAt: null })
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async namesIn(folderId: string | null): Promise<string[]> {
		const docs = await MediaAssetModel.find({ folderId, deletedAt: null, trashedAt: null })
			.select({ displayName: 1, slug: 1 })
			.session(sessionFrom() ?? null)
			.lean<Pick<MediaAssetDoc, 'displayName' | 'slug'>[]>()
			.exec();
		return docs.map((doc) => doc.displayName ?? doc.slug);
	}

	async findNamedIn(folderId: string | null, names: readonly string[]): Promise<MediaAsset[]> {
		if (!names.length) return [];
		const list = [...names];
		// A file shows its Media name, or its web file name when it has none (older photos).
		const docs = await MediaAssetModel.find({
			folderId,
			deletedAt: null,
			trashedAt: null,
			$or: [{ displayName: { $in: list } }, { displayName: null, slug: { $in: list } }],
		})
			.collation({ locale: 'en', strength: 2 })
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async moveTo(ids: readonly string[], folderId: string | null): Promise<void> {
		await MediaAssetModel.updateMany(
			{ _id: { $in: [...ids] } },
			{ $set: { folderId } },
			{ session: sessionFrom() },
		).exec();
	}

	async rename(id: string, name: string): Promise<void> {
		await MediaAssetModel.updateOne(
			{ _id: id },
			{ $set: { displayName: name } },
			{ session: sessionFrom() },
		).exec();
	}

	async setTrashed(
		ids: readonly string[],
		at: string | null,
		from: ReadonlyMap<string, string | null>,
		restoreTo?: ReadonlyMap<string, string | null>,
	): Promise<void> {
		// One write for all the files of one place, so a folder with thousands of them takes as many writes as it has
		// folders in it. `undefined`: the file comes back where it lies.
		const places = new Map<string | null | undefined, string[]>();
		for (const id of ids) {
			const place = at ? (from.get(id) ?? null) : restoreTo?.get(id);
			const files = places.get(place);
			if (files) files.push(id);
			else places.set(place, [id]);
		}
		for (const [place, files] of places) {
			const back = { trashedAt: null, trashedFrom: null, ...(place === undefined ? {} : { folderId: place }) };
			await MediaAssetModel.updateMany(
				{ _id: { $in: files } },
				{ $set: at ? { trashedAt: new Date(at), trashedFrom: place } : back },
				{ session: sessionFrom() },
			).exec();
		}
	}

	async usage(): Promise<{ originals: number; versions: number; files: number; trash: number }> {
		const rows = await MediaAssetModel.aggregate<{
			_id: { trashed: boolean; kind: string };
			originals: number;
			versions: number;
		}>([
			{ $match: { deletedAt: null } },
			{
				$group: {
					_id: { trashed: { $ne: [{ $ifNull: ['$trashedAt', null] }, null] }, kind: '$kind' },
					originals: { $sum: { $ifNull: ['$originalByteSize', 0] } },
					versions: { $sum: { $subtract: [sizeField, { $ifNull: ['$originalByteSize', 0] }] } },
				},
			},
		]).exec();
		const total = { originals: 0, versions: 0, files: 0, trash: 0 };
		for (const row of rows) {
			if (row._id.trashed) total.trash += row.originals + row.versions;
			else if (row._id.kind === 'file') total.files += row.originals;
			else {
				total.originals += row.originals;
				total.versions += row.versions;
			}
		}
		return total;
	}

	async listTrashedBefore(cutoff: string, limit: number): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({ trashedAt: { $ne: null, $lte: new Date(cutoff) }, deletedAt: null })
			.sort({ trashedAt: 1 })
			.limit(limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async listUnfinishedBefore(cutoff: string, limit: number): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({
			'processing.state': 'awaiting_upload',
			deletedAt: null,
			createdAt: { $lt: new Date(cutoff) },
		})
			.sort({ createdAt: 1 })
			.limit(limit)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}

	async totalsByFolder(folderIds: readonly string[]): Promise<{ folderId: string; files: number; bytes: number }[]> {
		const rows = await MediaAssetModel.aggregate<{ _id: string; files: number; bytes: number }>([
			{ $match: { folderId: { $in: [...folderIds] }, deletedAt: null, trashedAt: null } },
			{ $group: { _id: '$folderId', files: { $sum: 1 }, bytes: { $sum: sizeField } } },
		]).exec();
		return rows.map((row) => ({ folderId: row._id, files: row.files, bytes: row.bytes }));
	}

	async referencedIds(): Promise<string[]> {
		const found = new Set<string>();
		for (const entry of MEDIA_OWNER_REGISTRY) {
			const named = { [entry.path]: PHOTO_ID } as never;
			for (const value of await entry.model.collection.distinct(entry.path, named)) {
				if (typeof value === 'string' && value.startsWith('med_')) found.add(value);
			}
		}
		return [...found];
	}

	async sameFileGroups(limit: number): Promise<{ sha256: string; ids: string[] }[]> {
		const groups = await MediaAssetModel.aggregate<{ _id: string; ids: string[] }>([
			{ $match: { sha256: IS_TEXT, deletedAt: null, trashedAt: null } },
			{ $sort: { createdAt: 1, _id: 1 } },
			{ $group: { _id: '$sha256', ids: { $push: '$_id' } } },
			{ $match: { 'ids.1': { $exists: true } } },
			{ $addFields: { copies: { $size: '$ids' } } },
			{ $sort: { copies: -1, _id: 1 } },
			{ $limit: Math.max(1, limit) },
		]).exec();
		return groups.map((group) => ({ sha256: group._id, ids: group.ids }));
	}

	async whereUsed(ids: readonly string[]): Promise<Map<string, string[]>> {
		const found = new Map<string, string[]>();
		if (!ids.length) return found;
		const wanted = new Set(ids);
		for (const entry of MEDIA_OWNER_REGISTRY) {
			const owners = await entry.model.collection
				.find({ [entry.path]: { $in: [...ids] } } as never, {
					projection: { [entry.path]: 1, title: 1, name: 1, key: 1, slug: 1 },
					session: sessionFrom(),
				})
				.toArray();
			for (const owner of owners) {
				const label = [entry.owner, whoItIs(entry.says, owner)].filter(Boolean).join(' · ');
				for (const id of photoIdsIn(owner)) {
					if (!wanted.has(id)) continue;
					const list = found.get(id) ?? [];
					if (!list.includes(label)) list.push(label);
					found.set(id, list);
				}
			}
		}
		return found;
	}

	async trashedIn(folderIds: readonly string[]): Promise<Array<{ id: string; trashedAt: string }>> {
		const docs = await MediaAssetModel.find(
			{ folderId: { $in: [...folderIds] }, trashedAt: { $ne: null }, deletedAt: null },
			{ trashedAt: 1 },
		)
			.session(sessionFrom() ?? null)
			.lean<Array<{ _id: string; trashedAt: Date }>>()
			.exec();
		return docs.map((doc) => ({ id: doc._id, trashedAt: doc.trashedAt.toISOString() }));
	}

	async listInFolders(folderIds: readonly string[]): Promise<MediaAsset[]> {
		const docs = await MediaAssetModel.find({ folderId: { $in: [...folderIds] }, deletedAt: null })
			.session(sessionFrom() ?? null)
			.lean<MediaAssetDoc[]>()
			.exec();
		return docs.map(toAsset);
	}
}

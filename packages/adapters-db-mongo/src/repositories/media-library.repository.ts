import { MediaFolder, ShareLink } from '@saha-textile/contracts';
import type {
	MediaFavouriteRepository,
	MediaFolderRepository,
	ShareLinkRepository,
	StorageLedgerRepository,
} from '@saha-textile/core-domain';

import {
	MediaAssetModel,
	MediaFavouriteModel,
	MediaFolderModel,
	MediaShareLinkModel,
	StorageReservationModel,
	type MediaFavouriteDoc,
	type MediaFolderDoc,
	type MediaShareLinkDoc,
} from '../models/index';
import { MongoTransactionManager, sessionFrom } from '../transaction-manager';

const iso = (value?: Date | null): string | null => (value ? new Date(value).toISOString() : null);
const date = (value: string | null | undefined): Date | null => (value ? new Date(value) : null);

const toFolder = (doc: MediaFolderDoc): MediaFolder =>
	MediaFolder.parse({
		id: doc._id,
		parentId: doc.parentId ?? null,
		name: doc.name,
		ancestors: doc.ancestors ?? [],
		files: doc.files ?? 0,
		bytes: doc.bytes ?? 0,
		trashedAt: iso(doc.trashedAt),
		trashedFrom: doc.trashedFrom ?? null,
		createdBy: doc.createdBy ?? null,
		createdAt: iso(doc.createdAt) ?? undefined,
		updatedAt: iso(doc.updatedAt) ?? undefined,
	});

/** Bytes an asset takes: the original plus every made size. */
export const assetBytesExpression = {
	$add: [
		{ $ifNull: ['$originalByteSize', 0] },
		{ $sum: { $map: { input: { $ifNull: ['$derivatives', []] }, as: 'd', in: { $ifNull: ['$$d.byteSize', 0] } } } },
	],
};

type FolderFigures = Pick<MediaFolderDoc, 'files' | 'bytes'>;
type FolderPlace = Pick<MediaFolderDoc, '_id' | 'parentId' | 'ancestors' | 'trashedAt' | 'files' | 'bytes'>;

/** The deepest first, so that a folder is worked out after every folder in it. */
const deepestFirst = <T extends Pick<MediaFolderDoc, 'ancestors'>>(folders: T[]): T[] =>
	folders.sort((a, b) => b.ancestors.length - a.ancestors.length);

export class MongoMediaFolderRepository implements MediaFolderRepository {
	private readonly transactions = new MongoTransactionManager();

	async findById(id: string): Promise<MediaFolder | null> {
		const doc = await MediaFolderModel.findById(id)
			.session(sessionFrom() ?? null)
			.lean<MediaFolderDoc>()
			.exec();
		return doc ? toFolder(doc) : null;
	}

	async findManyByIds(ids: readonly string[]): Promise<MediaFolder[]> {
		const docs = await MediaFolderModel.find({ _id: { $in: [...ids] } })
			.session(sessionFrom() ?? null)
			.lean<MediaFolderDoc[]>()
			.exec();
		return docs.map(toFolder);
	}

	async listChildren(parentId: string | null, options: { trashed: boolean }): Promise<MediaFolder[]> {
		const docs = await MediaFolderModel.find({ parentId, trashedAt: options.trashed ? { $ne: null } : null })
			.collation({ locale: 'en', strength: 2 })
			.sort({ name: 1 })
			.session(sessionFrom() ?? null)
			.lean<MediaFolderDoc[]>()
			.exec();
		return docs.map(toFolder);
	}

	async listAll(): Promise<MediaFolder[]> {
		const docs = await MediaFolderModel.find({ trashedAt: null })
			.collation({ locale: 'en', strength: 2 })
			.sort({ name: 1 })
			.lean<MediaFolderDoc[]>()
			.exec();
		return docs.map(toFolder);
	}

	async listSubtree(id: string): Promise<MediaFolder[]> {
		const docs = await MediaFolderModel.find({ $or: [{ _id: id }, { ancestors: id }] })
			.session(sessionFrom() ?? null)
			.lean<MediaFolderDoc[]>()
			.exec();
		return docs.map(toFolder);
	}

	async listTrashed(): Promise<MediaFolder[]> {
		const docs = await MediaFolderModel.find({ trashedAt: { $ne: null } })
			.sort({ trashedAt: -1 })
			.lean<MediaFolderDoc[]>()
			.exec();
		return docs.map(toFolder);
	}

	async save(folder: MediaFolder): Promise<MediaFolder> {
		const parsed = MediaFolder.parse(folder);
		const { id, createdAt: _c, updatedAt: _u, trashedAt, ...rest } = parsed;
		await MediaFolderModel.updateOne(
			{ _id: id },
			{ $set: { ...rest, trashedAt: date(trashedAt) } },
			{ upsert: true, session: sessionFrom() },
		).exec();
		return (await this.findById(id)) as MediaFolder;
	}

	async move(id: string, parentId: string | null, ancestors: readonly string[]): Promise<void> {
		const session = sessionFrom() ?? null;
		const folder = await MediaFolderModel.findById(id).session(session).lean<MediaFolderDoc>().exec();
		if (!folder) return;
		const before = [...(folder.ancestors ?? []), id];
		const after = [...ancestors, id];
		await MediaFolderModel.updateOne({ _id: id }, { $set: { parentId, ancestors: [...ancestors] } })
			.session(session)
			.exec();
		// Everything inside keeps its own part of the path below this folder.
		const inside = await MediaFolderModel.find({ ancestors: id }).session(session).lean<MediaFolderDoc[]>().exec();
		for (const child of inside) {
			const own = child.ancestors.slice(before.length);
			await MediaFolderModel.updateOne({ _id: child._id }, { $set: { ancestors: [...after, ...own] } })
				.session(session)
				.exec();
		}
	}

	async setTrashed(
		ids: readonly string[],
		at: string | null,
		from: ReadonlyMap<string, string | null>,
	): Promise<void> {
		for (const id of ids) {
			await MediaFolderModel.updateOne(
				{ _id: id },
				{ $set: at ? { trashedAt: new Date(at), trashedFrom: from.get(id) ?? null } : { trashedAt: null } },
				{ session: sessionFrom() },
			).exec();
		}
	}

	async hardDelete(ids: readonly string[]): Promise<void> {
		await MediaFolderModel.deleteMany({ _id: { $in: [...ids] } }, { session: sessionFrom() }).exec();
	}

	/**
	 * One step, the caller's or one of its own: of two changes at one moment the later one counts what the first saved.
	 * A folder holds its own files and what the folders in it hold, so only the files of the folders named here and of
	 * those above them are read.
	 */
	async recount(ids: readonly string[]): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			const session = sessionFrom(context) ?? null;
			const asked = await this.findManyByIds(ids);
			const folders = await this.findManyByIds([
				...new Set(asked.flatMap((folder) => [folder.id, ...folder.ancestors])),
			]);
			for (const { id } of deepestFirst(folders)) {
				const files = await MediaAssetModel.aggregate<FolderFigures>([
					{ $match: { folderId: id, trashedAt: null, deletedAt: null } },
					{ $group: { _id: null, files: { $sum: 1 }, bytes: { $sum: assetBytesExpression } } },
				])
					.session(session)
					.exec();
				const inside = await MediaFolderModel.find({ parentId: id, trashedAt: null })
					.select({ files: 1, bytes: 1 })
					.session(session)
					.lean<FolderFigures[]>()
					.exec();
				const held = [...files, ...inside];
				await MediaFolderModel.updateOne(
					{ _id: id },
					{
						$set: {
							files: held.reduce((sum, part) => sum + part.files, 0),
							bytes: held.reduce((sum, part) => sum + part.bytes, 0),
						},
					},
				)
					.session(session)
					.exec();
			}
		});
	}

	async recountWrong(): Promise<number> {
		const own = await MediaAssetModel.aggregate<FolderFigures & { _id: string }>([
			{ $match: { folderId: { $type: 'string' }, trashedAt: null, deletedAt: null } },
			{ $group: { _id: '$folderId', files: { $sum: 1 }, bytes: { $sum: assetBytesExpression } } },
		]).exec();
		const folders = await MediaFolderModel.find({})
			.select({ parentId: 1, ancestors: 1, trashedAt: 1, files: 1, bytes: 1 })
			.lean<FolderPlace[]>()
			.exec();
		const held = new Map(own.map(({ _id, files, bytes }) => [_id, { files, bytes }]));
		const wrong: string[] = [];
		for (const { _id, parentId, trashedAt, files, bytes } of deepestFirst(folders)) {
			const real = held.get(_id) ?? { files: 0, bytes: 0 };
			if (files !== real.files || bytes !== real.bytes) wrong.push(_id);
			if (!parentId || trashedAt) continue;
			const above = held.get(parentId) ?? { files: 0, bytes: 0 };
			held.set(parentId, { files: above.files + real.files, bytes: above.bytes + real.bytes });
		}
		// Each in a short step of its own, so that nobody who moves a file waits for all of them.
		for (const id of wrong) await this.recount([id]);
		return wrong.length;
	}
}

const favouriteId = (userId: string, type: string, id: string) => `${userId}:${type}:${id}`;

export class MongoMediaFavouriteRepository implements MediaFavouriteRepository {
	async set(userId: string, target: { type: 'folder' | 'file'; id: string }, starred: boolean): Promise<void> {
		const _id = favouriteId(userId, target.type, target.id);
		if (!starred) {
			await MediaFavouriteModel.deleteOne({ _id }).exec();
			return;
		}
		await MediaFavouriteModel.updateOne(
			{ _id },
			{ $setOnInsert: { userId, targetType: target.type, targetId: target.id } },
			{ upsert: true },
		).exec();
	}

	async listForUser(userId: string): Promise<{ type: 'folder' | 'file'; id: string }[]> {
		const docs = await MediaFavouriteModel.find({ userId })
			.sort({ createdAt: -1 })
			.lean<MediaFavouriteDoc[]>()
			.exec();
		return docs.map((doc) => ({ type: doc.targetType as 'folder' | 'file', id: doc.targetId }));
	}

	async listAll(): Promise<{ userId: string; type: 'folder' | 'file'; id: string }[]> {
		const docs = await MediaFavouriteModel.find().sort({ createdAt: -1 }).lean<MediaFavouriteDoc[]>().exec();
		return docs.map((doc) => ({ userId: doc.userId, type: doc.targetType as 'folder' | 'file', id: doc.targetId }));
	}

	async removeTargets(type: 'folder' | 'file', ids: readonly string[]): Promise<void> {
		await MediaFavouriteModel.deleteMany(
			{ targetType: type, targetId: { $in: [...ids] } },
			{ session: sessionFrom() },
		).exec();
	}
}

const toLink = (doc: MediaShareLinkDoc): ShareLink =>
	ShareLink.parse({
		id: doc._id,
		assetId: doc.assetId,
		codeHash: doc.codeHash,
		codeEnd: doc.codeEnd,
		who: doc.who,
		expiresAt: iso(doc.expiresAt),
		passwordHash: doc.passwordHash ?? null,
		stoppedAt: iso(doc.stoppedAt),
		stoppedBecause: doc.stoppedBecause ?? null,
		opens: doc.opens ?? 0,
		lastOpenedAt: iso(doc.lastOpenedAt),
		createdBy: doc.createdBy,
		createdAt: iso(doc.createdAt) ?? new Date(0).toISOString(),
	});

export class MongoShareLinkRepository implements ShareLinkRepository {
	async create(link: ShareLink): Promise<ShareLink> {
		const parsed = ShareLink.parse(link);
		await MediaShareLinkModel.create(
			[
				{
					_id: parsed.id,
					assetId: parsed.assetId,
					codeHash: parsed.codeHash,
					codeEnd: parsed.codeEnd,
					who: parsed.who,
					expiresAt: date(parsed.expiresAt),
					passwordHash: parsed.passwordHash,
					stoppedAt: date(parsed.stoppedAt),
					stoppedBecause: parsed.stoppedBecause,
					opens: parsed.opens,
					lastOpenedAt: date(parsed.lastOpenedAt),
					createdBy: parsed.createdBy,
				},
			],
			{ session: sessionFrom() },
		);
		return (await this.findById(parsed.id)) as ShareLink;
	}

	async findById(id: string): Promise<ShareLink | null> {
		const doc = await MediaShareLinkModel.findById(id)
			.select('+passwordHash')
			.session(sessionFrom() ?? null)
			.lean<MediaShareLinkDoc>()
			.exec();
		return doc ? toLink(doc) : null;
	}

	async findByCodeHash(codeHash: string): Promise<ShareLink | null> {
		const doc = await MediaShareLinkModel.findOne({ codeHash })
			.select('+passwordHash')
			.lean<MediaShareLinkDoc>()
			.exec();
		return doc ? toLink(doc) : null;
	}

	async listForAsset(assetId: string): Promise<ShareLink[]> {
		const docs = await MediaShareLinkModel.find({ assetId })
			.select('+passwordHash')
			.sort({ createdAt: -1 })
			.lean<MediaShareLinkDoc[]>()
			.exec();
		return docs.map(toLink);
	}

	async stop(id: string, at: string): Promise<boolean> {
		const result = await MediaShareLinkModel.updateOne(
			{ _id: id, stoppedAt: null },
			{ $set: { stoppedAt: new Date(at), stoppedBecause: 'stopped' } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount === 1;
	}

	async setExpiry(id: string, expiresAt: string | null): Promise<boolean> {
		const result = await MediaShareLinkModel.updateOne(
			{ _id: id, stoppedAt: null },
			{ $set: { expiresAt: date(expiresAt) } },
			{ session: sessionFrom() },
		).exec();
		return result.matchedCount === 1;
	}

	async countOpen(id: string, at: string): Promise<void> {
		await MediaShareLinkModel.updateOne(
			{ _id: id },
			{ $inc: { opens: 1 }, $set: { lastOpenedAt: new Date(at) } },
		).exec();
	}

	async stopForAssets(assetIds: readonly string[], at: string): Promise<number> {
		const result = await MediaShareLinkModel.updateMany(
			{ assetId: { $in: [...assetIds] }, stoppedAt: null },
			{ $set: { stoppedAt: new Date(at), stoppedBecause: 'trash' } },
			{ session: sessionFrom() },
		).exec();
		return result.modifiedCount;
	}

	async removeForAssets(assetIds: readonly string[]): Promise<number> {
		if (!assetIds.length) return 0;
		const result = await MediaShareLinkModel.deleteMany(
			{ assetId: { $in: [...assetIds] } },
			{ session: sessionFrom() },
		).exec();
		return result.deletedCount;
	}
}

export class MongoStorageLedgerRepository implements StorageLedgerRepository {
	async reserve(input: { id: string; userId: string; bytes: number; expiresAt: string }): Promise<void> {
		await StorageReservationModel.updateOne(
			{ _id: input.id },
			{ $set: { userId: input.userId, bytes: input.bytes, expiresAt: new Date(input.expiresAt) } },
			{ upsert: true, session: sessionFrom() },
		).exec();
	}

	async release(id: string): Promise<void> {
		await StorageReservationModel.deleteOne({ _id: id }, { session: sessionFrom() }).exec();
	}

	async reservedBytes(now: string, exceptId?: string): Promise<number> {
		const [row] = await StorageReservationModel.aggregate<{ bytes: number }>([
			{ $match: { expiresAt: { $gt: new Date(now) }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) } },
			{ $group: { _id: null, bytes: { $sum: '$bytes' } } },
		]).exec();
		return row?.bytes ?? 0;
	}

	async findReservation(id: string) {
		const doc = await StorageReservationModel.findById(id)
			.lean<{ _id: string; userId: string; bytes: number; expiresAt: Date }>()
			.exec();
		return doc
			? { id: doc._id, userId: doc.userId, bytes: doc.bytes, expiresAt: doc.expiresAt.toISOString() }
			: null;
	}
}

import {
	connectMongo,
	disconnectMongo,
	getMongoose,
	MEDIA_OWNER_REGISTRY,
	type MediaOwnerEntry,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoEmailPictureRepository,
	MongoMediaAssetRepository,
	MongoMediaFavouriteRepository,
	MongoMediaFolderRepository,
	MongoMediaProfileRepository,
	MongoShareLinkRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { MediaAsset, MediaBrowseQuery, MediaCleanUpQuery } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MediaLibraryService } from '../src/media/media-library.service';
import { canRun } from './accuracy/boot';

/**
 * A photo or file is used while any record names it, whatever the record: one of each kind in the store's list names a
 * file of its own, and the Media page is asked to throw every one of them away.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_photo_places_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/every-place-of-a-photo-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_photo_places_test';
const ACTOR = 'adm_1';
const LONG_AGO = new Date('2026-06-01T00:00:00.000Z');

/** The lists on the way to a photo; every other step is a part of the record itself. */
const LISTS = new Set(['lines', 'rows', 'attachments', 'settlements', 'returns', 'terms', 'optionGroups']);
const naming = (path: string, photo: string): Record<string, unknown> => {
	const [first, ...rest] = path.split('.') as [string, ...string[]];
	const inner = rest.length ? naming(rest.join('.'), photo) : /Ids$|^gallery$/.test(first) ? [photo] : photo;
	return { [first]: LISTS.has(first) ? [inner] : inner };
};
const placeOf = (entry: MediaOwnerEntry) => `${entry.model.modelName}.${entry.path}`;

describe.skipIf(!canRun())('a file any record names stays (rs0)', { timeout: 60_000 }, () => {
	const assets = new MongoMediaAssetRepository();
	const library = new MediaLibraryService(
		new MongoMediaFolderRepository(),
		assets,
		assets,
		new MongoMediaFavouriteRepository(),
		new MongoShareLinkRepository(),
		{ getUrl: (key: string) => `https://cdn.example.test/${key}` } as never,
		new MongoAuditLogRepository(),
		{ enqueue: async () => undefined } as never,
		{ release: async () => undefined } as never,
		new MongoMediaProfileRepository(),
		new MongoAdminUserRepository(),
		new MongoEmailPictureRepository(),
		undefined,
		undefined,
		assets,
		new MongoTransactionManager(),
	);
	const places = MEDIA_OWNER_REGISTRY.map((entry, at) => ({ entry, id: `rec_${at}`, file: `med_place_${at}` }));
	const files = places.map(({ file }) => file);
	const inTrash = async (ids: readonly string[]) =>
		(await assets.findManyByIds(ids)).filter((asset) => asset.trashedAt).map((asset) => asset.id);

	beforeAll(async () => {
		await connectMongo({ dbName: DATABASE, autoIndex: false });
		await getMongoose().connection.dropDatabase();
		for (const id of [...files, 'med_nowhere'])
			await assets.create(
				MediaAsset.parse({
					id,
					kind: 'image',
					originalFormat: 'image/jpeg',
					originalByteSize: 1_000,
					originalStorageKey: `media/${id}/original.jpg`,
					slug: id.replaceAll('_', '-'),
				}),
			);
		await getMongoose()
			.connection.collection('mediaAssets')
			.updateMany({}, { $set: { createdAt: LONG_AGO } });
		for (const { entry, id, file } of places)
			await entry.model.collection.insertOne({
				number: id,
				name: 'A supplier’s name',
				...naming(entry.path, file),
				_id: id,
			} as never);
	}, 120_000);
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	it('Trash refuses each one, and says by which record', async () => {
		const answer = await library.trash(ACTOR, { fileIds: [...files, 'med_nowhere'], folderIds: [] });
		expect(answer.done).toBe(1);
		const refused = new Map(answer.inUse.map((row) => [row.id, row.usedOn]));
		expect(places.filter(({ file }) => !refused.has(file)).map(({ entry }) => placeOf(entry))).toEqual([]);
		expect(await inTrash([...files, 'med_nowhere'])).toEqual(['med_nowhere']);
		// A paper says what it is and its id, never whose it is: who may see Media may have no right to the paper.
		const papers = places.filter(({ entry }) => entry.says === 'id');
		expect(papers.length).toBeGreaterThan(20);
		for (const { entry, id, file } of papers) expect(refused.get(file)).toEqual([`${entry.owner} · ${id}`]);
	});

	it('the Unused view and Clean up offer none of them', async () => {
		const unused = await library.browse(ACTOR, MediaBrowseQuery.parse({ used: 'out' }));
		expect(unused.files.map((row) => row.id)).toEqual([]);
		for (const list of ['unused', 'largest'] as const) {
			const offered = await library.cleanUp(ACTOR, MediaCleanUpQuery.parse({ list }));
			expect(offered.counts).toMatchObject({ unused: 0, largest: 0 });
		}
	});
});

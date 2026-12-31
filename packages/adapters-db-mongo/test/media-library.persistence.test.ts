import { MediaAsset, MediaFolder } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo, getMongoose } from '../src/connection';
import { MediaAssetModel, MediaFolderModel, MediaShareLinkModel, StorageReservationModel } from '../src/models/index';
import {
	MongoMediaFavouriteRepository,
	MongoMediaFolderRepository,
	MongoShareLinkRepository,
	MongoStorageLedgerRepository,
} from '../src/repositories/media-library.repository';
import { MongoMediaAssetRepository } from '../src/repositories/media.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

/**
 * The Media page's records against the replica set (media build step 1): folders and their
 * paths, stars, share links, storage reservations, and the browse queries on stored files.
 * Whole-collection queries, so this file works in a database of its own, dropped at the end.
 *
 *   MONGODB_PORT=27018 MONGODB_DB_NAME=saha_textile_test RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
describe.runIf(hasMongoEnv())('media library persistence (rs0)', () => {
	const folders = new MongoMediaFolderRepository();
	const stars = new MongoMediaFavouriteRepository();
	const links = new MongoShareLinkRepository();
	const ledger = new MongoStorageLedgerRepository();
	const assets = new MongoMediaAssetRepository();
	const ownDatabase = `${buildMongoConfig().dbName}_media_library`;
	const dropOwn = async () => {
		const db = getMongoose().connection.db;
		if (db?.databaseName !== ownDatabase) throw new Error(`refusing to drop ${db?.databaseName ?? 'nothing'}`);
		await db.dropDatabase();
	};
	const NOW = '2026-11-15T10:00:00.000Z';

	const folder = (id: string, name: string, parent: MediaFolder | null = null) =>
		MediaFolder.parse({
			id,
			name,
			parentId: parent?.id ?? null,
			ancestors: parent ? [...parent.ancestors, parent.id] : [],
		});
	const file = (id: string, overrides: Record<string, unknown> = {}) =>
		MediaAsset.parse({
			id,
			kind: 'image',
			originalFormat: 'image/jpeg',
			originalByteSize: 1000,
			slug: id.replace(/_/g, '-'),
			originalStorageKey: `media/${id}/original.jpg`,
			derivatives: [
				{
					role: 'card',
					roleVersion: 1,
					width: 400,
					height: 533,
					format: 'image/webp',
					storageKey: `media/${id}/card.webp`,
					byteSize: 200,
				},
			],
			...overrides,
		});

	beforeAll(async () => {
		await disconnectMongo();
		// A fresh database: build only the indexes this file uses, not every model's (see connectMongo).
		await connectMongo({ dbName: ownDatabase, autoIndex: false });
		await dropOwn();
		await Promise.all([
			MediaFolderModel.syncIndexes(),
			StorageReservationModel.syncIndexes(),
			MediaShareLinkModel.syncIndexes(),
		]);
	});

	afterAll(async () => {
		await dropOwn();
		await disconnectMongo();
	});

	it('keeps the folder tree: children by name, a subtree, and paths rewritten on a move', async () => {
		const photos = await folders.save(folder('fld_photos', 'Product photos'));
		const banarasi = await folders.save(folder('fld_banarasi', 'Banarasi', photos));
		const bridal = await folders.save(folder('fld_bridal', 'Bridal 2027', banarasi));
		await folders.save(folder('fld_docs', 'documents'));
		expect((await folders.listChildren(null, { trashed: false })).map((row) => row.name)).toEqual([
			'documents',
			'Product photos',
		]);
		expect((await folders.listSubtree(photos.id)).map((row) => row.id).sort()).toEqual(
			['fld_banarasi', 'fld_bridal', 'fld_photos'].sort(),
		);

		// Banarasi moves under Documents: Bridal 2027 keeps its place below it.
		await folders.move(banarasi.id, 'fld_docs', ['fld_docs']);
		expect((await folders.findById(banarasi.id))?.ancestors).toEqual(['fld_docs']);
		expect((await folders.findById(bridal.id))?.ancestors).toEqual(['fld_docs', 'fld_banarasi']);

		await folders.setTrashed([bridal.id], NOW, new Map([[bridal.id, banarasi.id]]));
		expect((await folders.listTrashed()).map((row) => [row.id, row.trashedFrom])).toEqual([
			['fld_bridal', 'fld_banarasi'],
		]);
		expect((await folders.listAll()).map((row) => row.id)).not.toContain('fld_bridal');
		await folders.setTrashed([bridal.id], null, new Map());
		expect((await folders.findById(bridal.id))?.trashedAt).toBeNull();
	});

	it('browses files: one folder, a subtree search, a category, sorts, and Trash', async () => {
		await assets.create(
			file('med_red', {
				folderId: 'fld_banarasi',
				displayName: 'Red Banarasi front.jpg',
				sha256: 'a'.repeat(64),
			}),
		);
		await assets.create(
			file('med_blue', { folderId: 'fld_bridal', displayName: 'blue tant.jpg', originalByteSize: 9000 }),
		);
		await assets.create(
			file('med_pdf', {
				kind: 'file',
				originalFormat: 'application/pdf',
				derivatives: [],
				folderId: null,
				displayName: 'Banarasi catalogue.pdf',
			}),
		);
		const page = (filter: object) =>
			assets.browse({ trashed: false, sort: 'name', direction: 'asc', page: 1, pageSize: 20, ...filter });

		expect((await page({ folderId: 'fld_banarasi' })).items.map((row) => row.id)).toEqual(['med_red']);
		expect((await page({ folderId: null })).items.map((row) => row.id)).toEqual(['med_pdf']);
		expect((await page({ search: 'banarasi' })).items.map((row) => row.id)).toEqual(['med_pdf', 'med_red']);
		expect(
			(await page({ search: 'banarasi', withinFolders: ['fld_banarasi', 'fld_bridal'] })).items.map(
				(row) => row.id,
			),
		).toEqual(['med_red']);
		// Search (4e): a caption in any language given, and the folder a file sits in.
		await assets.change('med_blue', {
			text: { alt: { hi: 'नीली साड़ी' }, title: {}, caption: { bn: 'হাতে বোনা টাঙ্গাইল' } },
		});
		expect((await page({ search: 'টাঙ্গাইল' })).items.map((row) => row.id)).toEqual(['med_blue']);
		expect((await page({ search: 'नीली' })).items).toEqual([]);
		expect((await page({ search: 'नीली', searchLocales: ['en', 'bn', 'hi'] })).items.map((row) => row.id)).toEqual([
			'med_blue',
		]);
		expect(
			(await page({ search: 'wedding', searchFolders: { wedding: ['fld_bridal'] } })).items.map((row) => row.id),
		).toEqual(['med_blue']);
		// Clean up (A44): uploaded before a date, and files sharing their bytes.
		expect((await page({ createdBefore: '2000-01-01T00:00:00.000Z' })).items).toEqual([]);
		expect((await page({ createdBefore: '2999-01-01T00:00:00.000Z' })).total).toBeGreaterThanOrEqual(3);
		// A language code is a field name, so anything else is never read.
		expect((await page({ search: 'x', searchLocales: ['$where', 'a.b'] })).items).toEqual([]);
		expect((await page({ category: 'documents' })).items.map((row) => row.id)).toEqual(['med_pdf']);
		expect((await page({ sort: 'size', direction: 'desc' })).items[0]?.id).toBe('med_blue');
		expect(await assets.findById('med_red')).toMatchObject({
			folderId: 'fld_banarasi',
			displayName: 'Red Banarasi front.jpg',
		});

		expect((await assets.findBySha256(['a'.repeat(64)])).map((row) => row.id)).toEqual(['med_red']);
		await assets.create(
			file('med_red_copy', { folderId: null, displayName: 'red copy.jpg', sha256: 'a'.repeat(64) }),
		);
		const groups = await assets.sameFileGroups(10);
		expect(groups.find((group) => group.sha256 === 'a'.repeat(64))?.ids.sort()).toEqual([
			'med_red',
			'med_red_copy',
		]);
		// The copy goes again, so the counts below are untouched.
		await MediaAssetModel.deleteOne({ _id: 'med_red_copy' }).exec();
		expect(await assets.namesIn('fld_banarasi')).toEqual(['Red Banarasi front.jpg']);
		// S6: the same name, whatever the letter case, only in that folder.
		expect((await assets.findNamedIn('fld_banarasi', ['red banarasi FRONT.jpg'])).map((row) => row.id)).toEqual([
			'med_red',
		]);
		expect(await assets.findNamedIn(null, ['Red Banarasi front.jpg'])).toEqual([]);
		expect(await assets.findNamedIn('fld_banarasi', [])).toEqual([]);
		// The nightly sweep sees only uploads still waiting for their bytes, started before the cutoff.
		await assets.create(
			file('med_unfinished', {
				kind: 'file',
				derivatives: [],
				processing: { state: 'awaiting_upload', attempts: 0, error: null, processedAt: null },
			}),
		);
		const later = new Date(Date.now() + 60_000).toISOString();
		await assets.create(
			file('med_finished', {
				kind: 'file',
				derivatives: [],
				processing: { state: 'ready', attempts: 0, error: null, processedAt: null },
			}),
		);
		const unfinished = (await assets.listUnfinishedBefore(later, 50)).map((row) => row.id);
		expect(unfinished).toContain('med_unfinished');
		expect(unfinished).not.toContain('med_finished');
		await assets.hardDelete('med_finished');
		expect(await assets.listUnfinishedBefore('2000-01-01T00:00:00.000Z', 10)).toEqual([]);
		await assets.hardDelete('med_unfinished');

		// Deleting for good takes only what is in Trash at that moment.
		await assets.create(file('med_leaving', { folderId: 'fld_banarasi', trashedAt: NOW }));
		await assets.create(file('med_staying', { folderId: 'fld_banarasi' }));
		expect(await assets.trashedIn(['fld_banarasi', 'fld_missing'])).toEqual([
			{ id: 'med_leaving', trashedAt: NOW },
		]);
		const gone = (id: string, trashedAt = NOW) => ({ id, trashedAt });
		await assets.hardDeleteTrashed([gone('med_leaving', '2026-01-01T00:00:00.000Z')]);
		expect(await assets.findById('med_leaving')).not.toBeNull();
		await assets.hardDeleteTrashed([gone('med_missing'), gone('med_staying'), gone('med_leaving')]);
		expect((await assets.findManyByIds(['med_leaving', 'med_staying'])).map((row) => row.id)).toEqual([
			'med_staying',
		]);
		await assets.hardDelete('med_staying');

		await assets.moveTo(['med_blue'], 'fld_banarasi');
		await assets.rename('med_blue', 'blue tant (1).jpg');
		expect((await page({ folderId: 'fld_banarasi' })).items.map((row) => row.displayName)).toEqual([
			'blue tant (1).jpg',
			'Red Banarasi front.jpg',
		]);

		await assets.setTrashed(['med_blue'], NOW, new Map([['med_blue', 'fld_banarasi']]));
		expect((await page({ folderId: 'fld_banarasi' })).items.map((row) => row.id)).toEqual(['med_red']);
		expect(
			(await assets.browse({ trashed: true, sort: 'name', direction: 'asc', page: 1, pageSize: 20 })).items[0],
		).toMatchObject({
			id: 'med_blue',
			trashedFrom: 'fld_banarasi',
		});
		expect((await assets.listTrashedBefore('2026-12-31T00:00:00.000Z', 10)).map((row) => row.id)).toEqual([
			'med_blue',
		]);
		expect(await assets.findBySha256(['b'.repeat(64)])).toEqual([]);

		// Filters (A11): several categories, states, the uploaded size, and files left out.
		expect((await page({ categories: ['documents', 'videos'] })).items.map((row) => row.id)).toEqual(['med_pdf']);
		expect((await page({ categories: ['documents'], category: 'images' })).items).toEqual([]);
		expect((await page({ minBytes: 5000 })).items.map((row) => row.id)).toEqual([]);
		expect((await page({ maxBytes: 5000 })).items.map((row) => row.id).sort()).toEqual(['med_pdf', 'med_red']);
		expect((await page({ excludeIds: ['med_red'] })).items.map((row) => row.id)).toEqual(['med_pdf']);
		expect(
			(await page({ ids: ['med_red', 'med_pdf'], excludeIds: ['med_red'] })).items.map((row) => row.id),
		).toEqual(['med_pdf']);
		expect((await page({ states: ['failed'] })).items).toEqual([]);
		expect(await assets.referencedIds()).toEqual([]);

		expect(await assets.usage()).toEqual({ originals: 1000, versions: 200, files: 1000, trash: 9200 });
		await assets.setTrashed(['med_blue'], null, new Map(), new Map([['med_blue', null]]));
		expect(await assets.findById('med_blue')).toMatchObject({ folderId: null, trashedAt: null });

		expect(await assets.totalsByFolder(['fld_banarasi'])).toEqual([
			{ folderId: 'fld_banarasi', files: 1, bytes: 1200 },
		]);
		await folders.recount(['fld_banarasi']);
		expect(await folders.findById('fld_banarasi')).toMatchObject({ files: 1, bytes: 1200 });
		expect(await folders.findById('fld_docs')).toMatchObject({ files: 1, bytes: 1200 });
	});

	it('goes to Trash and comes back with one write for the files of each place', async () => {
		const ids = ['med_t1', 'med_t2', 'med_t3', 'med_t4'];
		for (const [at, id] of ids.entries())
			await assets.create(file(id, { folderId: at < 2 ? 'fld_a' : at === 2 ? 'fld_b' : null }));
		const write = vi.spyOn(MediaAssetModel, 'updateMany');
		const rows = async () =>
			(await assets.findManyByIds(ids))
				.map(({ id, folderId, trashedAt, trashedFrom }) => [id, folderId, trashedAt, trashedFrom])
				.sort();
		await assets.setTrashed(
			ids,
			NOW,
			new Map([
				['med_t1', 'fld_a'],
				['med_t2', 'fld_a'],
				['med_t3', 'fld_b'],
			]),
		);
		expect(write).toHaveBeenCalledTimes(3);
		expect(await rows()).toEqual([
			['med_t1', 'fld_a', NOW, 'fld_a'],
			['med_t2', 'fld_a', NOW, 'fld_a'],
			['med_t3', 'fld_b', NOW, 'fld_b'],
			['med_t4', null, NOW, null],
		]);
		write.mockClear();
		// One goes elsewhere, one to My files; the others come back where they lie.
		await assets.setTrashed(
			ids,
			null,
			new Map(),
			new Map([
				['med_t2', 'fld_b'],
				['med_t3', null],
			]),
		);
		expect(write).toHaveBeenCalledTimes(3);
		expect(await rows()).toEqual([
			['med_t1', 'fld_a', null, null],
			['med_t2', 'fld_b', null, null],
			['med_t3', null, null, null],
			['med_t4', null, null, null],
		]);
		write.mockRestore();
		for (const id of ids) await assets.hardDelete(id);
	});

	describe('what a folder says it holds', () => {
		const figures = async (...ids: string[]) =>
			Object.fromEntries((await folders.findManyByIds(ids)).map(({ id, files, bytes }) => [id, [files, bytes]]));
		const top = folder('fld_top', 'Sarees');
		const left = folder('fld_left', 'Banarasi', top);
		const inner = folder('fld_inner', 'Red', left);
		const right = folder('fld_right', 'Tant', top);

		beforeEach(async () => {
			await MediaFolderModel.deleteMany({});
			await MediaAssetModel.deleteMany({});
			for (const row of [top, left, inner, right]) await folders.save(row);
			await assets.create(file('med_top', { folderId: 'fld_top' }));
			await assets.create(file('med_left', { folderId: 'fld_left' }));
			await assets.create(file('med_inner', { folderId: 'fld_inner' }));
			await folders.recount(['fld_top', 'fld_left', 'fld_inner', 'fld_right']);
		});

		it('is its own files and those of every folder in it, without what is in Trash', async () => {
			expect(await figures('fld_top', 'fld_left', 'fld_inner', 'fld_right')).toEqual({
				fld_top: [3, 3600],
				fld_left: [2, 2400],
				fld_inner: [1, 1200],
				fld_right: [0, 0],
			});
			await assets.setTrashed(['med_inner'], NOW, new Map([['med_inner', 'fld_inner']]));
			await folders.recount(['fld_inner']);
			expect(await figures('fld_top', 'fld_left', 'fld_inner')).toEqual({
				fld_top: [2, 2400],
				fld_left: [1, 1200],
				fld_inner: [0, 0],
			});
			await folders.setTrashed(['fld_left'], NOW, new Map([['fld_left', 'fld_top']]));
			await folders.recount(['fld_top']);
			expect(await figures('fld_top')).toEqual({ fld_top: [1, 1200] });
		});

		it('counts every change of files that land in it at one moment', async () => {
			const loose = Array.from({ length: 8 }, (_, at) => `med_loose_${at}`);
			for (const id of loose) await assets.create(file(id));
			await Promise.all(
				loose.map((id, at) =>
					new MongoTransactionManager().withTransaction(async () => {
						const into = at % 2 ? 'fld_inner' : 'fld_right';
						await assets.moveTo([id], into);
						await folders.recount([into]);
					}),
				),
			);
			expect(await figures('fld_top', 'fld_left', 'fld_inner', 'fld_right')).toEqual({
				fld_top: [11, 13_200],
				fld_left: [6, 7200],
				fld_inner: [5, 6000],
				fld_right: [4, 4800],
			});
		});

		it('is put right at night where it is wrong, and only there', async () => {
			expect(await folders.recountWrong()).toBe(0);
			// A stop between a photo's sizes and the count, and a file cleaned up: neither counted again.
			await assets.change('med_inner', { originalByteSize: 5000 });
			await assets.softDelete('med_top', NOW);
			await MediaFolderModel.updateOne({ _id: 'fld_right' }, { $set: { files: 7 } });
			await folders.save(folder('fld_new', 'New', right));
			await folders.setTrashed(['fld_new'], NOW, new Map([['fld_new', 'fld_right']]));
			expect(await folders.recountWrong()).toBe(4);
			expect(await figures('fld_top', 'fld_left', 'fld_inner', 'fld_right')).toEqual({
				fld_top: [2, 6400],
				fld_left: [2, 6400],
				fld_inner: [1, 5200],
				fld_right: [0, 0],
			});
			expect(await folders.recountWrong()).toBe(0);
		});
	});

	it('keeps each admin’s stars and everyone’s together', async () => {
		await stars.set('adm_1', { type: 'file', id: 'med_red' }, true);
		await stars.set('adm_1', { type: 'file', id: 'med_red' }, true);
		await stars.set('adm_2', { type: 'folder', id: 'fld_docs' }, true);
		expect(await stars.listForUser('adm_1')).toEqual([{ type: 'file', id: 'med_red' }]);
		expect((await stars.listAll()).length).toBe(2);
		await stars.set('adm_1', { type: 'file', id: 'med_red' }, false);
		expect(await stars.listForUser('adm_1')).toEqual([]);
		await stars.removeTargets('folder', ['fld_docs']);
		expect(await stars.listAll()).toEqual([]);
	});

	it('stores share links by their code’s hash, counts opens, and stops them for Trash', async () => {
		const made = await links.create({
			id: 'shl_1',
			assetId: 'med_pdf',
			codeHash: 'c'.repeat(64),
			codeEnd: 'mX9v',
			who: 'anyone',
			expiresAt: null,
			passwordHash: 'argon-hash',
			stoppedAt: null,
			stoppedBecause: null,
			opens: 0,
			lastOpenedAt: null,
			createdBy: 'adm_1',
			createdAt: NOW,
		});
		expect(made).toMatchObject({ id: 'shl_1', passwordHash: 'argon-hash', codeEnd: 'mX9v' });
		expect((await links.findByCodeHash('c'.repeat(64)))?.id).toBe('shl_1');
		await links.countOpen('shl_1', NOW);
		await links.countOpen('shl_1', NOW);
		expect(await links.findById('shl_1')).toMatchObject({ opens: 2, lastOpenedAt: NOW });
		expect(await links.setExpiry('shl_1', '2027-01-01T00:00:00.000Z')).toBe(true);
		expect((await links.listForAsset('med_pdf'))[0]?.expiresAt).toBe('2027-01-01T00:00:00.000Z');
		await links.create({ ...made, id: 'shl_2', codeHash: 'd'.repeat(64) });
		expect(await links.stop('shl_2', NOW)).toBe(true);
		expect(await links.stop('shl_2', '2027-01-01T00:00:00.000Z')).toBe(false);
		// A stopped link takes no new end, and keeps the first stop.
		expect(await links.setExpiry('shl_2', null)).toBe(false);
		expect(await links.findById('shl_2')).toMatchObject({
			stoppedAt: NOW,
			stoppedBecause: 'stopped',
			expiresAt: made.expiresAt,
		});
		expect(await links.stopForAssets(['med_pdf'], NOW)).toBe(1);
		expect(await links.findById('shl_1')).toMatchObject({ stoppedAt: NOW, stoppedBecause: 'trash' });
		expect(await links.stopForAssets(['med_pdf'], NOW)).toBe(0);
		expect(await links.removeForAssets(['med_pdf'])).toBe(2);
		expect(await links.listForAsset('med_pdf')).toEqual([]);
		expect(await links.removeForAssets([])).toBe(0);
	});

	it('holds storage for running work until it is released or expires', async () => {
		const soon = new Date(Date.now() + 60_000).toISOString();
		const gone = new Date(Date.now() - 60_000).toISOString();
		await ledger.reserve({ id: 'res_1', userId: 'adm_1', bytes: 500, expiresAt: soon });
		await ledger.reserve({ id: 'res_2', userId: 'adm_2', bytes: 300, expiresAt: soon });
		await ledger.reserve({ id: 'res_old', userId: 'adm_2', bytes: 9999, expiresAt: gone });
		const now = new Date().toISOString();
		expect(await ledger.reservedBytes(now)).toBe(800);
		expect(await ledger.reservedBytes(now, 'res_1')).toBe(300);
		expect(await ledger.findReservation('res_1')).toMatchObject({ userId: 'adm_1', bytes: 500 });
		await ledger.release('res_1');
		expect(await ledger.reservedBytes(now)).toBe(300);
		expect(await ledger.findReservation('res_1')).toBeNull();
	});
});

import {
	AuditLogModel,
	connectMongo,
	disconnectMongo,
	getMongoose,
	MediaAssetModel,
	MediaFolderModel,
	MongoAuditLogRepository,
	MongoMediaAssetRepository,
	MongoMediaFavouriteRepository,
	MongoMediaFolderRepository,
	MongoShareLinkRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { MediaAsset } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MediaLibraryService } from '../src/media/media-library.service';
import { canRun } from './accuracy/boot';
import { mediaJobsInMemory } from './waiting-messages-copy';

/**
 * What a folder of the Media page says it holds follows its files: a move, Trash, a restore, Undo and an upload count its
 * folders again in the step that moves the files and writes the edit log's line. On the replica set, the store's own rows.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_folder_figures_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/media-folder-figures-replica-set.test.ts
 */
const DATABASE = 'saha_textile_folder_figures_test';
const ACTOR = 'adm_1';

describe.skipIf(!canRun())('what a Media folder says it holds', { timeout: 60_000 }, () => {
	const folders = new MongoMediaFolderRepository();
	const assets = new MongoMediaAssetRepository();
	const audit = new MongoAuditLogRepository();
	const queue = { enqueue: vi.fn(async () => undefined) };
	const holds = { release: vi.fn(async () => undefined) };
	const library = new MediaLibraryService(
		folders,
		assets,
		assets,
		new MongoMediaFavouriteRepository(),
		new MongoShareLinkRepository(),
		{} as never,
		audit,
		queue as never,
		holds as never,
		{} as never,
		{} as never,
		mediaJobsInMemory(queue, assets).service,
		undefined,
		undefined,
		undefined,
		undefined,
		new MongoTransactionManager(),
	);

	const file = (id: string, folderId: string | null, more: object = {}) =>
		assets.create(
			MediaAsset.parse({
				id,
				kind: 'file',
				originalFormat: 'application/pdf',
				originalByteSize: 100,
				slug: id.replace(/_/g, '-'),
				folderId,
				processing: { state: 'ready' },
				...more,
			}),
		);
	const folder = (id: string, name: string, ancestors: string[]) =>
		folders.save({
			id,
			name,
			ancestors,
			parentId: ancestors.at(-1) ?? null,
			files: 0,
			bytes: 0,
			trashedAt: null,
			trashedFrom: null,
			createdBy: ACTOR,
		});
	const figures = async () =>
		Object.fromEntries((await folders.listAll()).map(({ name, files, bytes }) => [name, [files, bytes]]));
	const lines = (action: string) => AuditLogModel.countDocuments({ action }).exec();
	/** The API stops, or the database is lost, at the edit log's line: the last write of each step. */
	const stopped = async (work: () => Promise<unknown>) => {
		const append = vi.spyOn(audit, 'append').mockRejectedValueOnce(new Error('the API stopped'));
		await expect(work()).rejects.toThrow('the API stopped');
		append.mockRestore();
	};

	beforeAll(async () => {
		await disconnectMongo();
		await connectMongo({ dbName: DATABASE, autoIndex: false });
		if (!DATABASE.endsWith('_test')) throw new Error(`not a test database: ${DATABASE}`);
		await getMongoose().connection.dropDatabase();
		await Promise.all([MediaAssetModel, MediaFolderModel, AuditLogModel].map((model) => model.createCollection()));
	});
	afterAll(() => disconnectMongo());

	beforeEach(async () => {
		for (const model of [MediaAssetModel, MediaFolderModel, AuditLogModel]) await model.collection.deleteMany({});
		queue.enqueue.mockClear();
		await folder('fld_docs', 'Documents', []);
		await folder('fld_bills', 'Bills', ['fld_docs']);
		await folder('fld_photos', 'Photos', []);
		for (const id of ['med_1', 'med_2', 'med_3']) await file(id, 'fld_bills');
		await folders.recount(['fld_bills']);
	});

	it('changes with the files or not at all, wherever a move, Trash, a restore or Undo stops', async () => {
		const before = { Documents: [3, 300], Bills: [3, 300], Photos: [0, 0] };
		const some = { fileIds: ['med_1', 'med_2'], folderIds: [] };
		await stopped(() => library.move(ACTOR, { ...some, toFolderId: 'fld_photos' }));
		await stopped(() => library.move(ACTOR, { fileIds: [], folderIds: ['fld_bills'], toFolderId: 'fld_photos' }));
		await stopped(() => library.trash(ACTOR, some));
		expect(await figures()).toEqual(before);
		expect(await folders.recountWrong()).toBe(0);

		const moved = await library.move(ACTOR, { ...some, toFolderId: 'fld_photos' });
		const after = { Documents: [1, 100], Bills: [1, 100], Photos: [2, 200] };
		expect(await figures()).toEqual(after);
		await stopped(() => library.undo(ACTOR, moved.undoId as string));
		expect(await figures()).toEqual(after);
		await library.undo(ACTOR, moved.undoId as string);
		expect(await figures()).toEqual(before);

		await library.trash(ACTOR, some);
		const less = { Documents: [1, 100], Bills: [1, 100], Photos: [0, 0] };
		expect(await figures()).toEqual(less);
		const back = { ...some, whenFolderGone: 'restore_folder' as const };
		await stopped(() => library.restore(ACTOR, back));
		expect(await figures()).toEqual(less);
		await library.restore(ACTOR, back);
		expect(await figures()).toEqual(before);
		expect(await folders.recountWrong()).toBe(0);
	});

	it('counts a finished upload once, however often its end is told', async () => {
		const waiting = {
			processing: { state: 'awaiting_upload' },
			uploadedBy: { type: 'admin', id: ACTOR },
			originalStorageKey: 'files/med_new/original.pdf',
		};
		await file('med_new', 'fld_photos', waiting);
		await stopped(() => library.finalizeFile(ACTOR, 'med_new'));
		expect((await assets.findById('med_new'))?.processing.state).toBe('awaiting_upload');
		await Promise.all([1, 2, 3].map(() => library.finalizeFile(ACTOR, 'med_new')));
		expect(await figures()).toMatchObject({ Photos: [1, 100] });
		expect(await lines('media.upload')).toBe(1);

		const version = {
			id: 'product.as_is',
			profileKey: 'product',
			profileVersion: 1,
			fill: 'as_is',
			state: 'making',
			createdAt: '2026-12-31T10:00:00.000Z',
		};
		const photo = { kind: 'image', originalFormat: 'image/jpeg', versions: [version] };
		await file('med_photo', 'fld_photos', { ...waiting, ...photo });
		await stopped(() => library.finalizeFile(ACTOR, 'med_photo'));
		expect(queue.enqueue).not.toHaveBeenCalled();
		await Promise.all([1, 2, 3].map(() => library.finalizeFile(ACTOR, 'med_photo')));
		expect(await figures()).toMatchObject({ Photos: [2, 200] });
		expect(await lines('media.upload')).toBe(2);
		expect(queue.enqueue).toHaveBeenCalledTimes(1);
	});

	describe('a folder brought back from Trash', () => {
		const back = (folderId: string) =>
			library.restore(ACTOR, { fileIds: [], folderIds: [folderId], whenFolderGone: 'restore_folder' });
		const places = async (...ids: string[]) =>
			Object.fromEntries(
				(await assets.findManyByIds(ids)).map(({ id, folderId, trashedAt }) => [
					id,
					trashedAt ? 'in Trash' : folderId,
				]),
			);

		beforeEach(async () => {
			// Documents › Bills › 2026 › April, a file in each.
			await folder('fld_2026', '2026', ['fld_docs', 'fld_bills']);
			await folder('fld_april', 'April', ['fld_docs', 'fld_bills', 'fld_2026']);
			await file('med_docs', 'fld_docs');
			await file('med_2026', 'fld_2026');
			await file('med_april', 'fld_april');
			await folders.recount(['fld_docs', 'fld_bills', 'fld_2026', 'fld_april']);
		});

		it('has everything that went to Trash with it, in its sub-folders and their places', async () => {
			const before = await figures();
			expect(before).toMatchObject({ Documents: [6, 600], Bills: [5, 500], 2026: [2, 200], April: [1, 100] });
			// Bills is picked beside the folder it is in, as with "select all" in a search.
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_docs', 'fld_bills'] });
			expect(await figures()).toEqual({ Photos: [0, 0], 2026: [0, 0], April: [0, 0] });
			await stopped(() => back('fld_docs'));
			expect(await places('med_docs', 'med_1', 'med_april')).toEqual({
				med_docs: 'in Trash',
				med_1: 'in Trash',
				med_april: 'in Trash',
			});
			await back('fld_docs');
			expect(await places('med_docs', 'med_1', 'med_2', 'med_3', 'med_2026', 'med_april')).toEqual({
				med_docs: 'fld_docs',
				med_1: 'fld_bills',
				med_2: 'fld_bills',
				med_3: 'fld_bills',
				med_2026: 'fld_2026',
				med_april: 'fld_april',
			});
			expect(await folders.findById('fld_april')).toMatchObject({
				parentId: 'fld_2026',
				ancestors: ['fld_docs', 'fld_bills', 'fld_2026'],
			});
			expect(await figures()).toEqual(before);
			expect(await folders.recountWrong()).toBe(0);
		});

		it('has all of it when the page sent the action in parts, the upper folder first', async () => {
			const before = await figures();
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_docs'] }, new Date('2026-12-31T10:00:00.000Z'));
			const second = await library.trash(
				ACTOR,
				{ fileIds: ['med_april'], folderIds: ['fld_april', 'fld_photos'] },
				new Date('2026-12-31T10:00:01.000Z'),
			);
			// April and its file lay in Trash already, with Documents.
			expect(second.done).toBe(1);
			expect((await folders.findById('fld_april'))?.trashedAt).toBeNull();
			await back('fld_docs');
			expect(await places('med_docs', 'med_1', 'med_2026', 'med_april')).toEqual({
				med_docs: 'fld_docs',
				med_1: 'fld_bills',
				med_2026: 'fld_2026',
				med_april: 'fld_april',
			});
			await back('fld_photos');
			expect(await figures()).toEqual(before);
			expect(await folders.recountWrong()).toBe(0);
		});

		it('leaves in Trash what was there on its own before', async () => {
			await library.trash(ACTOR, { fileIds: ['med_1', 'med_docs'], folderIds: ['fld_april'] });
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_docs'] });
			await back('fld_docs');
			expect(await places('med_docs', 'med_1', 'med_2', 'med_2026', 'med_april')).toEqual({
				med_docs: 'in Trash',
				med_1: 'in Trash',
				med_2: 'fld_bills',
				med_2026: 'fld_2026',
				med_april: 'in Trash',
			});
			expect((await folders.findById('fld_april'))?.trashedAt).toBeTruthy();
			expect(await figures()).toMatchObject({ Documents: [3, 300], Bills: [3, 300], 2026: [1, 100] });
			// Each of them comes back by itself, as it went.
			await back('fld_april');
			expect(await places('med_april')).toEqual({ med_april: 'fld_april' });
			expect(await folders.recountWrong()).toBe(0);
		});

		it('comes back with one of its files when that file’s own folder lies inside it, unless My files is chosen', async () => {
			const alone = { fileIds: ['med_april'], folderIds: [] };
			await library.trash(ACTOR, alone);
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_docs'] });
			// Its folder, April, carries no mark of its own: Documents does.
			await library.restore(ACTOR, { ...alone, whenFolderGone: 'my_files' });
			expect(await places('med_april')).toEqual({ med_april: null });
			expect((await folders.findById('fld_docs'))?.trashedAt).toBeTruthy();

			await assets.moveTo(['med_april'], 'fld_april');
			await library.trash(ACTOR, alone);
			await library.restore(ACTOR, { ...alone, whenFolderGone: 'restore_folder' });
			expect(await places('med_docs', 'med_1', 'med_april')).toEqual({
				med_docs: 'fld_docs',
				med_1: 'fld_bills',
				med_april: 'fld_april',
			});
			expect((await folders.findById('fld_docs'))?.trashedAt).toBeNull();
			expect(await figures()).toMatchObject({ Documents: [6, 600], April: [1, 100] });
			expect(await folders.recountWrong()).toBe(0);
		});

		it('brings the folder it lies in back too when it is restored by itself', async () => {
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_april'] });
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_docs'] });
			await back('fld_april');
			expect((await folders.findById('fld_docs'))?.trashedAt).toBeNull();
			expect(await places('med_docs', 'med_april')).toEqual({ med_docs: 'fld_docs', med_april: 'fld_april' });
			expect(await folders.recountWrong()).toBe(0);
		});

		it('puts a file where it comes back to by itself when a folder above its own is gone for good', async () => {
			await library.trash(ACTOR, { fileIds: [], folderIds: ['fld_docs'] });
			// A delete for good that stopped after the first of its folders.
			await folders.hardDelete(['fld_2026']);
			await back('fld_docs');
			expect(await places('med_docs', 'med_1', 'med_april')).toEqual({
				med_docs: 'fld_docs',
				med_1: 'fld_bills',
				med_april: 'fld_april',
			});
			// Its folder is shown at the top, where a folder comes back to whose own place is gone.
			expect(await folders.findById('fld_april')).toMatchObject({ parentId: null, ancestors: [] });
			expect(await figures()).toMatchObject({ Documents: [4, 400], Bills: [3, 300], April: [1, 100] });
			expect(await folders.recountWrong()).toBe(0);
			// By itself it goes to the same folder.
			await library.trash(ACTOR, { fileIds: ['med_april'], folderIds: [] });
			await library.restore(ACTOR, { fileIds: ['med_april'], folderIds: [], whenFolderGone: 'restore_folder' });
			expect(await places('med_april')).toEqual({ med_april: 'fld_april' });
		});
	});

	it('is right when files are moved into and out of the same folder at one moment', async () => {
		for (let at = 0; at < 6; at += 1) await file(`med_more_${at}`, 'fld_photos');
		await folders.recount(['fld_photos']);
		await Promise.all([
			...['med_1', 'med_2', 'med_3'].map((id) =>
				library.move(ACTOR, { fileIds: [id], folderIds: [], toFolderId: 'fld_photos' }),
			),
			...Array.from({ length: 6 }, (_, at) =>
				library.move(ACTOR, { fileIds: [`med_more_${at}`], folderIds: [], toFolderId: 'fld_bills' }),
			),
		]);
		expect(await figures()).toEqual({ Documents: [6, 600], Bills: [6, 600], Photos: [3, 300] });
		expect(await lines('media.move')).toBe(9);
	});
});

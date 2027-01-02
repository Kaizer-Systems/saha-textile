import {
	connectMongo,
	disconnectMongo,
	getMongoose,
	MediaAssetModel,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoEmailPictureRepository,
	MongoMediaAssetRepository,
	MongoMediaFavouriteRepository,
	MongoMediaFolderRepository,
	MongoMediaProfileRepository,
	MongoMediaRoleRepository,
	MongoMediaWaitingWorkRepository,
	MongoMediaZipRepository,
	MongoReviewRepository,
	MongoShareLinkRepository,
	MongoSiteSettingsRepository,
	MongoStorageLedgerRepository,
	MongoTransactionManager,
	MongoWaitingMessageRepository,
	StorageReservationModel,
} from '@saha-textile/adapters-db-mongo';
import {
	BrandSettings,
	MediaAsset,
	MediaFolder,
	MediaReplacement,
	MediaVersion,
	Review,
} from '@saha-textile/contracts';
import {
	COLLECT_TOGETHER,
	deleteMediaForever,
	finishDeletion,
	reconcileMediaJobs,
	refreshYouTubeFeed,
	replaceMediaAsset,
	runMediaGarbageCollection,
	SEEDED_MEDIA_PROFILES,
	SEEDED_MEDIA_ROLES,
	STORAGE_PLAN_BYTES,
	sweepUnfinishedUploads,
	type MediaJob,
} from '@saha-textile/core-domain';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsLog } from '../src/infra/settings-log';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { LanguageStore } from '../src/languages/language-store';
import { BrandService } from '../src/media/brand.service';
import { EmailPicturesService } from '../src/media/email-pictures.service';
import { MediaLibraryService } from '../src/media/media-library.service';
import { MediaProfilesService } from '../src/media/media-profiles.service';
import { MediaReplaceService } from '../src/media/media-replace.service';
import { MediaSharingService } from '../src/media/media-sharing.service';
import { MediaStorageService } from '../src/media/media-storage.service';
import { MediaZipsService } from '../src/media/media-zips.service';
import { MediaService } from '../src/media/media.service';
import { ReviewsService } from '../src/media/reviews.service';
import { canRun } from './accuracy/boot';

/**
 * Every save of the Media page, and every nightly job of its files, is saved whole with its line in the edit log, once:
 * the shipping services and the stores' own rows on the replica set. Spaces, the queue and the image library are stood in
 * for. Each save is stopped as its line is written, sent again, and sent twice at the same moment.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_media_whole_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/media-saves-whole-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_media_whole_test';
const ACTOR = 'adm_1';
const LONG_AGO = '2026-10-01T00:00:00.000Z';
const READY = { state: 'ready', attempts: 1, error: null, processedAt: LONG_AGO } as const;

const version = (id: string, over: Partial<MediaVersion> = {}) =>
	MediaVersion.parse({
		id,
		profileKey: id.split('.')[0],
		fill: id.split('.')[1],
		profileVersion: 1,
		state: 'ready',
		error: null,
		createdAt: LONG_AGO,
		...over,
	});
const picture = (id: string, versionId: string | null, role = 'card') => ({
	role,
	storageKey: `media/${id}/${versionId ?? role}-400w-0a1b2c3d.webp`,
	width: 400,
	height: 533,
	byteSize: 10,
	format: 'image/webp',
	roleVersion: 1,
	versionId,
});

describe.skipIf(!canRun())('a save of the Media page is whole, and there once', { timeout: 60_000 }, () => {
	const assets = new MongoMediaAssetRepository();
	const folders = new MongoMediaFolderRepository();
	const stars = new MongoMediaFavouriteRepository();
	const links = new MongoShareLinkRepository();
	const profiles = new MongoMediaProfileRepository();
	const roles = new MongoMediaRoleRepository();
	const emailPictures = new MongoEmailPictureRepository();
	const settings = new MongoSiteSettingsRepository();
	const reviews = new MongoReviewRepository();
	const zips = new MongoMediaZipRepository();
	const ledger = new MongoStorageLedgerRepository();
	const admins = new MongoAdminUserRepository();
	const audit = new MongoAuditLogRepository();
	const transactions = new MongoTransactionManager();
	const languages = LanguageStore.fixed(['en', 'bn']);

	let jobs: MediaJob[] = [];
	const queue = { enqueue: async (job: MediaJob) => void jobs.push(job) };
	const follows = new WaitingMediaJobs(new WaitingMessages(new MongoWaitingMessageRepository()), queue, assets);
	const storage = {
		getUrl: (key: string) => `https://cdn.example.test/${key}`,
		setVisibility: async () => undefined,
		createSignedDownloadUrl: async ({ key }: { key: string }) => `https://signed.example.test/${key}`,
		listKeys: async function* (key: string) {
			yield { key, bytes: 5 };
		},
		download: async () => new Uint8Array(5),
		upload: async () => undefined,
		deleteMany: async () => undefined,
	} as never;
	const administrator = { isAdministrator: async () => true };
	const storageCheck = new MediaStorageService(
		assets,
		ledger,
		settings,
		{} as never,
		{} as never,
		audit,
		undefined,
		administrator,
		transactions,
	);
	const library = new MediaLibraryService(
		folders,
		assets,
		assets,
		stars,
		links,
		storage,
		audit,
		queue,
		storageCheck,
		profiles,
		admins,
		follows,
		emailPictures,
		languages,
		undefined,
		assets,
		transactions,
	);
	const replacing = new MediaReplaceService(
		assets,
		assets,
		profiles,
		storage,
		queue,
		audit,
		storageCheck,
		transactions,
	);
	const media = new MediaService(
		assets,
		roles,
		storage,
		queue,
		audit,
		languages,
		assets,
		folders,
		storageCheck,
		replacing,
		null,
		transactions,
		follows,
	);
	const profileRules = new MediaProfilesService(profiles, audit, null, transactions);
	const passwords = { hashPassword: async () => 'hash', verifyPassword: async () => true };
	const sharing = new MediaSharingService(
		links,
		assets,
		storage,
		passwords as never,
		audit,
		{} as never,
		admins,
		null,
		transactions,
	);
	const downloads = new MediaZipsService(
		zips,
		folders,
		assets,
		assets,
		storage,
		ledger,
		queue,
		audit,
		storageCheck,
		transactions,
	);
	const cleanUp = new EmailPicturesService(emailPictures, storage, follows, audit, admins, transactions);
	const brand = new BrandService(settings, assets, storage, roles, null, new SettingsLog(transactions, audit));
	const moderation = new ReviewsService(
		reviews,
		assets,
		{ findById: async () => null } as never,
		{} as never,
		{} as never,
		storage,
		queue,
		media,
		languages,
		transactions,
		null,
		audit,
		follows,
	);

	/** The line in the edit log, where a save is stopped; `after` so many lines that are still written. */
	const append = MongoAuditLogRepository.prototype.append;
	const line = vi.spyOn(MongoAuditLogRepository.prototype, 'append');
	const stopped = (after = 0) => {
		for (let at = 0; at < after; at += 1) line.mockImplementationOnce((...told) => append.apply(audit, told));
		line.mockRejectedValueOnce(new Error('the server stopped'));
	};

	/** Everything that is saved, but the room held for uploads: that runs out by itself. */
	const saved = async (): Promise<string> => {
		const db = getMongoose().connection.db;
		const names = (await db?.listCollections().toArray())?.map((row) => row.name).sort() ?? [];
		const rows: [string, unknown[]][] = [];
		for (const name of names) {
			if (name === StorageReservationModel.collection.name) continue;
			const found = (await db?.collection(name).find().sort({ _id: 1 }).toArray()) ?? [];
			if (found.length) rows.push([name, found]);
		}
		return JSON.stringify(rows);
	};
	const lines = async (action: string) =>
		(await audit.list({ page: 1, pageSize: 200 })).items.filter((entry) => entry.action === action);
	const record = async (id: string) => (await assets.findById(id)) as MediaAsset;
	/** What a form opened now names as its copy. */
	const copyOf = async (rows: { findByKey(key: string): Promise<{ updatedAt?: string } | null> }, key: string) => ({
		expectedUpdatedAt: (await rows.findByKey(key))?.updatedAt ?? null,
	});
	/** A new web file name typed for `med_1`. */
	const banarasi = { slug: 'banarasi', asRead: { slug: 'med-1' } };

	const file = async (id: string, over: Record<string, unknown> = {}) => {
		await assets.create(
			MediaAsset.parse({
				id,
				kind: 'image',
				purpose: 'product',
				originalFormat: 'image/jpeg',
				originalByteSize: 1000,
				originalStorageKey: `media/${id}/original.jpg`,
				slug: id.replaceAll('_', '-'),
				displayName: `${id}.jpg`,
				width: 3000,
				height: 4000,
				versions: [version('product_3x4.as_is')],
				derivatives: [picture(id, 'product_3x4.as_is')],
				processing: READY,
				...over,
			}),
		);
		return id;
	};
	const folder = async (id: string, over: Record<string, unknown> = {}) =>
		folders.save(MediaFolder.parse({ id, name: id, parentId: null, ancestors: [], createdBy: ACTOR, ...over }));
	const run = (id: string, over: Partial<MediaReplacement> = {}) =>
		MediaReplacement.parse({
			key: `media/${id}/original-20270102.jpg`,
			contentType: 'image/jpeg',
			byteSize: 2000,
			width: 3000,
			height: 4000,
			phase: 'uploading',
			reason: 'replace',
			startedAt: new Date().toISOString(),
			by: ACTOR,
			...over,
		});

	beforeAll(async () => {
		Logger.overrideLogger(false);
		await connectMongo({ dbName: DATABASE, autoIndex: false });
	});
	beforeEach(async () => {
		await getMongoose().connection.dropDatabase();
		await profiles.insertMissing(SEEDED_MEDIA_PROFILES);
		await roles.insertMissing(SEEDED_MEDIA_ROLES);
		jobs = [];
		// A stop that a case left unused goes too.
		line.mockReset();
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	/** One press: what stands before it, the press, and the line it leaves. */
	const presses: [what: string, action: string, before: () => Promise<unknown>, press: () => Promise<unknown>][] = [
		[
			'a swatch cut',
			'media.cut',
			() => file('med_1'),
			() => library.cut(ACTOR, 'med_1', { x: 0.1, y: 0.1, width: 0.2, height: 0.15 }),
		],
		[
			'a folder’s new name',
			'media.rename',
			() => folder('fld_1'),
			() => library.renameFolder(ACTOR, 'fld_1', 'Banarasi'),
		],
		['a file’s new name', 'media.rename', () => file('med_1'), () => library.renameFile(ACTOR, 'med_1', 'Front')],
		[
			'a plain file made public',
			'media.visibility',
			() =>
				file('med_1', {
					kind: 'file',
					originalFormat: 'application/pdf',
					visibility: 'private',
					versions: [],
					derivatives: [],
				}),
			() => library.setFileVisibility(ACTOR, 'med_1', 'public'),
		],
		[
			'a public file made private',
			'media.visibility',
			() => file('med_1', { kind: 'file', originalFormat: 'application/pdf', versions: [], derivatives: [] }),
			() => library.setFileVisibility(ACTOR, 'med_1', 'private'),
		],
		[
			'a new web file name on a photo without versions',
			'media.asset.text.update',
			() => file('med_1', { versions: [], derivatives: [] }),
			() => media.updateText(ACTOR, 'med_1', banarasi),
		],
		[
			'new versions',
			'media.versions.add',
			() => file('med_1'),
			() =>
				library.addVersions(ACTOR, {
					fileIds: ['med_1'],
					versions: [{ profileKey: 'square_1x1', fill: 'white' }],
					many: false,
				}),
		],
		[
			'a version taken off',
			'media.versions.remove',
			() =>
				file('med_1', {
					versions: [version('product_3x4.as_is'), version('product_3x4.white')],
					derivatives: [picture('med_1', 'product_3x4.as_is'), picture('med_1', 'product_3x4.white')],
				}),
			() => library.removeVersion(ACTOR, 'med_1', 'product_3x4.white'),
		],
		[
			'a Replace whose upload is finished',
			'media.replace',
			async () => assets.startReplace(await file('med_1'), run('med_1')),
			() => replacing.finish(ACTOR, 'med_1'),
		],
		[
			'a focal point with the run that makes the crops again',
			'media.focal',
			() =>
				file('med_1', {
					versions: [version('product_3x4.crop')],
					derivatives: [picture('med_1', 'product_3x4.crop')],
				}),
			() => replacing.setFocal(ACTOR, 'med_1', { x: 0.2, y: 0.3 }),
		],
		[
			'a new web file name with the words typed beside it',
			'media.asset.text.update',
			() => file('med_1'),
			() => media.updateText(ACTOR, 'med_1', { ...banarasi, alt: { en: 'A red saree' } }),
		],
		[
			'a photo’s words',
			'media.asset.text.update',
			() => file('med_1'),
			() => media.updateText(ACTOR, 'med_1', { alt: { en: 'A red saree' }, asRead: {} }),
		],
		[
			'a photo deleted in the library',
			'media.asset.delete',
			() => file('med_1'),
			() => media.remove(ACTOR, 'med_1'),
		],
		[
			'a role’s widths',
			'media.role.update',
			async () => undefined,
			async () => media.updateRole(ACTOR, 'card', { widths: [200, 400], ...(await copyOf(roles, 'card')) }),
		],
		[
			'an image profile',
			'media.profile.update',
			async () => undefined,
			async () =>
				profileRules.update(ACTOR, 'product_3x4', { quality: 78, ...(await copyOf(profiles, 'product_3x4')) }),
		],
		[
			'a share link',
			'media.share.create',
			() => file('med_1'),
			() => sharing.create(ACTOR, 'med_1', { expiry: 'never', who: 'anyone' } as never),
		],
		[
			'who else may go past the storage plan',
			'media.storage.settings',
			async () => undefined,
			() => storageCheck.saveSettings(ACTOR, { othersMayUseOnDemand: true }),
		],
		[
			'a yes to going past the storage plan',
			'media.storage.on_demand',
			() => file('med_1', { originalByteSize: STORAGE_PLAN_BYTES }),
			() =>
				storageCheck.check(ACTOR, {
					operation: 'upload',
					bytes: 1000,
					approve: true,
					alsoLetOthers: true,
				} as never),
		],
		[
			'e-mail pictures deleted in Clean up',
			'media.email_pictures.delete',
			() =>
				emailPictures.keep([
					{
						key: 'media/email/med_1/a-300w-1.jpg',
						assetId: 'med_1',
						photoName: 'Red.jpg',
						bytes: 5,
						width: 300,
						why: 'deleted',
						goneAt: LONG_AGO,
						goneBy: null,
						sentCount: 0,
						lastSentAt: null,
					},
				]),
			() => cleanUp.remove(ACTOR, ['media/email/med_1/a-300w-1.jpg']),
		],
		[
			'the Brand Kit’s logo with the strips it redraws',
			'settings.brand.update',
			() =>
				file('med_1', {
					purpose: 'brand',
					versions: [version('logo_keep_shape.as_is')],
					derivatives: [picture('med_1', 'logo_keep_shape.as_is', 'logo')],
				}),
			async () =>
				brand.save(
					{
						...BrandSettings.parse({ ...(await brand.settingsValue()), logoAssetId: 'med_1' }),
						expectedUpdatedAt: (await brand.adminView()).updatedAt,
					},
					ACTOR,
				),
		],
	];

	it.each(presses)(
		'%s: nothing is saved without its line, and sent again it is there once',
		async (_what, action, before, press) => {
			await before();
			const was = await saved();
			stopped();
			await expect(press()).rejects.toThrow('the server stopped');
			expect(await saved()).toBe(was);
			await press();
			expect(await saved()).not.toBe(was);
			expect(await lines(action)).toHaveLength(1);
		},
	);

	it('the run of a new web file name carries the name, and the words are saved with it', async () => {
		await file('med_1');
		await media.updateText(ACTOR, 'med_1', { ...banarasi, alt: { en: 'A red saree' } });
		expect(await record('med_1')).toMatchObject({
			slug: 'med-1',
			text: { alt: { en: 'A red saree' } },
			replacing: { reason: 'rename', slug: 'banarasi', phase: 'queued' },
		});
		expect(await lines('media.rename')).toHaveLength(1);
		// A second one is refused before anything of it is saved.
		const was = await saved();
		const second = { slug: 'silk', alt: { en: 'Silk' }, asRead: { slug: 'med-1', alt: { en: 'A red saree' } } };
		await expect(media.updateText(ACTOR, 'med_1', second)).rejects.toMatchObject({
			response: { issues: [{ code: 'rename_waits' }] },
		});
		expect(await saved()).toBe(was);
	});

	describe('two presses at the same moment', () => {
		const both = async (press: (index: number) => Promise<unknown>) =>
			(await Promise.allSettled([press(0), press(1)])).map((one) => one.status).sort();

		it('undo one move once', async () => {
			await folder('fld_1');
			await file('med_1');
			const moved = await library.move(ACTOR, { fileIds: ['med_1'], folderIds: [], toFolderId: 'fld_1' });
			expect(await both(() => library.undo(ACTOR, moved.undoId as string))).toEqual(['fulfilled', 'rejected']);
			expect((await record('med_1')).folderId ?? null).toBeNull();
			expect(await lines('media.undo')).toHaveLength(1);
		});

		it('take a version off once, its files listed once', async () => {
			await file('med_1', {
				versions: [version('product_3x4.as_is'), version('product_3x4.white')],
				derivatives: [picture('med_1', 'product_3x4.as_is'), picture('med_1', 'product_3x4.white')],
			});
			const press = () => library.removeVersion(ACTOR, 'med_1', 'product_3x4.white');
			expect(await both(press)).toEqual(['fulfilled', 'rejected']);
			expect(jobs).toMatchObject([
				{ type: 'delete-objects', keys: [picture('med_1', 'product_3x4.white').storageKey] },
			]);
			expect(await lines('media.versions.remove')).toHaveLength(1);
		});

		it('cancel a .zip with one line', async () => {
			const zip = {
				id: 'zip_1',
				userId: ACTOR,
				name: 'Media.zip',
				state: 'adding',
				files: { done: 1, total: 1 },
				bytes: { done: 5, total: 5 },
				createdAt: new Date().toISOString(),
				readyAt: null,
				expiresAt: null,
				error: null,
				fileIds: ['med_1'],
				folderIds: [],
				storageKey: 'zips/zip_1.zip',
			};
			await zips.create(zip as never);
			expect(await both(() => downloads.cancel(ACTOR, 'zip_1'))).toEqual(['fulfilled', 'fulfilled']);
			expect(await lines('media.zip.cancel')).toHaveLength(1);
		});

		it('switch a profile off in the list while its form is saved: it is off, and a refused form wrote nothing', async () => {
			const copy = await copyOf(profiles, 'hero_21x9');
			const [form] = await Promise.allSettled([
				profileRules.update(ACTOR, 'hero_21x9', { name: 'Saree photo', ...copy }),
				profileRules.update(ACTOR, 'hero_21x9', { enabled: false, ...copy }),
			]);
			const name = form.status === 'fulfilled' ? 'Saree photo' : 'Hero 21:9';
			expect(await profiles.findByKey('hero_21x9')).toMatchObject({ enabled: false, name });
		});

		it('stop a share link once, and a new end never brings it back', async () => {
			await file('med_1');
			const link = await sharing.create(ACTOR, 'med_1', { expiry: 'never', who: 'anyone' } as never);
			await both(() => sharing.update(ACTOR, link.id, { stop: true }));
			expect(await lines('media.share.stop')).toHaveLength(1);
			const was = await saved();
			await expect(sharing.update(ACTOR, link.id, { expiry: '7d' } as never)).rejects.toThrow();
			expect(await saved()).toBe(was);
		});
	});

	describe('deleting for good', () => {
		const deps = {
			folders,
			files: assets,
			assets,
			stars,
			links,
			filesGo: follows,
			emailPictures,
			transactions,
			actor: ACTOR,
			publicUrl: (key: string) => `https://cdn.example.test/${key}`,
			record: (action: string, metadata: Record<string, unknown>) =>
				(library as unknown as { record(...args: unknown[]): Promise<string> }).record(ACTOR, action, metadata),
		};
		const worker = {
			assets,
			stars,
			links,
			emailPictures,
			transactions,
			queue,
			now: () => new Date(),
			storage: { deleteMany: async () => undefined },
			cdn: { purgeUrls: async () => undefined },
			record: (action: string, metadata: Record<string, unknown>, by: string | null) =>
				(library as unknown as { record(...args: unknown[]): Promise<string> }).record(by, action, metadata),
		};
		const inTrash = async () => {
			const trashedAt = '2026-12-31T10:00:00.000Z';
			await folder('fld_1', { trashedAt });
			await file('med_1', { trashedAt, folderId: 'fld_1' });
			await file('med_2', { trashedAt });
			await stars.set(ACTOR, { type: 'file', id: 'med_1' }, true);
		};
		const selection = { fileIds: ['med_2'], folderIds: ['fld_1'] };

		it('stopped, everything is still in Trash and no file is asked for; pressed again, all of it goes', async () => {
			await inTrash();
			const was = await saved();
			stopped();
			await expect(deleteMediaForever(deps, selection)).rejects.toThrow('the server stopped');
			expect([await saved(), jobs]).toEqual([was, []]);
			await deleteMediaForever(deps, selection);
			expect([await assets.findById('med_1'), await assets.findById('med_2')]).toEqual([null, null]);
			expect([await stars.listAll(), await folders.findManyByIds(['fld_1'])]).toEqual([[], []]);
			expect(await lines('media.delete_forever')).toMatchObject([
				{ actorUserId: ACTOR, metadata: { files: ['med_1', 'med_2'], folders: ['fld_1'] } },
			]);
			expect(jobs).toMatchObject([{ type: 'delete-objects' }]);
		});

		it('a job an earlier version left is ended once by two workers, with one line of who asked', async () => {
			await inTrash();
			const photos = ['med_1', 'med_2'].map((id) => ({
				id,
				trashedAt: '2026-12-31T10:00:00.000Z',
				keys: [`media/${id}/original.jpg`],
				urls: [],
				emailPictures: [],
			}));
			const job = { type: 'delete-media', photos, action: 'media.delete_forever', by: ACTOR } as const;
			await Promise.all([finishDeletion(worker, job), finishDeletion(worker, job)]);
			expect([await assets.findById('med_1'), await assets.findById('med_2')]).toEqual([null, null]);
			expect(await stars.listAll()).toEqual([]);
			expect(await lines('media.delete_forever')).toMatchObject([
				{ actorUserId: ACTOR, metadata: { files: ['med_1', 'med_2'] } },
			]);
			// The folder is still in Trash, and the same press takes it, in a line of its own.
			await deleteMediaForever(deps, selection);
			expect(await folders.findManyByIds(['fld_1'])).toEqual([]);
			expect((await lines('media.delete_forever')).map((entry) => entry.metadata?.['folders'])).toContainEqual([
				'fld_1',
			]);
		});

		it('two presses at the same moment leave one line of each file and folder', async () => {
			await inTrash();
			await Promise.all([deleteMediaForever(deps, selection), deleteMediaForever(deps, selection)]);
			const told = (await lines('media.delete_forever')).map((entry) => entry.metadata);
			expect(told.flatMap((one) => one?.['files'])).toEqual(['med_1', 'med_2']);
			expect(told.flatMap((one) => one?.['folders'])).toEqual(['fld_1']);
		});

		it('unfinished uploads go with their line, or stay', async () => {
			for (const id of ['med_1', 'med_2']) await file(id, { processing: { ...READY, state: 'awaiting_upload' } });
			await MediaAssetModel.collection.updateMany({}, { $set: { createdAt: new Date(LONG_AGO) } });
			const release = vi.fn(async () => undefined);
			const sweep = () =>
				sweepUnfinishedUploads(
					{
						files: assets,
						assets,
						queue,
						transactions,
						release,
						record: (...told) => worker.record(...told, null),
					},
					new Date(),
				);
			const was = await saved();
			stopped();
			await expect(sweep()).rejects.toThrow('the server stopped');
			expect(await saved()).toBe(was);
			expect(release).not.toHaveBeenCalled();
			expect(await sweep()).toBe(2);
			expect(release.mock.calls).toEqual([['res_med_1'], ['res_med_2']]);
			expect(await lines('media.unfinished_swept')).toHaveLength(1);
		});

		it('the garbage collection goes on where it stopped, and its lines tell each photo once', async () => {
			const many = COLLECT_TOGETHER + 5;
			for (let at = 0; at < many; at += 1)
				await file(`med_${String(at).padStart(2, '0')}`, { displayName: null });
			await MediaAssetModel.collection.updateMany({}, { $set: { createdAt: new Date(LONG_AGO) } });
			let made = 0;
			const collect = () =>
				runMediaGarbageCollection(
					{
						assets,
						storage,
						queue,
						audit,
						emailPictures,
						transactions,
						now: () => new Date(),
						newId: () => `audit_gc_${(made += 1)}`,
					},
					{ dryRun: false },
				);
			const gone = async () => MediaAssetModel.countDocuments({ deletedAt: { $ne: null } }).exec();
			stopped(1);
			await expect(collect()).rejects.toThrow('the server stopped');
			expect(await gone()).toBe(COLLECT_TOGETHER);
			expect((await collect()).softDeleted).toHaveLength(5);
			expect(await gone()).toBe(many);
			const told = (await lines('media.gc.run')).map((entry) => entry.metadata?.['softDeleted']);
			expect(told.map(Number).sort((a, b) => a - b)).toEqual([5, COLLECT_TOGETHER]);
		});
	});

	describe('a new photo in place', () => {
		const KEY = 'media/med_1/original-20270102.jpg';
		const codec = {
			probe: async () => ({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false }),
			placeholder: async () => ({ thumbHash: 'hash', dominantColor: '#aa3322' }),
			render: async (_bytes: Uint8Array, spec: { width: number; height: number | null }) => ({
				bytes: new Uint8Array(10),
				width: spec.width,
				height: spec.height ?? spec.width,
				sha256: `${spec.width}`.padEnd(8, 'b'),
			}),
		} as never;
		const make = () =>
			replaceMediaAsset(
				{
					assets,
					roles,
					profiles,
					storage,
					codec,
					queue,
					emailPictures,
					cuts: assets,
					transactions,
					now: () => new Date(),
				},
				{ assetId: 'med_1' },
			);

		it('comes with the e-mail pictures it leaves and its cuts waiting to be cut again, or not at all', async () => {
			const thumb = {
				...picture('med_1', null, 'email_thumb'),
				storageKey: 'media/email/med_1/red-300w-0a1b2c3d.webp',
			};
			await file('med_1', {
				servesAsPrimary: true,
				derivatives: [picture('med_1', 'product_3x4.as_is'), thumb],
			});
			const region = { x: 0.1, y: 0.1, width: 0.2, height: 0.15 };
			const cut = await library.cut(ACTOR, 'med_1', region);
			await MediaAssetModel.updateOne(
				{ _id: cut.id },
				{
					$set: {
						processing: READY,
						'versions.0.state': 'ready',
						derivatives: [picture(cut.id, cut.versionId)],
					},
				},
			).exec();
			await assets.startReplace('med_1', run('med_1', { key: KEY, phase: 'queued' }));
			vi.spyOn(MongoEmailPictureRepository.prototype, 'keep').mockRejectedValueOnce(
				new Error('the server stopped'),
			);
			await expect(make()).rejects.toThrow('the server stopped');
			const old = await record('med_1');
			expect(old).toMatchObject({
				originalStorageKey: 'media/med_1/original.jpg',
				replacing: { phase: 'making' },
			});
			expect((await record(cut.id)).versions).toMatchObject([{ state: 'ready' }]);

			// The safety net gives it back to the queue, and the next run swaps it in.
			jobs = [];
			const missing = { jobState: async () => ({ state: 'missing' }), remake: queue.enqueue } as never;
			const waiting = new MongoMediaWaitingWorkRepository();
			const later = (minutes: number) => () => new Date(Date.now() + minutes * 60_000);
			expect(await reconcileMediaJobs({ waiting, jobs: missing, now: later(3) })).toMatchObject({ requeued: 1 });
			await expect(make()).resolves.toMatchObject({ status: 'ready' });
			expect((await record('med_1')).originalStorageKey).toBe(KEY);
			expect((await emailPictures.findByKeys([thumb.storageKey])).map((row) => row.why)).toEqual(['replaced']);
			expect((await record(cut.id)).versions).toMatchObject([{ state: 'making' }]);
			expect(jobs).toContainEqual({ type: 'cut', assetId: cut.id });
			// Its job lost: the cut's own record says that it waits.
			jobs = [];
			await reconcileMediaJobs({ waiting, jobs: missing, now: later(6) });
			expect(jobs).toEqual([{ type: 'cut', assetId: cut.id }]);
		});
	});

	describe('a review’s photos', () => {
		const review = async (imageAssetIds: string[]) => {
			for (const id of imageAssetIds)
				await file(id, {
					purpose: 'review',
					visibility: 'private',
					versions: [],
					derivatives: [picture(id, null, 'review_full')],
				});
			await reviews.create(
				Review.parse({
					id: 'rev_1',
					productId: 'p1',
					userId: 'c1',
					orderId: 'o1',
					rating: 5,
					body: 'Lovely',
					imageAssetIds,
				}),
			);
		};

		const filesOf = (id: string) => ({
			type: 'delete-objects',
			keys: expect.arrayContaining([picture(id, null, 'review_full').storageKey]),
		});

		it('that its author drops go with the edit, or stay with the review as it was', async () => {
			await review(['med_1', 'med_2']);
			const was = await saved();
			vi.spyOn(MongoReviewRepository.prototype, 'updateByAuthor').mockRejectedValueOnce(new Error('stopped'));
			const edit = { rating: 4, title: null, body: 'Lovely still', imageAssetIds: ['med_2'] };
			await expect(moderation.update('c1', 'rev_1', edit)).rejects.toThrow('stopped');
			expect([await saved(), jobs]).toEqual([was, []]);
			await moderation.update('c1', 'rev_1', edit);
			expect(await reviews.findById('rev_1')).toMatchObject({ imageAssetIds: ['med_2'] });
			expect((await assets.findManyByIds(['med_1', 'med_2'])).map(({ id }) => id)).toEqual(['med_2']);
			expect(jobs).toMatchObject([filesOf('med_1')]);
		});

		it.each(['approve', 'reject'] as const)(
			'are shown or go with the decision and its line: %s',
			async (decision) => {
				await review(['med_1', 'med_2']);
				const was = await saved();
				stopped();
				await expect(moderation.moderate(ACTOR, 'rev_1', { decision } as never)).rejects.toThrow(
					'the server stopped',
				);
				expect(await saved()).toBe(was);
				expect(jobs).toEqual([]);
				await moderation.moderate(ACTOR, 'rev_1', { decision } as never);
				// A rejected one's files are asked for once the records have gone, and not before.
				expect(jobs).toMatchObject(decision === 'approve' ? [] : ['med_1', 'med_2'].map(filesOf));
				expect(await reviews.findById('rev_1')).toMatchObject(
					decision === 'approve'
						? { status: 'approved', imageAssetIds: ['med_1', 'med_2'] }
						: { status: 'rejected', imageAssetIds: [] },
				);
				const photos = await assets.findManyByIds(['med_1', 'med_2']);
				expect(photos.map((photo) => photo.visibility)).toEqual(
					decision === 'approve' ? ['public', 'public'] : [],
				);
				expect(await lines(`review.${decision}`)).toHaveLength(1);
			},
		);
	});

	it('the channel the YouTube refresh finds is saved beside what the page saved meanwhile', async () => {
		const page = { channelHandle: '@SahaTextile', channelId: null, uploadsPlaylistId: null, railPlacements: [] };
		await settings.set('youtube', { ...page, displayCount: 8 } as never);
		await refreshYouTubeFeed({
			settings,
			transactions,
			now: () => new Date(),
			youtube: {
				resolveChannel: async () => {
					await settings.set('youtube', { ...page, displayCount: 4 } as never);
					return { channelId: 'UC1', uploadsPlaylistId: 'UU1' };
				},
				listPlaylistVideos: async () => [],
				describeVideos: async () => [],
			} as never,
		});
		expect(await settings.get('youtube')).toMatchObject({
			displayCount: 4,
			channelId: 'UC1',
			uploadsPlaylistId: 'UU1',
		});
	});
});

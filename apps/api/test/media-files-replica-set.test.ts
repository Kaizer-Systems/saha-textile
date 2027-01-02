import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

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
	MongoMediaWaitingWorkRepository,
	MongoShareLinkRepository,
	MongoSiteSettingsRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { SpacesStorageAdapter } from '@saha-textile/adapters-storage-spaces';
import { MediaAsset, MediaReplacement, MediaVersion } from '@saha-textile/contracts';
import { SEEDED_MEDIA_PROFILES, reconcileMediaJobs, type MediaJob } from '@saha-textile/core-domain';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { EmailPicturesService } from '../src/media/email-pictures.service';
import { MediaLibraryService } from '../src/media/media-library.service';
import { composeMediaWorker } from '../src/worker/media-worker';
import { canRun } from './accuracy/boot';

/**
 * A stored file is deleted only while nothing names it: the shipping worker on the replica set, with the store's own rows.
 * Spaces, the image library, Redis and YouTube are stood in for. A picture's address is made of what is in it, as in the
 * shop, so the same photo made again has the same addresses.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_media_files_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/media-files-replica-set.test.ts
 */
type Run = (job: object) => Promise<unknown>;
const outside = vi.hoisted(() => ({
	/** What lies in Spaces. */
	bucket: new Map<string, Uint8Array>(),
	/** Spaces doesn't answer a deletion. */
	away: false,
	uploads: 0,
	handlers: [] as Record<string, Run>[],
	queued: [] as object[],
	/** The channel's videos. */
	videos: [] as string[],
	onRender: null as null | (() => void),
	onUpload: null as null | (() => Promise<void>),
	onDelete: null as null | (() => Promise<void>),
	onAbort: null as null | (() => Promise<void>),
}));

vi.mock('@saha-textile/adapters-storage-spaces', () => ({
	SpacesStorageAdapter: class {
		getUrl = (key: string) => `https://cdn.example.test/${key}`;
		async *listKeys(prefix: string) {
			for (const [key, bytes] of outside.bucket) if (key.startsWith(prefix)) yield { key, bytes: bytes.length };
		}
		async download(key: string) {
			const bytes = outside.bucket.get(key);
			if (!bytes) throw new Error(`no such file: ${key}`);
			return bytes;
		}
		async upload(file: { key: string; body: Uint8Array }) {
			outside.uploads += 1;
			await outside.onUpload?.();
			outside.bucket.set(file.key, file.body);
		}
		async deleteMany(keys: readonly string[]) {
			if (outside.away) throw new Error('storage is away');
			await outside.onDelete?.();
			for (const key of keys) outside.bucket.delete(key);
		}
		delete = (key: string) => this.deleteMany([key]);
		abortMultipartUpload = async () => outside.onAbort?.();
	},
}));
vi.mock('@saha-textile/adapters-image-sharp', () => ({
	SharpImageAnalysis: class {},
	SharpImageCodec: class {
		probe = async () => ({ width: 3000, height: 4000, format: 'jpeg', hasAlpha: false });
		placeholder = async () => ({ thumbHash: 'hash', dominantColor: '#aa3322' });
		async render(photo: Uint8Array, spec: { width: number; height: number | null }) {
			outside.onRender?.();
			const bytes = Buffer.from(`${Buffer.from(photo).toString()} ${JSON.stringify(spec)}`);
			const sha256 = createHash('sha256').update(bytes).digest('hex');
			return { bytes, width: spec.width, height: spec.height ?? spec.width, sha256 };
		}
	},
}));
vi.mock('@saha-textile/adapters-youtube', () => ({
	YouTubeDataApi: class {
		resolveChannel = async () => ({ channelId: 'UC1', uploadsPlaylistId: 'UU1' });
		listPlaylistVideos = async () => outside.videos.map((videoId) => ({ videoId }));
		describeVideos = async (ids: readonly string[]) =>
			ids.map((videoId) => ({
				videoId,
				title: videoId,
				publishedAt: '2027-01-01T00:00:00.000Z',
				thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hq.jpg`,
				kind: 'video',
				durationSeconds: 60,
			}));
		downloadThumbnail = async (videoId: string) => Buffer.from(videoId);
	},
}));
vi.mock('@saha-textile/adapters-queue-bullmq', async (original) => {
	const ended = () => ({ on: () => undefined, close: async () => undefined });
	return {
		...(await original<typeof import('@saha-textile/adapters-queue-bullmq')>()),
		BullMqMediaJobQueue: class {
			enqueue = async (job: object) => void outside.queued.push(job);
			registerSchedules = async () => undefined;
			close = async () => undefined;
		},
		startMediaWorker: ({ handlers }: { handlers: Record<string, Run> }) => {
			outside.handlers.push(handlers);
			return ended();
		},
		clearOldDocuments: async () => ({ events: 0, jobs: 0 }),
		startDocumentWorker: ended,
		startLongDocumentWorker: ended,
	};
});
vi.mock('@saha-textile/adapters-pdf-chromium', () => ({
	containerMemory: () => null,
	ChromiumDocumentRenderer: class {
		close = async () => undefined;
	},
}));
vi.mock('../src/search/search-release', () => ({
	drainSearchQueue: async () => ({ indexed: 0, removed: 0, failed: 0 }),
	nightlySearchCheck: async () => ({}),
	catchUpSearch: async () => 0,
}));

const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_media_files_test';
const ACTOR = 'adm_1';
const VERSION = 'product_3x4.as_is';

/** Stands still where it is called until it is opened; `reached` answers when somebody stands there. */
const gate = () => {
	let open = () => undefined as void;
	let arrive = () => undefined as void;
	const opened = new Promise<void>((done) => (open = done));
	const reached = new Promise<void>((done) => (arrive = done));
	return { reached, open: () => open(), stand: () => (arrive(), opened) };
};

describe.skipIf(!canRun())('a stored file is deleted only while nothing names it', { timeout: 60_000 }, () => {
	const assets = new MongoMediaAssetRepository();
	const audit = new MongoAuditLogRepository();
	const emailPictures = new MongoEmailPictureRepository();
	const settings = new MongoSiteSettingsRepository();
	const storage = new SpacesStorageAdapter({} as never);
	const queue = { enqueue: async (job: object) => void outside.queued.push(job) } as never;
	const holds = { release: vi.fn(async () => undefined) };
	const library = new MediaLibraryService(
		new MongoMediaFolderRepository(),
		assets,
		assets,
		new MongoMediaFavouriteRepository(),
		new MongoShareLinkRepository(),
		storage,
		audit,
		queue,
		holds as never,
		new MongoMediaProfileRepository(),
		new MongoAdminUserRepository(),
		emailPictures,
		undefined,
		undefined,
		assets,
		new MongoTransactionManager(),
	);
	const cleanUp = new EmailPicturesService(emailPictures, storage, queue, audit, new MongoAdminUserRepository());
	const workers: Awaited<ReturnType<typeof composeMediaWorker>>[] = [];
	let replacements = 0;

	const run = (type: string, job: object = {}, worker = 0): Promise<unknown> => {
		const handler = outside.handlers[worker]?.[type];
		if (!handler) throw new Error(`worker ${worker} has no ${type}`);
		return handler({ type, ...job });
	};
	const put = (key: string, what: string) => void outside.bucket.set(key, Buffer.from(what));
	const version = () =>
		MediaVersion.parse({
			id: VERSION,
			profileKey: 'product_3x4',
			profileVersion: 1,
			fill: 'as_is',
			state: 'making',
			error: null,
			createdAt: '2027-01-01T00:00:00.000Z',
		});
	const record = async (id: string) => (await assets.findById(id)) as MediaAsset;
	const filesOf = async (id: string) => {
		const photo = await record(id);
		return [photo.originalStorageKey as string, ...photo.derivatives.map((file) => file.storageKey)];
	};
	/** The files a photo shows that aren't in Spaces. */
	const lost = async (id: string) => (await filesOf(id)).filter((key) => !outside.bucket.has(key));

	/** A photo of `what` with its pictures made. */
	const photo = async (id: string, what: string) => {
		const key = `media/${id}/original.jpg`;
		put(key, what);
		await assets.create(
			MediaAsset.parse({
				id,
				kind: 'image',
				originalFormat: 'image/jpeg',
				originalByteSize: what.length,
				originalStorageKey: key,
				slug: 'red',
				versions: [version()],
				// A product's first photo has e-mail pictures too.
				servesAsPrimary: true,
				processing: { state: 'queued' },
			}),
		);
		await run('process', { assetId: id });
		expect((await record(id)).versions).toMatchObject([{ state: 'ready' }]);
		expect(await lost(id)).toEqual([]);
		return id;
	};
	/** Replace, as the admin starts it once the new photo of `what` is uploaded; `making` is the worker's run. */
	const replace = async (id: string, what: string) => {
		const key = `media/${id}/original-2027010200${String((replacements += 1)).padStart(4, '0')}.jpg`;
		put(key, what);
		const started = await assets.startReplace(
			id,
			MediaReplacement.parse({
				key,
				contentType: 'image/jpeg',
				byteSize: what.length,
				width: 3000,
				height: 4000,
				sha256: null,
				phase: 'queued',
				reason: 'replace',
				made: 0,
				total: 0,
				error: null,
				startedAt: new Date().toISOString(),
				by: ACTOR,
			}),
		);
		expect(started?.replacing?.key).toBe(key);
		return { key, making: run('replace', { assetId: id }) };
	};
	/** Each deletion that waits is tried once; one that fails waits on, as in the queue. */
	const tryDeletions = async (worker = 0) => {
		const jobs = outside.queued.splice(0);
		for (const job of jobs as MediaJob[]) {
			if (job.type !== 'delete-objects') continue;
			await run('delete-objects', job, worker).catch(() => outside.queued.push(job));
		}
	};
	const deletionsWaiting = () => (outside.queued as MediaJob[]).filter((job) => job.type === 'delete-objects').length;
	/** What a failed deletion holds back is free again two minutes later. */
	const twoMinutesLater = () =>
		MediaAssetModel.collection.updateMany({ filesHeld: { $exists: true } }, { $unset: { filesHeld: 1 } });

	beforeAll(async () => {
		Logger.overrideLogger(false);
		await connectMongo({ dbName: DATABASE, autoIndex: false });
		await getMongoose().connection.dropDatabase();
		await new MongoMediaProfileRepository().insertMissing(SEEDED_MEDIA_PROFILES);
		const config = {
			spaces: { key: 'k', secret: 's', bucket: 'b', region: 'r', endpoint: 'e', cdnUrl: 'c' },
			redis: { host: 'h', port: 1, db: 0 },
			cluster: { jobSpeed: 1, drainDelayMs: 0 },
			media: { workerConcurrency: 2, gcLive: false, youtubeApiKey: 'y' },
			notifications: { provider: 'console' },
			search: { index: 'products', hosts: ['http://search.test'] },
			locales: ['en'],
			documents: { renderTimeoutMs: 30_000 },
		};
		workers.push(await composeMediaWorker(config as never), await composeMediaWorker(config as never));
	});
	beforeEach(() => {
		outside.queued.length = 0;
		outside.away = false;
		outside.onRender = outside.onUpload = outside.onDelete = outside.onAbort = null;
		holds.release.mockClear();
	});
	afterAll(async () => {
		for (const worker of workers) await worker.close();
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	it('a Replace with the same photo that fails on one version leaves every picture the shop shows', async () => {
		const id = await photo('med_same', 'red');
		const pictures = (await record(id)).derivatives.length;
		let rendered = 0;
		outside.onRender = () => {
			if ((rendered += 1) === pictures) throw new Error('not made');
		};
		const again = await replace(id, 'red');
		await expect(again.making).resolves.toMatchObject({ status: 'rejected' });
		expect(deletionsWaiting()).toBeGreaterThan(0);
		await tryDeletions();
		expect(await lost(id)).toEqual([]);
		// The new photo of the Replace that failed goes.
		expect(outside.bucket.has(again.key)).toBe(false);
		expect(deletionsWaiting()).toBe(0);
	});

	it('two workers on one Replace: the late one’s deletion leaves the new photo and its pictures', async () => {
		const id = await photo('med_two', 'green');
		const pictures = (await record(id)).derivatives.length;
		const last = gate();
		let uploaded = 0;
		outside.onUpload = () => ((uploaded += 1) === pictures ? last.stand() : Promise.resolve());
		const { key, making } = await replace(id, 'blue');
		// The first worker stands still at its last picture, and the queue has lost its job.
		await last.reached;
		const requeued = await reconcileMediaJobs({
			waiting: new MongoMediaWaitingWorkRepository(),
			jobs: { jobState: async () => ({ state: 'missing' }), remake: async () => undefined } as never,
			now: () => new Date(Date.now() + 3 * 60_000),
		});
		expect(requeued.requeued).toBe(1);
		await expect(run('replace', { assetId: id }, 1)).resolves.toMatchObject({ status: 'ready' });
		expect((await record(id)).originalStorageKey).toBe(key);
		last.open();
		await expect(making).resolves.toEqual({ status: 'rejected', reason: 'replace_gone' });
		await tryDeletions(1);
		expect(await lost(id)).toEqual([]);
		expect(outside.bucket.get(key)?.toString()).toBe('blue');
	});

	it('a deletion tried again for two days leaves a version that was made again meanwhile', async () => {
		const id = await photo('med_version', 'yellow');
		const keys = (await record(id)).derivatives.flatMap((file) =>
			file.versionId === VERSION ? [file.storageKey] : [],
		);
		expect(keys.length).toBeGreaterThan(1);
		expect(await assets.removeVersion(id, VERSION, new Date().toISOString())).not.toBeNull();
		outside.queued.push({ type: 'delete-objects', keys, urls: [] });
		outside.away = true;
		await tryDeletions();
		expect(deletionsWaiting()).toBe(1);
		await twoMinutesLater();
		expect(await assets.addVersions({ assetId: id, add: [version()], retry: [] })).not.toBeNull();
		await run('reprocess', { assetId: id, reason: 'versions' });
		outside.away = false;
		await tryDeletions();
		expect(await filesOf(id)).toEqual(expect.arrayContaining(keys));
		expect(await lost(id)).toEqual([]);
	});

	it('an e-mail picture deleted in Clean up stays when a Replace has made it the photo’s own again', async () => {
		const id = await photo('med_email', 'white');
		const isEmail = (key: string) => key.startsWith('media/email/');
		const before = (await filesOf(id)).filter(isEmail);
		expect(before.length).toBeGreaterThan(0);
		await expect((await replace(id, 'black')).making).resolves.toMatchObject({ status: 'ready' });
		expect(await cleanUp.remove(ACTOR, before)).toMatchObject({ deleted: before.length });
		outside.away = true;
		await tryDeletions();
		await twoMinutesLater();
		// The old photo is put back: its e-mail pictures have the addresses they had.
		await expect((await replace(id, 'white')).making).resolves.toMatchObject({ status: 'ready' });
		expect((await filesOf(id)).filter(isEmail)).toEqual(before);
		outside.away = false;
		await tryDeletions();
		expect(await lost(id)).toEqual([]);
	});

	it('an e-mail picture goes when nothing names it, and one Clean up lists stays', async () => {
		const id = await photo('med_sent', 'ivory');
		const email = (await filesOf(id)).filter((key) => key.startsWith('media/email/'));
		await expect((await replace(id, 'rust')).making).resolves.toMatchObject({ status: 'ready' });
		outside.queued.push({ type: 'delete-objects', keys: email, urls: [] });
		await tryDeletions();
		expect(email.filter((key) => !outside.bucket.has(key))).toEqual([]);
		await cleanUp.remove(ACTOR, email);
		await tryDeletions();
		expect(email.filter((key) => outside.bucket.has(key))).toEqual([]);
		expect(await lost(id)).toEqual([]);
	});

	it('a video’s poster that the shop shows again stays', async () => {
		const shown = async () =>
			(await settings.get('youtube.feed'))?.videos.map((row) => row.posterKey as string) ?? [];
		outside.videos = ['aaaaaaaaaaa', 'bbbbbbbbbbb'];
		await run('youtube-refresh');
		const [first, second] = await shown();
		expect([first, second].every((key) => outside.bucket.has(key as string))).toBe(true);
		// The first video leaves the channel for a day, while Spaces doesn't answer.
		outside.videos = ['bbbbbbbbbbb'];
		outside.away = true;
		await run('youtube-refresh');
		await tryDeletions();
		outside.away = false;
		outside.videos = ['aaaaaaaaaaa', 'bbbbbbbbbbb'];
		await run('youtube-refresh');
		await tryDeletions();
		expect(await shown()).toEqual([first, second]);
		expect((await shown()).filter((key) => !outside.bucket.has(key))).toEqual([]);
		// And once it has left for good, its poster goes.
		outside.videos = ['bbbbbbbbbbb'];
		await run('youtube-refresh');
		await tryDeletions();
		expect([outside.bucket.has(first as string), outside.bucket.has(second as string)]).toEqual([false, true]);
	});

	it('a run that starts while files are being deleted writes none until they have gone', async () => {
		const id = await photo('med_gap', 'violet');
		const keys = (await record(id)).derivatives.flatMap((file) =>
			file.versionId === VERSION ? [file.storageKey] : [],
		);
		await assets.removeVersion(id, VERSION, new Date().toISOString());
		outside.queued.push({ type: 'delete-objects', keys, urls: [] });
		const going = gate();
		outside.onDelete = going.stand;
		const deleting = tryDeletions();
		// Who names the files has been asked, and Spaces has the deletion but hasn't carried it out.
		await going.reached;
		await assets.addVersions({ assetId: id, add: [version()], retry: [] });
		const uploads = outside.uploads;
		const making = run('reprocess', { assetId: id, reason: 'versions' }, 1);
		await pause(800);
		const meanwhile = outside.uploads - uploads;
		going.open();
		await Promise.all([deleting, making]);
		expect(await filesOf(id)).toEqual(expect.arrayContaining(keys));
		expect(await lost(id)).toEqual([]);
		expect(meanwhile).toBe(0);
	});

	describe('an upload that is cancelled', () => {
		const upload = async (id: string) => {
			const key = `media/${id}/original.pdf`;
			put(key, 'paper');
			await assets.create(
				MediaAsset.parse({
					id,
					kind: 'file',
					originalFormat: 'application/pdf',
					originalByteSize: 5,
					originalStorageKey: key,
					slug: 'paper',
					visibility: 'private',
					uploadedBy: { type: 'admin', id: ACTOR },
					processing: { state: 'awaiting_upload' },
				}),
			);
			return key;
		};

		it('and finishes in the same second keeps its record and its file', async () => {
			const key = await upload('med_finished');
			outside.onAbort = async () => void (await library.finalizeFile(ACTOR, 'med_finished'));
			await expect(library.cancelUpload(ACTOR, 'med_finished', 'up_1')).rejects.toMatchObject({
				response: { issues: [{ code: 'media_upload_not_found' }] },
			});
			await tryDeletions();
			expect((await record('med_finished')).processing.state).toBe('ready');
			expect(outside.bucket.has(key)).toBe(true);
			// Its hold ended once, when it finished.
			expect(holds.release.mock.calls).toEqual([['res_med_finished']]);
		});

		it('is whole again after a stop, and goes with its file when it is cancelled again, once', async () => {
			const key = await upload('med_stopped');
			vi.spyOn(assets, 'hardDelete').mockRejectedValueOnce(new Error('stopped'));
			await expect(library.cancelUpload(ACTOR, 'med_stopped')).rejects.toThrow('stopped');
			await tryDeletions();
			expect([(await record('med_stopped')).processing.state, outside.bucket.has(key)]).toEqual([
				'awaiting_upload',
				true,
			]);
			const both = await Promise.allSettled([
				library.cancelUpload(ACTOR, 'med_stopped'),
				library.cancelUpload(ACTOR, 'med_stopped'),
			]);
			expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
			await tryDeletions();
			expect([await assets.findById('med_stopped'), outside.bucket.has(key)]).toEqual([null, false]);
			expect(holds.release).toHaveBeenCalledTimes(1);
		});
	});
});

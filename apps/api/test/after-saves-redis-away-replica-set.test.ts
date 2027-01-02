import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	MongoEmailPictureRepository,
	MongoMediaAssetRepository,
	MongoMediaProfileRepository,
	MongoMediaWaitingWorkRepository,
	MongoReviewRepository,
	MongoWaitingMessageRepository,
	WaitingMessageModel,
} from '@saha-textile/adapters-db-mongo';
import { BullMqMediaJobQueue, type MediaJobHandlers, startMediaWorker } from '@saha-textile/adapters-queue-bullmq';
import { MediaAsset, PageSection, Review } from '@saha-textile/contracts';
import {
	deleteFiles,
	LOST_JOB_GRACE_MS,
	type MediaJob,
	type MediaJobQueuePort,
	processMediaAsset,
	reconcileMediaJobs,
	SEEDED_MEDIA_PROFILES,
	type StoragePort,
} from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { REDIS_ANSWER } from '../src/infra/redis-answer';
import { MEDIA_JOB_QUEUE, STORAGE_PORT } from '../src/infra/tokens';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { MediaLibraryService } from '../src/media/media-library.service';
import { MediaReplaceService } from '../src/media/media-replace.service';
import { MediaZipsService } from '../src/media/media-zips.service';
import { MediaService } from '../src/media/media.service';
import { ReviewsService } from '../src/media/reviews.service';
import { YouTubeService } from '../src/media/youtube.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PageGoLiveService } from '../src/page-builder/page-go-live.service';
import { rowsGoWithTheirJobs } from '../src/worker/waiting-rows';
import { bootOn, canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { photoWorker } from './photo-worker';
import { REDIS, redisGate } from './redis-gate';
import { wholeRound } from './waiting-messages-copy';

/**
 * What is saved while Redis is away is answered as saved, on the whole API, the replica set and a real Redis, wherever a
 * media job follows a save. The worker learns of it once Redis is back, without a restart: from the record, which the
 * safety net reads, or from a row written in the save's own step. Such a row stays until the worker has done the work.
 *
 *   RUN_REDIS_IT=1 node scripts/secrets/test-login.mjs run saha_textile_after_saves_test -- pnpm --filter @saha-textile/api exec vitest run test/after-saves-redis-away-replica-set.test.ts
 */
const DATABASE = 'saha_textile_after_saves_test';
const BUYER = 'cus_after_saves';
/** One limit, and what the saves themselves take. */
const ONE_WAIT = REDIS_ANSWER.answerWithinMs + 4_000;

describe.skipIf(!canRun() || process.env.RUN_REDIS_IT !== '1')(
	'what follows a save while Redis is away',
	{ timeout: 240_000 },
	() => {
		let app: NestFastifyApplication;
		let redis: Awaited<ReturnType<typeof redisGate>>;
		/** The queue of another copy of the API, which reads what Redis holds. */
		let second: BullMqMediaJobQueue;
		let worker: ReturnType<typeof startMediaWorker> | null = null;
		/** What the worker did, in order. */
		let done: Array<[MediaJob['type'], unknown]>;
		const photos = new MongoMediaAssetRepository();
		const reviews = new MongoReviewRepository();
		const stored = new Set<string>();
		/** The photos this case made itself. */
		let own: Set<string>;

		const photo = async (over: Partial<MediaAsset> = {}): Promise<string> => {
			const id = over.id ?? `med_${randomUUID()}`;
			const key = `media/${id}/red-card-400w-0a1b2c3d.webp`;
			const original = `media/${id}/original.jpg`;
			stored.add(key).add(original);
			own.add(id);
			await photos.create(
				MediaAsset.parse({
					kind: 'image',
					purpose: 'product',
					visibility: 'public',
					originalStorageKey: original,
					originalFormat: 'image/jpeg',
					originalByteSize: 5,
					width: 3000,
					height: 4000,
					slug: 'red',
					processing: { state: 'ready' },
					status: 'live',
					uploadedBy: { type: 'admin', id: OWNER_ID },
					displayName: 'Red.jpg',
					versions: [],
					derivatives: [
						{
							role: 'card',
							storageKey: key,
							width: 400,
							height: 533,
							byteSize: 5,
							format: 'image/webp',
							roleVersion: 1,
						},
					],
					...over,
					id,
				}),
			);
			return id;
		};
		const asset = async (id: string) => (await photos.findById(id)) as MediaAsset;
		const waits = async () => (await WaitingMessageModel.find({}).lean().exec()).map((row) => row.about['type']);
		const askForSquares = (fileIds: string[]) =>
			service(app, MediaLibraryService).addVersions(OWNER_ID, {
				fileIds,
				versions: [{ profileKey: 'square_1x1', fill: 'white' }],
				many: true,
			});
		const inQueue = async (assetId: string) =>
			(await second.jobState({ type: 'reprocess', assetId, reason: 'versions' })).state;
		const quickly = async <T>(save: () => Promise<T>): Promise<T> => {
			const began = Date.now();
			const answer = await save();
			expect(Date.now() - began).toBeLessThan(ONE_WAIT);
			return answer;
		};

		/** The rounds of two API copies at the same moment, each row's time having come, until the queue has every job. */
		const untilHandedOver = () =>
			vi.waitFor(
				async () => {
					await WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(0) } });
					const other = new WaitingMessages(new MongoWaitingMessageRepository());
					new WaitingMediaJobs(other, second, photos);
					await Promise.all([service(app, WaitingMessages).round(wholeRound), other.round(wholeRound)]);
					expect(await WaitingMessageModel.countDocuments({ seen: { $ne: true } })).toBe(0);
				},
				{ timeout: 60_000, interval: 500 },
			);
		/** The worker takes each row off once its work is done. */
		const nothingWaits = () => vi.waitFor(async () => expect(await waits()).toEqual([]), { timeout: 60_000 });
		/** The worker's safety net, a little later than it looks at anything. */
		const safetyNet = () =>
			reconcileMediaJobs({
				waiting: new MongoMediaWaitingWorkRepository(),
				jobs: second,
				now: () => new Date(Date.now() + LOST_JOB_GRACE_MS + 1_000),
			});
		const startWorker = () => {
			const queue = { enqueue: async () => undefined };
			// What the other cases left in this Redis is not looked at here.
			const note = (run: (job: never) => Promise<unknown>) => async (job: MediaJob) => {
				if ('assetId' in job && !own.has(job.assetId)) return;
				const outcome = await run(job as never);
				done.push([job.type, outcome]);
				return outcome;
			};
			const everything = {
				reprocess: note(({ assetId }: { assetId: string }) =>
					processMediaAsset(photoWorker(photos, queue), { assetId, reprocess: true }),
				),
				purge: note(async ({ urls }: { urls: string[] }) => urls),
				'page-warm': note(async ({ pageType }: { pageType: string }) => pageType),
				'delete-objects': note((job: Extract<MediaJob, { type: 'delete-objects' }>) =>
					deleteFiles(
						{
							assets: photos,
							emailPictures: new MongoEmailPictureRepository(),
							storage: { deleteMany: async (keys) => keys.forEach((key) => stored.delete(key)) },
							cdn: { purge: async () => undefined } as never,
							queue,
							now: () => new Date(),
						},
						job,
					),
				),
			};
			const withRows = rowsGoWithTheirJobs(
				everything as unknown as MediaJobHandlers,
				new MongoWaitingMessageRepository(),
				() => undefined,
			);
			const handlers = new Proxy(withRows, {
				get: (all, type: keyof MediaJobHandlers) => all[type] ?? (async () => undefined),
			});
			worker = startMediaWorker({ connection: REDIS, concurrency: 4, handlers });
		};
		const workerDid = async (type: MediaJob['type'], times: number) => {
			const found = () => done.filter(([one]) => one === type).map(([, outcome]) => outcome);
			await vi.waitFor(() => expect(found().length).toBeGreaterThanOrEqual(times), { timeout: 60_000 });
			return found();
		};

		beforeAll(async () => {
			redis = await redisGate();
			process.env.REDIS_HOST = redis.config.host;
			process.env.REDIS_PORT = String(redis.config.port);
			process.env.REDIS_DB = String(redis.config.db);
			app = await bootOn(DATABASE);
			await new MongoMediaProfileRepository().insertMissing(SEEDED_MEDIA_PROFILES);
			const storage = app.get<StoragePort>(STORAGE_PORT, { strict: false });
			vi.spyOn(storage, 'setVisibility').mockResolvedValue(undefined);
			vi.spyOn(storage, 'getUrl').mockImplementation((key) => `https://cdn.example.test/${key}`);
			second = new BullMqMediaJobQueue(redis.config, REDIS_ANSWER);
		}, 240_000);
		afterAll(async () => {
			await worker?.close();
			await second?.close();
			await shutDown(app);
			await redis?.shut();
		});
		beforeEach(async () => {
			await worker?.close();
			worker = null;
			done = [];
			own = new Set();
			await WaitingMessageModel.deleteMany({});
		});

		it('saves the versions of sixty photos after one wait, and each is asked for once when Redis is back', async () => {
			const ids = await Promise.all(Array.from({ length: 60 }, () => photo()));
			await redis.shut();
			expect(await quickly(() => askForSquares(ids))).toMatchObject({ photos: 60, added: 60 });
			const making = async () =>
				(await photos.findManyByIds(ids)).flatMap((one) => one.versions ?? []).map(({ state }) => state);
			expect(await making()).toEqual(ids.map(() => 'making'));
			// The next request in the same outage doesn't wait either.
			const next = await photo();
			expect(await quickly(() => askForSquares([next]))).toMatchObject({ added: 1 });

			// Redis is back: the same copy's next job goes through, with no restart.
			await redis.openAgain();
			const first = await photo();
			await vi.waitFor(
				async () => {
					const retried = await photo();
					await askForSquares([retried]);
					expect(await inQueue(retried)).toBe('live');
				},
				{ timeout: 60_000, interval: 500 },
			);
			await askForSquares([first]);
			expect(await inQueue(first)).toBe('live');
			// The safety net finds the others by their own record, and finds nothing more to do the second time.
			await safetyNet();
			expect(new Set(await Promise.all([...ids, next].map(inQueue)))).toEqual(new Set(['live']));
			expect(await safetyNet()).toMatchObject({ remade: 0, requeued: 0 });
		});

		it('answers as saved wherever the record says that it waits', async () => {
			const [plain, cropped] = [await photo(), await photo({ width: 4000, height: 3000 })];
			const upload = await photo({ processing: { state: 'awaiting_upload' } as never });
			await redis.shut();
			const library = service(app, MediaLibraryService);
			await quickly(() => service(app, MediaService).finalize({ type: 'admin', id: OWNER_ID }, upload));
			expect((await asset(upload)).processing.state).toBe('queued');
			const cut = await quickly(() => library.cut(OWNER_ID, plain, { x: 0, y: 0, width: 0.2, height: 0.15 }));
			expect((await asset(cut.id)).processing.state).toBe('queued');
			const zip = await quickly(() =>
				service(app, MediaZipsService).create(OWNER_ID, {
					onceKey: randomUUID(),
					fileIds: [plain],
					folderIds: [],
				} as never),
			);
			expect(zip.state).toBe('adding');
			await askForSquares([cropped]);
			const making = await photos.findById(cropped);
			await photos.change(cropped, {
				versions: making?.versions?.map((one) => ({ ...one, fill: 'crop' as const, state: 'ready' as const })),
			});
			const replacing = service(app, MediaReplaceService);
			expect(await quickly(() => replacing.setFocal(OWNER_ID, cropped, { x: 0.5, y: 0.2 }))).toMatchObject({
				phase: 'queued',
			});
			// None of them needs a row.
			expect(await waits()).toEqual([]);
			await redis.openAgain();
			await vi.waitFor(async () => expect(await second.isReachable()).toBe(true), { timeout: 60_000 });
			await safetyNet();
			const jobs: MediaJob[] = [
				{ type: 'process', assetId: upload },
				{ type: 'cut', assetId: cut.id },
				{ type: 'zip', zipId: zip.id },
				{ type: 'replace', assetId: cropped },
			];
			for (const job of jobs) expect(await second.jobState(job)).toEqual({ state: 'live' });
		});

		it('refuses what saves nothing after one wait, and leaves no line of it in the edit log', async () => {
			const id = await photo();
			await redis.shut();
			await quickly(() => expect(service(app, YouTubeService).refreshNow()).rejects.toThrow('Redis'));
			await quickly(() => expect(service(app, MediaService).reprocess(OWNER_ID, id)).rejects.toThrow('Redis'));
			const lines = () => AuditLogModel.countDocuments({ action: 'media.asset.reprocess', entityId: id });
			expect(await lines()).toBe(0);
			await redis.openAgain();
			await vi.waitFor(() => service(app, MediaService).reprocess(OWNER_ID, id), {
				timeout: 60_000,
				interval: 500,
			});
			expect(await lines()).toBe(1);
		});

		it('keeps what no record tells of beside the save, and a second time it does nothing', async () => {
			const list = await photo({ kind: 'file', originalFormat: 'application/pdf', derivatives: [] });
			const named = await photo();
			const dropped = await photo({
				purpose: 'review',
				visibility: 'private',
				uploadedBy: { type: 'customer', id: BUYER },
			});
			const files = [...stored].filter((key) => key.includes(dropped));
			await reviews.create(
				Review.parse({
					id: 'rev_after_saves',
					productId: 'prd_none',
					userId: BUYER,
					orderId: 'ord_none',
					rating: 5,
					body: 'Lovely',
					imageAssetIds: [dropped],
				}),
			);
			const builder = service(app, PageBuilderService);
			await builder.saveSettings(OWNER_ID, 'home', {
				expectedUpdatedAt: null,
				title: { en: 'Sarees', bn: 'শাড়ি' },
				description: { en: 'Woven', bn: 'বোনা' },
				heading: { en: 'Saha Textile', bn: 'সাহা টেক্সটাইল' },
				headingShown: false,
				shareImage: null,
			} as never);
			const { layout } = await builder.createLayout(OWNER_ID, 'home', {
				name: 'Puja',
				start: 'blank',
				copyOf: null,
				template: null,
				bringPictures: false,
			});
			const title = { en: 'Join us', bn: 'যোগ দিন' };
			const letter = PageSection.parse({ id: 'sec_letter', type: 'newsletter', title });
			const { draft } = await builder.saveDraft(OWNER_ID, layout.id, {
				sections: [letter],
				expectedDraftId: null,
			});

			await redis.shut();
			await quickly(() => service(app, MediaLibraryService).setFileVisibility(OWNER_ID, list, 'private'));
			expect((await asset(list)).visibility).toBe('private');
			await quickly(() =>
				service(app, MediaService).updateText(OWNER_ID, named, { slug: 'blue', asRead: { slug: 'red' } }),
			);
			await quickly(() =>
				service(app, ReviewsService).update(BUYER, 'rev_after_saves', {
					rating: 4,
					title: null,
					body: 'Lovely still',
					imageAssetIds: [],
				}),
			);
			expect(await photos.findById(dropped)).toBeNull();
			const live = await quickly(() =>
				service(app, PageGoLiveService).goLive(
					OWNER_ID,
					layout.id,
					{
						expectedDraftId: draft?.id ?? '',
						from: null,
						until: null,
						handBackTo: null,
						whenReady: false,
					} as never,
					owner.permissions,
				),
			);
			expect(live.state).toBe('live');
			expect((await waits()).sort()).toEqual(['delete-objects', 'page-warm', 'purge', 'reprocess']);
			const rows = await WaitingMessageModel.find({}).lean().exec();

			await redis.openAgain();
			await untilHandedOver();
			// The queue has them, and they are not done yet.
			expect(await waits()).toHaveLength(4);
			startWorker();
			expect((await workerDid('purge', 1))[0]).toEqual([`https://cdn.example.test/media/${list}/original.jpg`]);
			expect((await workerDid('delete-objects', 1))[0]).toMatchObject({ deleted: files.length });
			expect(files.filter((key) => stored.has(key))).toEqual([]);
			expect((await workerDid('reprocess', 1))[0]).toMatchObject({ status: 'ready' });
			expect((await workerDid('page-warm', 1))[0]).toBe('home');
			const after = await asset(named);
			expect(after.derivatives.every((one) => one.storageKey.includes('/blue-'))).toBe(true);

			await nothingWaits();

			// Every row once more, as if the worker had stopped before it took it off.
			await WaitingMessageModel.create(rows);
			await untilHandedOver();
			await workerDid('delete-objects', 2);
			await nothingWaits();
			expect(done.filter(([type]) => type === 'reprocess')).toHaveLength(1);
			expect(await asset(named)).toEqual(after);
		});

		it('does what Redis took and then lost, as when it comes back empty', async () => {
			const list = await photo({ kind: 'file', originalFormat: 'application/pdf', derivatives: [] });
			const named = await photo();
			const lost = vi
				.spyOn(app.get<MediaJobQueuePort>(MEDIA_JOB_QUEUE, { strict: false }), 'enqueue')
				.mockResolvedValue(undefined);
			await service(app, MediaLibraryService).setFileVisibility(OWNER_ID, list, 'private');
			await service(app, MediaService).updateText(OWNER_ID, named, { slug: 'blue', asRead: { slug: 'red' } });
			expect(lost).toHaveBeenCalledTimes(2);
			lost.mockRestore();
			expect(await WaitingMessageModel.countDocuments({ seen: true })).toBe(2);
			startWorker();
			// An hour later the round looks at both again.
			await untilHandedOver();
			expect((await workerDid('purge', 1))[0]).toEqual([`https://cdn.example.test/media/${list}/original.jpg`]);
			expect((await workerDid('reprocess', 1))[0]).toMatchObject({ status: 'ready' });
			await nothingWaits();
			expect((await asset(named)).derivatives.every((one) => one.storageKey.includes('/blue-'))).toBe(true);
		});
	},
);

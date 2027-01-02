import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoMediaAssetRepository,
	MongoProductRepository,
	MongoWaitingMessageRepository,
	ProductModel,
	WaitingMessageModel,
} from '@saha-textile/adapters-db-mongo';
import { BullMqMediaJobQueue, type MediaJobHandlers, startMediaWorker } from '@saha-textile/adapters-queue-bullmq';
import { AdminAttributeWrite, MediaAsset, type Product, ProductMerchandisingWrite } from '@saha-textile/contracts';
import { dropUnusedCut, type DropCutOutcome, type ProcessOutcome, processMainPhoto } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { WaitingMediaJobs } from '../src/infra/waiting-media-jobs';
import { WaitingMessages } from '../src/infra/waiting-messages';
import { rowsGoWithTheirJobs } from '../src/worker/waiting-rows';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { photoWorker } from './photo-worker';
import { REDIS, redisGate } from './redis-gate';
import { wholeRound } from './waiting-messages-copy';

/**
 * A product or an attribute is saved while Redis is away, on the whole API, the replica set and a real Redis: the save
 * goes through, what it asks of the image worker waits beside it, and the worker does it once when Redis is back.
 *
 * - A product's first photo gets the main photo's sizes, and a swatch cut that a save replaced goes.
 * - A copy that stops right after the save, or can't write the request down, leaves no photo without its sizes.
 * - A job handed over twice does nothing the second time.
 *
 *   RUN_REDIS_IT=1 node scripts/secrets/test-login.mjs run saha_textile_redis_away_test -- pnpm --filter @saha-textile/api exec vitest run test/product-save-redis-away-replica-set.test.ts
 */
const DATABASE = 'saha_textile_redis_away_test';
const { tant } = CATALOGUE;

describe.skipIf(!canRun() || process.env.RUN_REDIS_IT !== '1')(
	'a save while Redis is away',
	{ timeout: 180_000 },
	() => {
		let app: NestFastifyApplication;
		let redis: Awaited<ReturnType<typeof redisGate>>;
		let worker: ReturnType<typeof startMediaWorker> | null = null;
		/** What the image worker did, by photo; `nothing` when a photo was asked for again and had its sizes. */
		let done: Array<[string, DropCutOutcome | ProcessOutcome['status'] | 'nothing']>;
		const photos = new MongoMediaAssetRepository();
		const queue = { enqueue: async () => undefined };

		const photo = async (over: Partial<MediaAsset> = {}): Promise<string> => {
			const id = `med_${randomUUID()}`;
			await photos.create(
				MediaAsset.parse({
					id,
					kind: 'image',
					purpose: 'product',
					originalStorageKey: `originals/${id}.jpg`,
					originalFormat: 'image/jpeg',
					originalByteSize: 5,
					width: 3000,
					height: 4000,
					slug: 'red-saree',
					processing: { state: 'ready' },
					status: 'live',
					uploadedBy: { type: 'admin', id: OWNER_ID },
					displayName: 'Red saree.jpg',
					...over,
				}),
			);
			return id;
		};
		const rolesOf = async (id: string) => (await photos.findById(id))?.derivatives.map((file) => file.role) ?? [];
		const addonPrice = async () =>
			((await new MongoProductRepository().findById(tant.productId, 'admin')) as Product).addonPriceINR;
		const firstPhotoIs = (id: string) =>
			ProductModel.updateOne(
				{ _id: tant.productId },
				{ $set: { media: { gallery: [id], compound: [], altOverrides: {}, versions: {} } } },
			);
		/** The product form, saved with this price as an add-on. */
		const save = (addonPriceINR: number) =>
			service(app, CatalogService).updateMerchandising(
				tant.productId,
				ProductMerchandisingWrite.parse({
					sku: tant.sku,
					status: 'live',
					featured: false,
					madeToOrder: false,
					estimatedDeliveryText: null,
					lowStockThreshold: null,
					pinnedBadges: [],
					hiddenBadges: [],
					addonPriceINR,
					shipping: { weightGrams: 600, lengthCm: null, widthCm: null, heightCm: null },
					hsnCode: tant.hsn,
					variants: [
						{
							id: tant.variantId,
							sku: tant.sku,
							quantity: 0,
							available: true,
							mrpINR: null,
							sellingINR: tant.priceINR,
							weightGrams: null,
							lengthCm: null,
							widthCm: null,
							heightCm: null,
							barcode: null,
							hsnCode: null,
						},
					],
				}),
				OWNER_ID,
			);
		const colour = (swatchAssetId: string, read: string | null) =>
			AdminAttributeWrite.parse({
				expectedUpdatedAt: read,
				code: 'color',
				label: { en: 'Colour' },
				terms: [{ code: 'red', slug: 'red', label: { en: 'Red' }, swatchAssetId }],
			});

		const waits = async () =>
			(await WaitingMessageModel.find({}).sort({ _id: 1 }).lean().exec()).map((row) => row._id);
		/** The round of two API copies at the same moment, once every hold is over. */
		const rounds = async () => {
			await WaitingMessageModel.updateMany({}, { $set: { heldUntil: new Date(0) } });
			const mine = service(app, WaitingMessages);
			const other = new WaitingMessages(new MongoWaitingMessageRepository());
			new WaitingMediaJobs(other, second, photos);
			await Promise.all([mine.round(wholeRound), other.round(wholeRound)]);
		};
		let second: BullMqMediaJobQueue;
		/** Rounds until the queue has every job, as they go on by themselves every 20 seconds. */
		const untilHandedOver = () =>
			vi.waitFor(
				async () => {
					await rounds();
					expect(await WaitingMessageModel.countDocuments({ seen: { $ne: true } })).toBe(0);
				},
				{ timeout: 60_000, interval: 500 },
			);
		const startWorker = () => {
			worker = startMediaWorker({
				connection: REDIS,
				concurrency: 2,
				// Each row goes once its work is done.
				handlers: rowsGoWithTheirJobs(
					{
						reprocess: async ({ assetId }: { assetId: string }) => {
							const outcome = await processMainPhoto(photoWorker(photos, queue), { assetId });
							const nothing = outcome.status === 'ready' && !outcome.rendered;
							done.push([assetId, nothing ? 'nothing' : outcome.status]);
							return outcome;
						},
						'drop-cut': async ({ assetId }: { assetId: string }) => {
							const storage = { getUrl: (key: string) => key };
							done.push([assetId, await dropUnusedCut({ assets: photos, storage, queue }, { assetId })]);
						},
					} as unknown as MediaJobHandlers,
					new MongoWaitingMessageRepository(),
					() => undefined,
				),
			});
		};
		const doneWith = (id: string) => done.filter(([photoId]) => photoId === id).map(([, outcome]) => outcome);
		const workerIsIdle = async () => {
			await vi.waitFor(async () => expect(await idle()).toBe(true), { timeout: 60_000, interval: 200 });
		};
		const idle = async () => {
			const seen = done.length;
			await new Promise((later) => setTimeout(later, 1_000));
			return done.length === seen && seen > 0;
		};

		beforeAll(async () => {
			redis = await redisGate();
			process.env.REDIS_HOST = redis.config.host;
			process.env.REDIS_PORT = String(redis.config.port);
			process.env.REDIS_DB = String(redis.config.db);
			app = await bootOn(DATABASE);
			await addCatalogue();
			second = new BullMqMediaJobQueue(redis.config, { answerWithinMs: 2_000 });
		}, 240_000);
		afterAll(async () => {
			await second?.close();
			await shutDown(app);
			await redis?.shut();
		});
		beforeEach(async () => {
			vi.restoreAllMocks();
			await worker?.close();
			worker = null;
			done = [];
			await WaitingMessageModel.deleteMany({});
		});

		it('goes through, and the first photo gets the main photo’s sizes once Redis is back', async () => {
			const id = await photo();
			await firstPhotoIs(id);
			await redis.shut();
			const began = Date.now();
			await save(101);
			expect(Date.now() - began).toBeLessThan(15_000);
			expect(await addonPrice()).toBe(101);
			expect(await waits()).toEqual([`media_job:primary:${id}`]);
			// The round looks again and again meanwhile, and loses nothing.
			await rounds();
			expect(await waits()).toEqual([`media_job:primary:${id}`]);

			await redis.openAgain();
			await untilHandedOver();
			startWorker();
			await workerIsIdle();
			// What was refused while Redis was away may still arrive once it is back: that makes nothing more.
			const [first, ...later] = doneWith(id);
			expect(first).toBe('ready');
			expect(later.filter((outcome) => outcome !== 'nothing')).toEqual([]);
			expect(await photos.findById(id)).toMatchObject({ servesAsPrimary: true });
			expect(await rolesOf(id)).toContain('share');

			// Saved again, the photo has them and nothing is asked for.
			await save(102);
			expect(await waits()).toEqual([]);
			await workerIsIdle();
			expect(doneWith(id).filter((outcome) => outcome !== 'nothing')).toEqual(['ready']);
		});

		it('asks once for a photo that two people save at the same moment', async () => {
			const id = await photo();
			await firstPhotoIs(id);
			await Promise.all([save(103), save(104)]);
			await untilHandedOver();
			startWorker();
			await workerIsIdle();
			expect(doneWith(id)).toEqual(['ready']);
			// The later save's row is looked at again an hour later, and the photo stays as it is.
			const made = await photos.findById(id);
			await rounds();
			await vi.waitFor(async () => expect(await waits()).toEqual([]), { timeout: 60_000 });
			expect((await photos.findById(id))?.derivatives).toEqual(made?.derivatives);
		});

		it('loses no photo when its copy stops right after the save', async () => {
			const id = await photo();
			await firstPhotoIs(id);
			vi.spyOn(WaitingMediaJobs.prototype, 'send').mockResolvedValueOnce(undefined);
			await save(105);
			expect(await waits()).toEqual([`media_job:primary:${id}`]);
			await untilHandedOver();
			startWorker();
			await workerIsIdle();
			expect(doneWith(id)).toEqual(['ready']);
		});

		it('saves nothing when the request can’t be written down', async () => {
			await firstPhotoIs(await photo());
			const before = await addonPrice();
			vi.spyOn(MongoWaitingMessageRepository.prototype, 'add').mockRejectedValueOnce(new Error('no answer'));
			await expect(save(106)).rejects.toThrow('no answer');
			expect([await addonPrice(), await waits()]).toEqual([before, []]);
		});

		it('deletes a swatch cut that a value replaced meanwhile, and a second request for it finds it gone', async () => {
			const cutFrom = { assetId: await photo(), region: { x: 0, y: 0, width: 0.1, height: 0.1 } };
			const [old, next] = [await photo({ cutFrom }), await photo({ cutFrom })];
			const taxonomy = service(app, TaxonomyService);
			await taxonomy.saveAttribute(colour(old, null), OWNER_ID);
			const read = (await taxonomy.listAttributes()).find(({ code }) => code === 'color');
			await redis.shut();
			await taxonomy.saveAttribute(colour(next, read?.updatedAt as string), OWNER_ID);
			expect(await waits()).toEqual([`media_job:drop-cut:${old}`]);
			const rows = await WaitingMessageModel.find({}).lean().exec();
			await redis.openAgain();
			await untilHandedOver();
			// Asked for a second time before the worker came to it.
			await WaitingMessageModel.create(rows.map((row) => ({ ...row, _id: `${row._id}:2`, request: 'second' })));
			await untilHandedOver();
			startWorker();
			await workerIsIdle();
			// Once Redis is back, what was asked of it meanwhile arrives as well: none of it does more.
			// Two of them may run side by side, so one deletes it and the others find it gone, in any order.
			expect(doneWith(old).filter((outcome) => outcome === 'dropped')).toHaveLength(1);
			expect(new Set(doneWith(old).filter((outcome) => outcome !== 'dropped'))).toEqual(new Set(['gone']));
			expect(await photos.findById(old)).toBeNull();
			expect(await photos.findById(next)).not.toBeNull();
		});
	},
);

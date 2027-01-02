import { MediaAsset, ProductDraft } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { listPhotosOfDrafts } from '../src/migrations/photos-of-product-drafts';
import { ProductDraftModel } from '../src/models/index';
import { MongoLanguageCoverageRepository } from '../src/repositories/language-coverage.repository';
import { MEDIA_OWNER_REGISTRY, type MediaOwnerEntry } from '../src/repositories/media-owner-registry';
import { MongoMediaAssetRepository } from '../src/repositories/media.repository';
import { MongoProductDraftRepository } from '../src/repositories/product-draft.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Every place that can name a photo (`MEDIA_OWNER_REGISTRY`), asked the way Media asks: is this photo used, where, and
 * which photos are used at all. One record of each kind names a photo of its own.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/every-place-of-a-photo.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_photo_places`;

/** The lists on the way to a photo; every other step is a part of the record itself. */
const LISTS = new Set(['lines', 'rows', 'attachments', 'settlements', 'returns', 'terms', 'optionGroups']);
const nested = (path: string, photo: string): Record<string, unknown> => {
	const [first, ...rest] = path.split('.') as [string, ...string[]];
	const inner = rest.length ? nested(rest.join('.'), photo) : /Ids$|^gallery$/.test(first) ? [photo] : photo;
	return { [first]: LISTS.has(first) ? [inner] : inner };
};
const placeOf = (entry: MediaOwnerEntry) => `${entry.model.modelName}.${entry.path}`;

describe.skipIf(!hasMongoEnv() || !ownDatabase)('every place of a photo (rs0)', () => {
	const assets = new MongoMediaAssetRepository();
	const drafts = new MongoProductDraftRepository();
	const places = MEDIA_OWNER_REGISTRY.map((entry, at) => ({ entry, id: `rec_${at}`, photo: `med_place_${at}` }));
	const draft = (id: string, form: Record<string, unknown>): ProductDraft =>
		ProductDraft.parse({
			id,
			kind: 'new',
			productId: null,
			title: 'Red saree',
			imageAssetId: null,
			form,
			changes: [],
			toFix: 0,
			baseSavedAt: null,
			createdBy: 'adm_1',
			updatedBy: 'adm_1',
			createdAt: '2027-01-02T05:00:00.000Z',
			updatedAt: '2027-01-02T05:00:00.000Z',
		});
	/** Variant pictures as the product form keeps them: under a key for each variant. */
	const variants = (...photos: string[]) => ({
		state: { images: { variants: Object.fromEntries(photos.map((photo, at) => [`v${at}`, { image: photo }])) } },
	});
	/** One record that names `photo` at this place, with what must be unique, and words only the office may read. */
	const keep = async ({ entry, id }: (typeof places)[number], photo: string) => {
		const row: Record<string, unknown> = {};
		for (const [key, options] of entry.model.schema.indexes())
			if (options.unique) for (const field of Object.keys(key)) if (!field.includes('.')) row[field] = id;
		await insertRaw(entry.model as never, {
			...row,
			number: id,
			name: 'A supplier’s name',
			key: `key of ${id}`,
			...nested(entry.path, photo),
			_id: id,
		});
	};
	const listOf = async (id: string) =>
		(await ProductDraftModel.findById(id).lean<{ assetIds?: string[] }>().exec())?.assetIds;

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
		for (const model of new Set(MEDIA_OWNER_REGISTRY.map((entry) => entry.model))) await model.createIndexes();
	}, 240_000);
	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	});

	it('no place answers for a photo while its collection is empty', async () => {
		expect(await assets.countReferences('med_asked')).toBe(0);
		expect((await assets.whereUsed(['med_asked'])).size).toBe(0);
	});

	describe('with one record of each kind', () => {
		beforeAll(async () => {
			for (const place of places) await keep(place, place.photo);
		}, 60_000);

		// Each collection holds a record now, which names another photo than the one asked for. A path that is dropped from
		// the filter counts every record of its collection, and no count takes another one back: 0 is 0 at every place.
		it('no place answers for a photo that only another record could name', async () => {
			expect(await assets.countReferences('med_nowhere')).toBe(0);
			expect((await assets.whereUsed(['med_nowhere'])).size).toBe(0);
		});

		it('each one is counted as a use, by the one record that names the photo', async () => {
			const found: Record<string, number> = {};
			for (const { entry, photo } of places) found[placeOf(entry)] = await assets.countReferences(photo);
			expect(found).toEqual(Object.fromEntries(places.map(({ entry }) => [placeOf(entry), 1])));
		});

		it('no photo in use is offered as unused', async () => {
			expect((await assets.referencedIds()).sort()).toEqual(places.map(({ photo }) => photo).sort());
		});

		it('names each record; of a paper of the office only what it is and its id', async () => {
			const used = await assets.whereUsed([...places.map(({ photo }) => photo), 'med_nowhere']);
			for (const { entry, id, photo } of places) {
				const says = {
					name: `${entry.owner} · key of ${id}`,
					id: `${entry.owner} · ${id}`,
					nothing: entry.owner,
				};
				expect(used.get(photo), placeOf(entry)).toEqual([says[entry.says]]);
			}
			expect(used.size).toBe(places.length);
		});

		it('finds a paper’s photo by its index, without reading the other papers', async () => {
			const read: Record<string, number> = {};
			for (const { entry } of places) {
				if (entry.says !== 'id') continue;
				for (const filter of [{ $in: ['med_nowhere'] }, 'med_nowhere', { $gte: 'med_x', $lt: 'med_y' }]) {
					const plan = await entry.model.collection
						.find({ [entry.path]: filter } as never)
						.explain('executionStats');
					const { totalDocsExamined } = plan['executionStats'] as { totalDocsExamined: number };
					if (totalDocsExamined) read[placeOf(entry)] = totalDocsExamined;
				}
			}
			expect(read).toEqual({});
		});

		it('sees inside a step a record the step has just written', async () => {
			await new MongoTransactionManager()
				.withTransaction(async () => {
					await drafts.save(draft('draft_step', variants('med_step')));
					expect(await assets.countReferences('med_step')).toBe(1);
					expect([...(await assets.whereUsed(['med_step'])).keys()]).toEqual(['med_step']);
					throw new Error('taken back');
				})
				.catch((error: Error) => expect(error.message).toBe('taken back'));
			expect(await assets.countReferences('med_step')).toBe(0);
		});

		it('asks for the words of photos the shop shows, never of papers, drafts or logos', async () => {
			for (const { photo } of places)
				await assets.create(
					MediaAsset.parse({
						id: photo,
						kind: 'image',
						originalFormat: 'image/jpeg',
						originalByteSize: 1,
						slug: photo.replaceAll('_', '-'),
					}),
				);
			const missing = new Set(await new MongoLanguageCoverageRepository().missingIds('photos', 'bn'));
			const silent = places.filter(({ entry }) => !entry.words);
			expect(silent.length).toBeGreaterThan(30);
			expect(silent.filter(({ photo }) => missing.has(photo)).map(({ entry }) => placeOf(entry))).toEqual([]);
			// A product’s photos count once it is live, as before.
			const order = places.find(({ entry }) => placeOf(entry) === 'Order.lines.imageAssetId');
			expect(missing.has(order?.photo as string)).toBe(true);
		});

		it('a draft’s save lists the photos of its variants, and the next one what the form holds then', async () => {
			await drafts.save(draft('draft_1', variants('med_front', 'med_back', 'med_front')));
			expect(await listOf('draft_1')).toEqual(['med_front', 'med_back']);
			expect((await assets.whereUsed(['med_back'])).get('med_back')).toEqual(['product draft photos · draft_1']);
			const saved = await drafts.save(draft('draft_1', variants('med_front')));
			expect(saved).not.toHaveProperty('assetIds');
			expect(await listOf('draft_1')).toEqual(['med_front']);
			expect(await assets.countReferences('med_back')).toBe(0);
			await drafts.remove('draft_1');
			expect(await assets.countReferences('med_front')).toBe(0);
		});

		it('step 0159 lists the photos of the drafts saved before, once, and leaves a draft saved meanwhile alone', async () => {
			await ProductDraftModel.deleteMany({});
			const older = async (id: string, form: unknown) => {
				await drafts.save(draft(id, {}));
				await ProductDraftModel.collection.updateOne({ _id: id } as never, {
					$set: { form },
					$unset: { assetIds: 1 },
				});
			};
			await older('draft_old', variants('med_front', 'med_back'));
			await older('draft_bare', null);
			const before = await ProductDraftModel.findById('draft_old').lean().exec();
			expect(await assets.countReferences('med_back')).toBe(0);
			expect(await listPhotosOfDrafts()).toBe('2 product drafts list their photos now');
			expect(await ProductDraftModel.findById('draft_old').lean().exec()).toEqual({
				...before,
				assetIds: ['med_front', 'med_back'],
			});
			expect(await listOf('draft_bare')).toEqual([]);
			expect(await assets.countReferences('med_back')).toBe(1);
			expect(await listPhotosOfDrafts()).toBe('0 product drafts list their photos now');

			// One whose form a person saves between the step's reading and its writing.
			await older('draft_open', variants('med_first'));
			const write = ProductDraftModel.updateOne.bind(ProductDraftModel);
			const spy = vi.spyOn(ProductDraftModel, 'updateOne').mockImplementationOnce(((...args: unknown[]) => ({
				exec: async () => {
					await drafts.save({
						...draft('draft_open', variants('med_second')),
						updatedAt: '2027-01-02T06:00:00.000Z',
					});
					return (write as (...all: unknown[]) => { exec: () => Promise<unknown> })(...args).exec();
				},
			})) as never);
			expect(await listPhotosOfDrafts()).toBe('0 product drafts list their photos now');
			spy.mockRestore();
			expect(await listOf('draft_open')).toEqual(['med_second']);
			await older('draft_last', variants('med_last'));
			expect(await listPhotosOfDrafts()).toBe('1 product draft lists its photos now');
		});
	});
});

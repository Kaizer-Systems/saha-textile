import { randomUUID } from 'node:crypto';

import { PictureRef, ProductVariant } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { fillVariantPictureVersions } from '../src/migrations/variant-picture-version';
import { ProductVariantModel } from '../src/models/index';
import { MongoProductVariantRepository } from '../src/repositories/merchandising.repository';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Audit 2 A-32: a variant whose picture was set before 17 Nov 2026 (09c04ae34) has no
 * `media.primaryVersionId` key, and the admin product page answered 500 for it because the
 * picture shape allows an empty version but not a missing one.
 *
 * The adapter reads a missing key as none, the model writes the key on every new or re-saved picture, and release
 * step 0027 writes it on the old rows.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_c_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/variant-picture-version.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a variant picture saved before its version key existed (A-32)', () => {
	const productId = `prd_a32_${randomUUID().slice(0, 8)}`;
	const repo = new MongoProductVariantRepository();
	let n = 0;

	/** A row as it is stored, written straight to the collection so nothing fills it in. */
	const stored = (over: Record<string, unknown> = {}) => {
		n += 1;
		return {
			_id: `${productId}_v${n}`,
			productId,
			sku: `${productId.toUpperCase()}-${n}`,
			status: 'live',
			optionSelections: [{ attributeCode: 'size', termCode: `t${n}` }],
			optionSelectionHash: `size:t${n}`,
			isBaseVariant: false,
			priceINR: 1200,
			compareAtPriceINR: null,
			salePriceINR: null,
			stock: { tracked: true, quantity: 2, held: 0, reserved: 0, lowStockThreshold: null, allowBackorder: false },
			...over,
		};
	};

	/** The admin product page's picture for a variant, built as `CatalogService.adminDetail` builds it. */
	const pagePicture = (variant: ProductVariant) =>
		variant.media?.primaryAssetId
			? PictureRef.parse({ assetId: variant.media.primaryAssetId, versionId: variant.media.primaryVersionId })
			: null;

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		await ProductVariantModel.collection.deleteMany({ productId });
		await disconnectMongo();
	});

	it('reads a missing picture version as none, which the page and the variant contract both take', async () => {
		const legacy = stored({ media: { primaryAssetId: 'med_old' } });
		await insertRaw(ProductVariantModel, legacy);

		const variant = await repo.findById(legacy._id, 'admin');

		expect(variant?.media).toEqual({ primaryAssetId: 'med_old', primaryVersionId: null });
		// The adapter hands over the whole shape: parsing adds nothing it left out.
		expect(ProductVariant.parse(variant).media).toEqual(variant?.media);
		expect(pagePicture(variant as ProductVariant)).toEqual({ assetId: 'med_old', versionId: null });
	});

	it('keeps a chosen version, an emptied picture, and a row with no picture as they are', async () => {
		const chosen = stored({ media: { primaryAssetId: 'med_new', primaryVersionId: 'product.white' } });
		const emptied = stored({ media: { primaryAssetId: null, primaryVersionId: null } });
		const none = stored();
		const nulled = stored({ media: null });
		for (const row of [chosen, emptied, none, nulled]) await insertRaw(ProductVariantModel, row);

		const byId = new Map((await repo.listForProduct(productId, 'admin')).map((row) => [row.id, row]));

		expect(byId.get(chosen._id)?.media).toEqual({ primaryAssetId: 'med_new', primaryVersionId: 'product.white' });
		expect(pagePicture(byId.get(chosen._id) as ProductVariant)).toEqual({
			assetId: 'med_new',
			versionId: 'product.white',
		});
		expect(byId.get(emptied._id)?.media).toEqual({ primaryAssetId: null, primaryVersionId: null });
		expect(byId.get(none._id)?.media).toBeUndefined();
		expect(byId.get(nulled._id)?.media).toBeUndefined();
		for (const row of byId.values()) expect(() => ProductVariant.parse(row)).not.toThrow();
	});

	it('maps the free-form profiles key by key, a missing key as none', async () => {
		const shippingProfile = { weightGrams: 450, lengthCm: 30, widthCm: 20, heightCm: 4 };
		const taxProfile = { hsnCode: '5407', taxClassId: 'tax_5' };
		const full = stored({ shippingProfile, taxProfile });
		const partial = stored({ shippingProfile: { weightGrams: 450 }, taxProfile: { hsnCode: '5407' } });
		const empty = stored({ shippingProfile: {}, taxProfile: {} });
		const nulled = stored({ shippingProfile: null, taxProfile: null });
		for (const row of [full, partial, empty, nulled]) await insertRaw(ProductVariantModel, row);

		const byId = new Map((await repo.listForProduct(productId, 'admin')).map((row) => [row.id, row]));
		const none = { weightGrams: null, lengthCm: null, widthCm: null, heightCm: null };

		expect(byId.get(full._id)).toMatchObject({ shippingProfile, taxProfile });
		expect(byId.get(partial._id)).toMatchObject({
			shippingProfile: { ...none, weightGrams: 450 },
			taxProfile: { hsnCode: '5407', taxClassId: null },
		});
		expect(byId.get(empty._id)).toMatchObject({
			shippingProfile: none,
			taxProfile: { hsnCode: null, taxClassId: null },
		});
		expect(byId.get(nulled._id)?.shippingProfile).toBeUndefined();
		expect(byId.get(nulled._id)?.taxProfile).toBeUndefined();
		for (const id of [full._id, partial._id, empty._id, nulled._id]) {
			const row = byId.get(id) as ProductVariant;
			const parsed = ProductVariant.parse(row);
			expect([parsed.shippingProfile, parsed.taxProfile]).toEqual([row.shippingProfile, row.taxProfile]);
		}
	});

	/** The row exactly as MongoDB holds it. */
	const raw = (id: string) => ProductVariantModel.collection.findOne({ _id: id } as never);

	it('stores the version key as none on every new or re-saved picture, whichever way it is written', async () => {
		const legacy = stored({ media: { primaryAssetId: 'med_old' } });
		const partial = stored({ media: { primaryAssetId: 'med_old' } });
		const bulk = stored({ media: { primaryAssetId: 'med_old' } });
		for (const row of [legacy, partial, bulk]) await insertRaw(ProductVariantModel, row);

		// The product form's save: read through the adapter, written back through it.
		await repo.save((await repo.findById(legacy._id, 'admin')) as ProductVariant);
		// Writes that name only the picture still store the key.
		await ProductVariantModel.updateOne({ _id: partial._id }, { $set: { media: { primaryAssetId: 'med_new' } } });
		await ProductVariantModel.bulkWrite([
			{ updateOne: { filter: { _id: bulk._id }, update: { $set: { media: { primaryAssetId: 'med_new' } } } } },
		]);
		const created = stored({ media: { primaryAssetId: 'med_new' } });
		await ProductVariantModel.create(created);
		const plain = stored();
		await ProductVariantModel.create(plain);

		expect((await raw(legacy._id))?.media).toEqual({ primaryAssetId: 'med_old', primaryVersionId: null });
		for (const id of [partial._id, bulk._id, created._id]) {
			expect((await raw(id))?.media).toEqual({ primaryAssetId: 'med_new', primaryVersionId: null });
		}
		// A variant made without a picture still has none.
		expect((await raw(plain._id))?.media).toBeUndefined();
	});

	it('release step 0027 writes the missing key once, leaves every other row alone, and a second run writes nothing', async () => {
		const old = new Date('2026-11-01T00:00:00.000Z');
		const oldA = stored({ media: { primaryAssetId: 'med_a' }, updatedAt: old });
		const oldB = stored({ media: { primaryAssetId: 'med_b' }, updatedAt: old });
		const chosen = stored({
			media: { primaryAssetId: 'med_c', primaryVersionId: 'product.white' },
			updatedAt: old,
		});
		const emptied = stored({ media: { primaryAssetId: null, primaryVersionId: null } });
		const none = stored();
		const nulled = stored({ media: null });
		for (const row of [oldA, oldB, chosen, emptied, none, nulled]) await insertRaw(ProductVariantModel, row);
		const pictured = { media: { $type: 'object' } };
		const missing = await ProductVariantModel.collection.countDocuments({
			...pictured,
			'media.primaryVersionId': { $exists: false },
		});
		const carried = await ProductVariantModel.collection.countDocuments({
			...pictured,
			'media.primaryVersionId': { $exists: true },
		});
		const total = await ProductVariantModel.collection.countDocuments({});
		expect(missing).toBeGreaterThanOrEqual(2);

		const plural = (count: number) => `${count} ${count === 1 ? 'variant' : 'variants'}`;
		await expect(fillVariantPictureVersions()).resolves.toBe(
			`wrote "no version chosen" on ${plural(missing)} whose picture was set before 17 Nov 2026; ${plural(carried)} already had it`,
		);

		for (const [id, assetId] of [
			[oldA._id, 'med_a'],
			[oldB._id, 'med_b'],
		]) {
			const now = await raw(id as string);
			expect(now?.media).toEqual({ primaryAssetId: assetId, primaryVersionId: null });
			expect(now?.updatedAt).toEqual(old);
		}
		expect((await raw(chosen._id))?.media).toEqual({ primaryAssetId: 'med_c', primaryVersionId: 'product.white' });
		expect((await raw(chosen._id))?.updatedAt).toEqual(old);
		expect((await raw(emptied._id))?.media).toEqual({ primaryAssetId: null, primaryVersionId: null });
		expect(await raw(none._id)).not.toHaveProperty('media');
		expect((await raw(nulled._id))?.media).toBeNull();
		expect(await ProductVariantModel.collection.countDocuments({})).toBe(total);

		await expect(fillVariantPictureVersions()).resolves.toBe(
			`wrote "no version chosen" on 0 variants whose picture was set before 17 Nov 2026; ${plural(missing + carried)} already had it`,
		);
	});

	it('names one variant in the singular', async () => {
		// Whatever else this database holds already carries the key once the step has run.
		await fillVariantPictureVersions();
		await insertRaw(ProductVariantModel, stored({ media: { primaryAssetId: 'med_one' } }));
		await expect(fillVariantPictureVersions()).resolves.toMatch(/^wrote "no version chosen" on 1 variant whose /);
	});
});

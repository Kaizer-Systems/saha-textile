import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	MongoProductBundleRepository,
	MongoProductRepository,
	MongoStockReadRepository,
	ProductBundleModel,
	ProductModel,
} from '@saha-textile/adapters-db-mongo';
import { AdminAttributeWrite, type Product } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogService } from '../src/catalog/catalog.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { bootOn, canRun, gstin, OWNER_ID, service, shutDown } from './accuracy/boot';
import { buy } from './accuracy/buying';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneStore, supplierOf } from './accuracy/one-store';

/**
 * A step that changes one thing of a product leaves the rest as it stands at that moment, also what another person
 * saved since the product was read: on the whole API and the replica set.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_product_fields_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/product-fields-kept-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_product_fields_test';
const { tant, kurta, banarasi } = CATALOGUE;

describe.skipIf(!canRun())('a step that changes one thing of a product', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let storeId = '';
	let supplierId = '';
	const products = new MongoProductRepository();
	const product = async (id: string) => (await products.findById(id, 'admin')) as Product;
	const takenOff = async (id: string) => service(app, CatalogService).takeOff(await product(id), OWNER_ID);
	const bought = (item: { variantId: string }, number: string, quantity: number) =>
		buy(app, {
			supplierId,
			locationId: storeId,
			number,
			date: '2026-08-10',
			lines: [{ variantId: item.variantId, quantity, unitPriceINR: 500 }],
		});

	/** Does `change` once, right after the call numbered `at` has read, before its caller goes on. */
	const after = (at: number, change: () => Promise<unknown>) => {
		let calls = 0;
		return async <T>(read: () => Promise<T>): Promise<T> => {
			calls += 1;
			const mine = calls === at;
			const found = await read();
			if (mine) await change();
			return found;
		};
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		({ storeId } = await oneStore(app, '2026-04-01'));
		await addCatalogue();
		// Both had goods before, so what comes in now is "back in stock", and the follow-up reads their stock again.
		await ProductModel.updateMany(
			{ _id: { $in: [tant.productId, banarasi.productId] } },
			{ $set: { lifetimeUnitsReceived: 3 } },
		);
		supplierId = (
			await supplierOf(app, 'Phulia Weavers', {
				kind: 'regular',
				gstin: gstin('19', 'AAACP1234A'),
				pan: 'AAACP1234A',
			})
		).id;
	}, 240_000);
	afterAll(() => shutDown(app));
	beforeEach(() => vi.restoreAllMocks());

	it('leaves a product off the shop that was taken off while a value of its attribute was renamed', async () => {
		const fabric = (label: string) =>
			AdminAttributeWrite.parse({
				code: 'fabric',
				label: { en: 'Fabric' },
				terms: [{ code: 'cotton', slug: 'cotton', label: { en: label } }],
			});
		await service(app, TaxonomyService).saveAttribute(fabric('Cotton'), OWNER_ID);
		await ProductModel.updateMany(
			{ _id: { $in: [tant.productId, kurta.productId] } },
			{
				$set: {
					optionGroups: [
						{
							attributeCode: 'fabric',
							label: { en: 'Fabric' },
							semanticRole: 'filter_only',
							displayStyle: 'rectangle',
							terms: [{ code: 'cotton', label: { en: 'Cotton' } }],
						},
					],
				},
			},
		);
		// The first list tells which values are used, the second finds the products the name is copied to.
		const meanwhile = after(2, () => takenOff(kurta.productId));
		const real = MongoProductRepository.prototype.list;
		vi.spyOn(MongoProductRepository.prototype, 'list').mockImplementation(function (
			this: MongoProductRepository,
			filter,
		) {
			return meanwhile(() => real.call(this, filter));
		});
		await service(app, TaxonomyService).saveAttribute(fabric('Handloom cotton'), OWNER_ID);

		for (const id of [tant.productId, kurta.productId])
			expect((await product(id)).optionGroups[0]?.terms[0]?.label.en).toBe('Handloom cotton');
		expect((await product(tant.productId)).status).toBe('live');
		expect(await product(kurta.productId)).toMatchObject({
			status: 'disabled',
			lifecycle: { disabledAt: expect.any(String) },
		});
	});

	/** The follow-up of a posted entry: the first reading is the one before it posts, the second the one after. */
	const whileFollowedUp = (change: () => Promise<unknown>) => {
		const meanwhile = after(2, change);
		const real = MongoStockReadRepository.prototype.variantsOfProduct;
		vi.spyOn(MongoStockReadRepository.prototype, 'variantsOfProduct').mockImplementation(function (
			this: MongoStockReadRepository,
			id,
		) {
			return meanwhile(() => real.call(this, id));
		});
	};

	it('leaves a product off the shop that was taken off while its goods came in', async () => {
		whileFollowedUp(() => takenOff(tant.productId));
		await bought(tant, 'PF-1', 5);
		expect(await product(tant.productId)).toMatchObject({
			status: 'disabled',
			lifecycle: { disabledAt: expect.any(String) },
			lifetimeUnitsReceived: 3 + 5,
		});
	});

	it('counts the pieces of two entries that come in at once', async () => {
		whileFollowedUp(() => bought(banarasi, 'PF-3', 4));
		await bought(banarasi, 'PF-2', 6);
		expect((await product(banarasi.productId)).lifetimeUnitsReceived).toBe(3 + 6 + 4);
	});

	describe('Go Live', () => {
		/** The kurta off the shop, and what somebody saves while the checks look at it. Nothing stops it: other tests' work. */
		const offTheShop = async (duringTheChecks: () => Promise<unknown>) => {
			await ProductModel.updateOne(
				{ _id: kurta.productId },
				{ $set: { status: 'disabled', basePriceINR: kurta.priceINR, lifetimeUnitsReceived: 0 } },
			);
			const meanwhile = after(1, duringTheChecks);
			return vi
				.spyOn(service(app, ProductBuilderService), 'gapsFor')
				.mockImplementation(() => meanwhile(async () => []));
		};
		const live = () => service(app, ProductBuilderService).goLive(kurta.productId, OWNER_ID);

		it('keeps a price saved, and units that came in, while it was being checked', async () => {
			const checked = await offTheShop(async () => {
				await ProductModel.updateOne(
					{ _id: kurta.productId },
					{ $set: { basePriceINR: 2_950 }, $inc: { lifetimeUnitsReceived: 7 } },
				);
			});
			expect(await live()).toEqual({ live: true, gaps: [] });
			expect(await product(kurta.productId)).toMatchObject({
				status: 'live',
				basePriceINR: 2_950,
				lifetimeUnitsReceived: 7,
			});
			// What was saved meanwhile was checked too, before it went on the shop.
			expect(checked).toHaveBeenCalledTimes(2);
		});

		it('keeps what was saved to a set meanwhile', async () => {
			await offTheShop(async () => undefined);
			await ProductModel.updateOne({ _id: kurta.productId }, { $set: { type: 'bundle' } });
			await ProductBundleModel.create({
				_id: 'bdl_pf',
				productId: kurta.productId,
				status: 'draft',
				pricing: { methodId: 'bpm_fixed_price' },
			});
			vi.spyOn(service(app, ProductBuilderService), 'bundleGaps').mockResolvedValue([]);
			const meanwhile = after(1, () =>
				ProductBundleModel.updateOne({ _id: 'bdl_pf' }, { $set: { dearerReason: 'Hand-tied tassels' } }).exec(),
			);
			const real = MongoProductBundleRepository.prototype.findByProductId;
			vi.spyOn(MongoProductBundleRepository.prototype, 'findByProductId').mockImplementation(function (
				this: MongoProductBundleRepository,
				id,
				audience,
			) {
				return meanwhile(() => real.call(this, id, audience));
			});
			expect((await live()).live).toBe(true);
			expect(await ProductBundleModel.findById('bdl_pf').lean().exec()).toMatchObject({
				status: 'live',
				dearerReason: 'Hand-tied tassels',
			});
		});
	});
});

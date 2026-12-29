import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CategoryModel,
	CategoryPlacementModel,
	MongoCategoryPlacementRepository,
	MongoCategoryRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSupplierItemCodeRepository,
	ProductModel,
	ProductVariantModel,
} from '@saha-textile/adapters-db-mongo';
import {
	AdminCategoryWrite,
	BundleDetailsWrite,
	DraftProductFromLine,
	type Product,
	ProductBulkWrite,
	ProductCreate,
	ProductMerchandisingWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BundleAdminService } from '../src/catalog/bundles/bundle-admin.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { ProductBulkService } from '../src/catalog/product-bulk.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { PurchaseItemsService } from '../src/purchasing/purchase-items.service';
import { bootOn, canRun, OWNER_ID, refusal, service, shutDown } from './accuracy/boot';

/**
 * A category is deleted only while nothing stands under it and no product is filed in it, also when either is saved at
 * the same moment, on the whole API and the replica set. Every way a category comes to be named is raced against the
 * delete, each of the two first once.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_category_delete_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/category-delete-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_category_delete_test';

/** Lets one step stand still until the other is done. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

describe.skipIf(!canRun())('a category deleted', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let round = 0;
	const categories = new MongoCategoryRepository();
	const placements = new MongoCategoryPlacementRepository();
	const products = new MongoProductRepository();
	const variants = new MongoProductVariantRepository();
	const product = async (id: string) => (await products.findById(id, 'admin')) as Product;
	const claims = async (id: string) =>
		(await CategoryModel.findById(id).lean<{ claims?: number }>().exec())?.claims ?? 0;
	const addresses = async (id: string) =>
		(await placements.listForCategory(id))
			.map((row) => `${row.isCanonical ? 'main' : 'second'} ${row.pathSlugs.join('/')}`)
			.sort();

	const form = (name: string, over: Record<string, unknown> = {}) =>
		AdminCategoryWrite.parse({
			name: { en: name },
			description: {},
			seoTitle: {},
			seoDescription: {},
			slug: `${name.toLowerCase()}-${round}`,
			parentId: null,
			alsoUnder: [],
			...over,
		});
	const save = (id: string | null, ...given: Parameters<typeof form>) =>
		service(app, TaxonomyService).saveCategory(id, form(...given), OWNER_ID);
	const added = async (...given: Parameters<typeof form>) => (await save(null, ...given)).id;
	const remove = (id: string) => service(app, TaxonomyService).deleteCategory(id, OWNER_ID);

	/** A new product from a supplier's bill, a draft filed in the category. */
	const drafted = async (name: string, categoryId: string, over: Record<string, unknown> = {}) => {
		const made = await service(app, PurchaseItemsService).createDraftProduct(
			DraftProductFromLine.parse({
				name: `${name} ${round}`,
				categoryId,
				sellingPriceINR: 500,
				supplierItemCode: null,
				skuPrefix: 'CDL-',
				...over,
			}),
			OWNER_ID,
		);
		return made!.productId;
	};
	/** The product's form saved with these categories. */
	const filed = async (productId: string, categoryIds: string[]) => {
		const { slug, sku, title } = await product(productId);
		const [row] = await variants.listForProduct(productId, 'admin');
		const size = { weightGrams: null, lengthCm: null, widthCm: null, heightCm: null };
		return service(app, CatalogService).updateMerchandising(
			slug,
			ProductMerchandisingWrite.parse({
				sku,
				status: 'disabled',
				featured: false,
				madeToOrder: false,
				estimatedDeliveryText: null,
				lowStockThreshold: null,
				pinnedBadges: [],
				hiddenBadges: [],
				addonPriceINR: null,
				shipping: size,
				hsnCode: null,
				variants: [
					{
						...size,
						id: row!.id,
						sku: row!.sku,
						mrpINR: null,
						sellingINR: 500,
						quantity: 0,
						available: true,
						barcode: null,
						hsnCode: null,
					},
				],
				content: {
					title: { en: title.en },
					shortDescription: {},
					description: {},
					metaTitle: {},
					metaDescription: {},
					categoryIds,
					optionGroups: [],
					imageMode: 'simple',
					gallery: [],
					compound: [],
					altOverrides: {},
				},
			}),
			OWNER_ID,
		);
	};
	const aSet = async () =>
		(
			await service(app, ProductBuilderService).create(
				ProductCreate.parse({ type: 'bundle', sku: 'given-by-the-server', title: { en: `Set ${round}` } }),
				OWNER_ID,
			)
		).id;
	/** The set's own page saved with these categories. */
	const setFiled = (id: string, categoryIds: string[]) =>
		service(app, BundleAdminService).saveDetails(
			id,
			BundleDetailsWrite.parse({
				title: { en: `Set ${round}` },
				shortDescription: {},
				description: {},
				categoryIds,
				seo: { title: {}, description: {} },
				faqEnabled: false,
				featured: false,
				showOnShop: false,
				lowStockThreshold: null,
			}),
			OWNER_ID,
		);

	/**
	 * Each way a category comes to be named. `ready` makes what names it and answers the save that does, and what of it is
	 * there afterwards. `keeps` is what the delete is refused for once that save is through, `refused` what the save is
	 * refused for once the category is gone, and `without` what is then there.
	 */
	const WAYS = [
		{
			way: 'a category put under it',
			ready: async (id: string) => {
				const child = await added('Child');
				return { name: () => save(child, 'Child', { parentId: id }), after: () => addresses(child) };
			},
			keeps: 'Move or delete its child categories first',
			refused: 'The parent category does not exist',
			named: () => [`main parent-${round}/child-${round}`],
			without: () => [`main child-${round}`],
		},
		{
			way: 'a category that also appears under it',
			ready: async (id: string) => {
				const other = await added('Other');
				return { name: () => save(other, 'Other', { alsoUnder: [id] }), after: () => addresses(other) };
			},
			keeps: 'category_is_second_parent',
			refused: 'The parent category does not exist',
			named: () => [`main other-${round}`, `second parent-${round}/other-${round}`],
			without: () => [`main other-${round}`],
		},
		{
			way: 'a product’s form',
			ready: async (id: string) => {
				const home = await added('Home');
				const saree = await drafted('Saree', home);
				return {
					name: () => filed(saree, [home, id]),
					after: async () => (await product(saree)).categoryIds.map((at) => (at === id ? 'it' : 'home')),
				};
			},
			keeps: 'Move its products to another category first',
			refused: 'product_category_missing',
			named: () => ['home', 'it'],
			without: () => ['home'],
		},
		{
			way: 'a set’s page',
			ready: async (id: string) => {
				const set = await aSet();
				return {
					name: () => setFiled(set, [id]),
					after: async () => (await product(set)).categoryIds.map(() => 'it'),
				};
			},
			keeps: 'Move its products to another category first',
			refused: 'product_category_missing',
			named: () => ['it'],
			without: () => [],
		},
		{
			way: 'a new product from a bill’s line',
			ready: async (id: string) => {
				const supplier = `sup_${round}`;
				return {
					name: () => drafted('Bill', id, { supplierId: supplier, supplierItemCode: 'BL-1' }),
					// All of it, or nothing of it: the product, its variant and the supplier's own code for it.
					after: async () => {
						const made = await ProductModel.find({ 'title.en': `Bill ${round}` }).lean<
							Array<{ _id: string }>
						>();
						const code = await new MongoSupplierItemCodeRepository().findVariant(supplier, 'BL-1');
						return [
							...made.map(() => 'product'),
							...(code ? ['code'] : []),
							...((await ProductVariantModel.exists({ _id: code ?? 'none' })) ? ['variant'] : []),
						];
					},
				};
			},
			keeps: 'Move its products to another category first',
			refused: 'category_not_found',
			named: () => ['product', 'code', 'variant'],
			without: () => [],
		},
	];

	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterAll(() => shutDown(app));
	beforeEach(() => {
		vi.restoreAllMocks();
		round += 1;
	});

	it.each(WAYS)('stays when it is named meanwhile by $way, though the delete had found nothing', async (one) => {
		const id = await added('Parent');
		const { name, after } = await one.ready(id);
		const [looked, saved] = [gate(), gate()];
		const real = MongoCategoryPlacementRepository.prototype.listForCategory;
		// The delete's own call, right after everything it looks for.
		vi.spyOn(MongoCategoryPlacementRepository.prototype, 'listForCategory').mockImplementationOnce(async function (
			this: MongoCategoryPlacementRepository,
			categoryId,
		) {
			looked.open();
			await saved.opened;
			return real.call(this, categoryId);
		});
		const deleting = refusal(remove(id));
		await Promise.race([looked.opened, deleting]);
		await name();
		saved.open();
		expect(await deleting).toBe(one.keeps);
		expect(await after()).toEqual(one.named());
		expect(await addresses(id)).toEqual([`main parent-${round}`]);
		expect(await AuditLogModel.countDocuments({ action: 'catalog.category.delete', entityId: id })).toBe(0);
	});

	it.each(WAYS)('refuses $way that had found it there, and nothing of that is saved', async (one) => {
		const id = await added('Parent');
		const { name, after } = await one.ready(id);
		const [looked, deleted] = [gate(), gate()];
		const real = MongoCategoryRepository.prototype.hold;
		vi.spyOn(MongoCategoryRepository.prototype, 'hold').mockImplementationOnce(async function (
			this: MongoCategoryRepository,
			...given
		) {
			looked.open();
			await deleted.opened;
			return real.apply(this, given);
		});
		const naming = refusal(name());
		await Promise.race([looked.opened, naming]);
		await remove(id);
		deleted.open();
		expect(await naming).toBe(one.refused);
		expect(await categories.findById(id)).toBeNull();
		expect(await after()).toEqual(one.without());
	});

	it('is deleted once when Delete is pressed twice, with one line in the edit log', async () => {
		const id = await added('Twice');
		const both = await Promise.allSettled([remove(id), remove(id)]);
		expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(both.find((one) => one.status === 'rejected')?.reason).toMatchObject({
			message: `Category not found: ${id}`,
		});
		expect(await addresses(id)).toEqual([]);
		expect(await AuditLogModel.countDocuments({ action: 'catalog.category.delete', entityId: id })).toBe(1);
	});

	it('names the categories that also appear under it, its child categories first, and goes once both are away', async () => {
		const id = await added('Festive');
		const everyday = await added('Everyday');
		const second = { parentId: everyday, alsoUnder: [id] };
		const silk = await added('Silk', { ...second, displayOrder: 1 });
		const cotton = await added('Cotton', { ...second, displayOrder: 2 });
		const child = await added('Child', { parentId: id });
		expect(await refusal(remove(id))).toBe('Move or delete its child categories first');
		await remove(child);
		await expect(remove(id)).rejects.toMatchObject({
			response: { issues: [{ code: 'category_is_second_parent', params: { names: 'Silk, Cotton' } }] },
		});
		await save(silk, 'Silk', { parentId: everyday });
		await expect(remove(id)).rejects.toMatchObject({ response: { issues: [{ params: { names: 'Cotton' } }] } });
		await save(cotton, 'Cotton', { parentId: everyday });
		await remove(id);
		expect(await CategoryPlacementModel.countDocuments({ pathCategoryIds: id })).toBe(0);
		expect(await addresses(silk)).toEqual([`main everyday-${round}/silk-${round}`]);
	});

	it('lets go of a place left behind under a category deleted earlier when what stands there is saved', async () => {
		const gone = await added('Gone');
		const silk = await added('Silk', { alsoUnder: [gone] });
		await CategoryModel.deleteOne({ _id: gone }).exec();
		await CategoryPlacementModel.deleteMany({ categoryId: gone }).exec();
		const listed = (await service(app, TaxonomyService).listCategories()).find((row) => row.id === silk);
		expect(listed?.alsoUnder).toEqual([gone]);
		// Its form sends the list as it read it.
		await save(silk, 'Silk', { alsoUnder: listed!.alsoUnder });
		expect(await addresses(silk)).toEqual([`main silk-${round}`]);
		expect(await refusal(save(silk, 'Silk', { alsoUnder: [gone] }))).toBe('The parent category does not exist');
	});

	it('is held once by a save that files a product in it, and never by one that leaves its categories alone', async () => {
		const [home, other] = [await added('Home'), await added('Other')];
		const saree = await drafted('Saree', home);
		expect([await claims(home), await claims(other)]).toEqual([1, 0]);
		await filed(saree, [home]);
		expect([await claims(home), await claims(other)]).toEqual([1, 0]);
		await filed(saree, [home, other]);
		expect([await claims(home), await claims(other)]).toEqual([1, 1]);
		await filed(saree, [other]);
		expect([await claims(home), await claims(other)]).toEqual([1, 1]);
	});

	it('is held by two copies of many products at one moment, and both finish', async () => {
		const home = await added('Home');
		const originals: string[] = [];
		for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) originals.push(await drafted(name, home));
		const copied = (ids: string[]) =>
			service(app, ProductBulkService).duplicate(ProductBulkWrite.parse({ ids }), OWNER_ID);
		const [first, second] = await Promise.all([copied(originals.slice(0, 3)), copied(originals.slice(3))]);
		const rows = [...first.rows, ...second.rows];
		expect(rows.map((row) => row.outcome)).toEqual(Array.from({ length: 6 }, () => 'done'));
		for (const row of rows) expect((await product(row.copyId as string)).categoryIds).toEqual([home]);
		// Six products made, six copies: each held it once.
		expect(await claims(home)).toBe(12);
	});

	it('is left out of a copy whose original still names it after it is gone', async () => {
		const [home, gone] = [await added('Home'), await added('Gone')];
		const saree = await drafted('Saree', home);
		await ProductModel.updateOne({ _id: saree }, { $set: { categoryIds: [gone, home] } }).exec();
		await CategoryModel.deleteOne({ _id: gone }).exec();
		const { rows } = await service(app, ProductBulkService).duplicate(
			ProductBulkWrite.parse({ ids: [saree] }),
			OWNER_ID,
		);
		expect(rows).toMatchObject([{ outcome: 'done' }]);
		expect((await product(rows[0]!.copyId as string)).categoryIds).toEqual([home]);
		// Its own form still saves, as it adds nothing.
		await filed(saree, [gone, home]);
		expect((await product(saree)).categoryIds).toEqual([gone, home]);
	});
});

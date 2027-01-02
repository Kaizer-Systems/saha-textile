import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CategoryModel,
	CategoryPlacementModel,
	DATA_MIGRATIONS,
	MongoProductRepository,
	MongoProductVariantRepository,
} from '@saha-textile/adapters-db-mongo';
import {
	AddonTemplateWrite,
	AdminCategoryWrite,
	BundleDetailsWrite,
	BundlePriceMethodWrite,
	type Product,
	ProductBulkTagsWrite,
	ProductBulkWrite,
	ProductBundleWrite,
	ProductCreate,
	ProductMerchandisingWrite,
	ProductTagWrite,
	SeoRedirectWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BundleAdminService } from '../src/catalog/bundles/bundle-admin.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { ProductBuilderService } from '../src/catalog/product-builder.service';
import { ProductBulkService } from '../src/catalog/product-bulk.service';
import { ProductTagsService } from '../src/catalog/product-tags.service';
import { TaxonomyService } from '../src/catalog/taxonomy.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { addCatalogue, CATALOGUE } from './accuracy/catalogue';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';
import { saveCategoryForm } from './category-form';

/**
 * A product's save, its copy, its going live, off the shop and out of the catalogue, a set, a category, a tag, an old
 * address and a stitching template are saved together with their line in the edit log, on the whole API and the replica
 * set (`oneWithItsLine`).
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_catalogue_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-catalogue-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_catalogue_test';
const TODAY = '2026-11-20';
const { tant, banarasi, kurta } = CATALOGUE;

describe.skipIf(!canRun())('a catalogue step and its line in the edit log', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const products = new MongoProductRepository();
	const variants = new MongoProductVariantRepository();
	const product = async (id: string) => (await products.findById(id, 'admin')) as Product;
	const catalog = () => service(app, CatalogService);
	const builder = () => service(app, ProductBuilderService);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		// Books in use: the tax rates a product's HSN is judged by are read from their templates.
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		// How a set may be priced, as every deployed database has it.
		await DATA_MIGRATIONS.find((row) => row.id.endsWith('bundle-price-methods'))?.up();
		await addCatalogue();
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('a product saved with a new price', async () => {
		const form = ProductMerchandisingWrite.parse({
			sku: tant.sku,
			status: 'live',
			featured: true,
			madeToOrder: false,
			estimatedDeliveryText: null,
			lowStockThreshold: null,
			pinnedBadges: [],
			hiddenBadges: [],
			addonPriceINR: null,
			shipping: { weightGrams: 450, lengthCm: null, widthCm: null, heightCm: null },
			hsnCode: tant.hsn,
			variants: [
				{
					id: tant.variantId,
					sku: tant.sku,
					mrpINR: null,
					sellingINR: 1_990,
					quantity: 0,
					available: true,
					weightGrams: null,
					lengthCm: null,
					widthCm: null,
					heightCm: null,
					barcode: null,
					hsnCode: null,
				},
			],
		});
		const { line } = await oneWithItsLine('catalog.product.save', () =>
			catalog().updateMerchandising('acc-tant', form, OWNER_ID),
		);
		expect((await variants.findBySku(tant.sku, 'admin'))?.priceINR).toBe(1_990);
		expect(line).toMatchObject({
			actorUserId: OWNER_ID,
			entityId: tant.productId,
			metadata: { sku: tant.sku, status: 'live', variants: [{ sku: tant.sku, priceINR: 1_990 }] },
			diffs: [expect.objectContaining({ before: 1_890, after: 1_990 })],
		});
	});

	it('a product copied, then deleted before it ever went live', async () => {
		const bulk = service(app, ProductBulkService);
		// Copying many answers each product's own row, so a copy that failed is read from its row.
		const copy = async () => {
			const { rows } = await bulk.duplicate(ProductBulkWrite.parse({ ids: [banarasi.productId] }), OWNER_ID);
			if (rows[0]?.outcome !== 'done') throw new Error('the line is refused, and the copy with it');
			return rows[0].copyId as string;
		};
		const copied = await oneWithItsLine('catalog.product.duplicate', copy);
		expect(copied.line).toMatchObject({
			entityId: copied.done,
			metadata: { from: banarasi.productId, sku: `${banarasi.sku}-C1` },
		});
		const twin = await product(copied.done);
		const deleted = await oneWithItsLine('catalog.product.delete', () => catalog().removeNeverLive(twin, OWNER_ID));
		expect(await products.findById(twin.id, 'admin')).toBeNull();
		expect(deleted.line).toMatchObject({ entityId: twin.id, metadata: { sku: twin.sku, title: twin.title.en } });
	});

	it('a product taken off the shop, put back on it, and ended for good', async () => {
		const off = await oneWithItsLine('catalog.product.take-off', async () =>
			catalog().takeOff(await product(kurta.productId), OWNER_ID),
		);
		expect(off.line).toMatchObject({ entityId: kurta.productId, metadata: { sku: kurta.sku } });
		// Whether it may go live (photo, words, prices) is another test's; here it may.
		const gaps = vi.spyOn(builder(), 'gapsFor').mockResolvedValue([]);
		const live = await oneWithItsLine('catalog.product.go-live', () => builder().goLive(kurta.productId, OWNER_ID));
		gaps.mockRestore();
		expect((await product(kurta.productId)).status).toBe('live');
		expect(live.line).toMatchObject({ entityId: kurta.productId, metadata: { sku: kurta.sku } });
		const ended = await oneWithItsLine('catalog.product.discontinue', () =>
			catalog().discontinue('acc-kurta', '/product/acc-tant', OWNER_ID),
		);
		expect(ended.line).toMatchObject({
			entityId: kurta.productId,
			metadata: { statusCode: 301, targetPath: '/product/acc-tant' },
		});
	});

	it('a set’s pieces and its page', async () => {
		const both = { en: 'Wedding set', bn: 'বিয়ের সেট' };
		const { id, slug } = await builder().create(
			ProductCreate.parse({ type: 'bundle', sku: 'given-by-the-server', title: both }),
			OWNER_ID,
		);
		const pieces = ProductBundleWrite.parse({
			levels: [
				{
					code: 'g',
					label: both,
					take: 1,
					source: { kind: 'items' },
					items: [{ productId: tant.productId, variantId: null, quantity: 1, priceInSetINR: null }],
					priceMode: 'difference',
				},
			],
			extras: [],
			pricing: {
				methodId: 'bpm_pieces_added_up',
				params: {},
				rules: [],
				combine: 'all',
				capAtSeparately: false,
				roundTo: 'one',
			},
			saleWindow: null,
			styledPhoto: null,
			dearerReason: null,
		});
		const set = await oneWithItsLine('catalog.bundle.save', () => builder().saveBundle(slug, pieces, OWNER_ID));
		expect(set.line).toMatchObject({
			entityId: id,
			metadata: { levels: 1, extras: 0, method: 'bpm_pieces_added_up' },
		});
		const page = BundleDetailsWrite.parse({
			title: both,
			shortDescription: {},
			description: {},
			categoryIds: ['cat_acc_sarees'],
			seo: { title: {}, description: {} },
			faqEnabled: false,
			featured: true,
			showOnShop: false,
			lowStockThreshold: null,
		});
		const saved = await oneWithItsLine('catalog.bundle.details', () =>
			service(app, BundleAdminService).saveDetails(slug, page, OWNER_ID),
		);
		expect(saved.line).toMatchObject({ entityId: id, metadata: { showOnShop: false } });
	});

	it('a category with a new HSN code, which its products take over', async () => {
		const body = AdminCategoryWrite.parse({
			name: { en: 'Sarees', bn: 'শাড়ি' },
			description: {},
			seoTitle: {},
			seoDescription: {},
			slug: 'acc-sarees',
			parentId: null,
			alsoUnder: [],
			hsnCode: '520851',
			returnable: true,
			updateProductsHsn: true,
		});
		const { line } = await oneWithItsLine('catalog.category.save', () =>
			saveCategoryForm(service(app, TaxonomyService), 'cat_acc_sarees', body),
		);
		expect((await product(tant.productId)).hsnCode).toBe('520851');
		expect(line).toMatchObject({
			entityId: 'cat_acc_sarees',
			metadata: {
				slug: 'acc-sarees',
				hsnFrom: tant.hsn,
				hsnTo: '520851',
				productsUpdated: expect.arrayContaining([tant.sku]),
			},
		});
	});

	it('a category deleted, with its place in the menu', async () => {
		const { id } = await service(app, TaxonomyService).saveCategory(
			null,
			AdminCategoryWrite.parse({
				name: { en: 'Empty' },
				description: {},
				seoTitle: {},
				seoDescription: {},
				slug: 'acc-empty',
				parentId: null,
				alsoUnder: [],
			}),
			OWNER_ID,
		);
		const { line } = await oneWithItsLine('catalog.category.delete', () =>
			service(app, TaxonomyService).deleteCategory(id, OWNER_ID),
		);
		expect(line).toMatchObject({ entityId: id, actorUserId: OWNER_ID, metadata: { slug: 'acc-empty' } });
		expect(await CategoryModel.findById(id).exec()).toBeNull();
		expect(await CategoryPlacementModel.countDocuments({ categoryId: id })).toBe(0);
	});

	it('a tag put on a product, and the tag deleted; pressed twice, one line', async () => {
		const tags = service(app, ProductTagsService);
		const tag = await tags.save(null, ProductTagWrite.parse({ name: 'Puja 2027' }), OWNER_ID);
		const body = ProductBulkTagsWrite.parse({ ids: [tant.productId], putOn: [tag.id] });
		const put = await oneWithItsLine('catalog.product_tag.bulk', () => tags.change(body, OWNER_ID));
		expect(put.line).toMatchObject({ metadata: { products: [tant.productId], putOn: [tag.id], takeOff: [] } });
		// Pressed again, no product changes: nothing is written, the line neither.
		const lines = () => AuditLogModel.countDocuments({ action: 'catalog.product_tag.bulk' });
		const had = await lines();
		expect((await tags.change(body, OWNER_ID)).rows[0]).toMatchObject({ outcome: 'skipped', reason: 'tags_same' });
		expect(await lines()).toBe(had);
		const deleted = await oneWithItsLine('catalog.product_tag.delete', () => tags.remove(tag.id, OWNER_ID));
		expect(deleted.line).toMatchObject({ entityId: tag.id, metadata: { name: 'Puja 2027', products: 1 } });
	});

	it('a way of pricing a set made, changed and taken out', async () => {
		const method = {
			code: 'half_off',
			name: { en: 'Half off', bn: 'অর্ধেক ছাড়' },
			help: { en: 'Half of the pieces’ prices', bn: 'কাপড়ের দামের অর্ধেক' },
			base: { kind: 'pieces' },
		};
		const sets = service(app, BundleAdminService);
		const made = await oneWithItsLine('catalog.bundle-method.create', () =>
			sets.createMethod(BundlePriceMethodWrite.parse(method), OWNER_ID),
		);
		const { id } = made.done;
		expect(made.line).toMatchObject({ actorUserId: OWNER_ID, entityId: id, metadata: { code: 'half_off' } });
		const changed = await oneWithItsLine('catalog.bundle-method.update', () =>
			sets.updateMethod(id, BundlePriceMethodWrite.parse({ ...method, active: false }), OWNER_ID),
		);
		expect(changed.line).toMatchObject({ entityId: id, metadata: { version: 2 } });
		expect(await sets.method(id)).toMatchObject({ active: false, version: 2 });
		const gone = await oneWithItsLine('catalog.bundle-method.delete', () => sets.deleteMethod(id, OWNER_ID));
		expect(gone.line).toMatchObject({ entityId: id, metadata: { code: 'half_off' } });
		await expect(sets.method(id)).rejects.toMatchObject({ status: 404 });
	});

	it('an old address sent to its new one, and a stitching template saved and taken out', async () => {
		const redirect = SeoRedirectWrite.parse({
			sourcePath: '/product/old-tant',
			statusCode: 301,
			targetPath: '/product/acc-tant',
			reason: 'manual',
			expectedUpdatedAt: null,
		});
		const saved = await oneWithItsLine('catalog.redirect.save', () => catalog().saveRedirect(redirect, OWNER_ID));
		expect(saved.line).toMatchObject({
			entityId: saved.done.id,
			metadata: { sourcePath: '/product/old-tant', statusCode: 301, targetPath: '/product/acc-tant' },
		});
		const blouse = AddonTemplateWrite.parse({
			code: 'blouse_plain',
			label: { en: 'Blouse' },
			priceINR: 500,
			expectedUpdatedAt: null,
		});
		const priced = await oneWithItsLine('catalog.addon-template.save', () =>
			catalog().saveAddonTemplate(blouse, OWNER_ID),
		);
		expect(priced.line).toMatchObject({ entityId: 'blouse_plain', metadata: { priceINR: 500 } });
		const removed = await oneWithItsLine('catalog.addon-template.remove', () =>
			catalog().removeAddonTemplate('blouse_plain', OWNER_ID),
		);
		expect(removed.line).toMatchObject({ entityId: 'blouse_plain', metadata: { code: 'blouse_plain' } });
	});
});

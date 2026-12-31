import {
	CouponModel,
	MongoCouponRepository,
	MongoProductRepository,
	MongoProductTagRepository,
	MongoShopEventRepository,
	MongoTransactionManager,
	ProductModel,
	ProductTagModel,
	ShopEventModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	takeDemoTagsOffProducts,
} from '@saha-textile/adapters-db-mongo';
import {
	BundleDetailsWrite,
	CouponWrite,
	Product,
	ProductMerchandisingWrite,
	ProductTagWrite,
	ProductVariant,
	ShopEventCreate,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce, type RaceResult } from '../../../scripts/test-support/race.mjs';
import { BundleAdminService } from '../src/catalog/bundles/bundle-admin.service';
import { CatalogService } from '../src/catalog/catalog.service';
import { ProductTagsService } from '../src/catalog/product-tags.service';
import { EventsAdminService } from '../src/events/events-admin.service';
import { CouponsService } from '../src/orders-setup/coupons.service';

/**
 * Staff's tags on products (owner, 2026-12-25), on the real replica set with a service of its own for each "copy":
 *
 * - one name is one tag, however many people add it at once and in whatever case and spaces;
 * - of two people renaming the copy they both opened, one is refused, and what holds the tag needs no write;
 * - a tag is deleted, or named by a sale, a launch, a coupon or a product, never both;
 * - tags for many products pressed twice change each product once;
 * - a whole product saved from an older copy never takes a tag off or puts one back;
 * - a product form or a set's Details open since before a tag was put on or taken off saves without undoing it;
 * - the shop's list neither filters by a tag nor finds a product by one;
 * - the step that takes the theme's demo tags off leaves staff's own, and may run twice.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/product-tags-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_product_tags';
// A busy machine takes longer than the usual five seconds over these.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 180_000 });

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const rule = { kind: 'percent' as const, value: 10, skuPrices: {} };

describe.runIf(hasMongoEnv())('tags on products, two copies at once (rs0)', () => {
	const tags = new MongoProductTagRepository();
	const products = new MongoProductRepository();
	const events = new MongoShopEventRepository();
	const coupons = new MongoCouponRepository();
	const transactions = new MongoTransactionManager();
	const catalog = { pricesMoved: vi.fn(async () => undefined), askForSearch: vi.fn(async () => undefined) };

	const copy = () => new ProductTagsService(tags, products, transactions, catalog as unknown as CatalogService, null);
	const eventsCopy = () =>
		new EventsAdminService(
			events,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			null,
			null,
			tags,
			transactions,
		);
	const couponsCopy = () => new CouponsService(coupons, null, transactions, tags);

	const codeOf = (error: unknown): string | undefined =>
		(error as { response?: { issues?: Array<{ code: string }> } }).response?.issues?.[0]?.code;
	const refusals = (ended: ReadonlyArray<RaceResult<unknown>>) =>
		ended.flatMap((row) => (row.ok ? [] : [codeOf(row.error)]));
	const add = (name: string) => copy().save(null, ProductTagWrite.parse({ name }), 'adm');
	const product = (id: string, tagIds: string[] = [], status: Product['status'] = 'live') =>
		products.save(
			Product.parse({
				id,
				type: 'simple',
				sku: id.toUpperCase(),
				slug: id,
				title: { en: `Saree ${id}` },
				basePriceINR: 1000,
				status,
				tags: tagIds,
			}),
		);
	const tagsOf = async (id: string) => (await products.findById(id, 'admin'))?.tags;

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([ProductTagModel.init(), ProductModel.init(), ShopEventModel.init(), CouponModel.init()]);
	});
	beforeEach(async () => {
		vi.clearAllMocks();
		for (const model of [ProductTagModel, ProductModel, ShopEventModel, CouponModel])
			await model.collection.deleteMany({});
	});
	afterAll(async () => {
		for (const model of [ProductTagModel, ProductModel, ShopEventModel, CouponModel])
			await model.collection.deleteMany({});
		await disconnectMongo();
	});

	it('makes one tag of one name added by several people at once, whatever its case and spaces', async () => {
		const names = ['Puja 2027', 'puja  2027', ' PUJA2027 ', 'Puja 2027'];
		const ended = await raceAtOnce(names.length, (index) => add(names[index] as string));
		expect(refusals(ended)).toEqual(['product_tag_name_taken', 'product_tag_name_taken', 'product_tag_name_taken']);
		expect(await ProductTagModel.countDocuments()).toBe(1);
	});

	it('takes one of two renames of the same copy, and everything that holds the tag shows it', async () => {
		const tag = await add('Slow movers');
		await product('p1', [tag.id]);
		const rename = (name: string) => copy().save(tag.id, { name, description: '', revision: tag.revision }, 'adm');
		const ended = await raceAtOnce(2, (index) => rename(index ? 'Clear out' : 'Old stock'));
		expect(refusals(ended)).toEqual(['product_tag_changed']);
		const [row] = (await copy().list({ sort: 'name', direction: 'asc', page: 1, pageSize: 20 })).items;
		expect(row).toMatchObject({ id: tag.id, products: 1, usedIn: [] });
		expect(['Clear out', 'Old stock']).toContain(row?.name);
		expect(await tagsOf('p1')).toEqual([tag.id]);
		expect(await tags.idsNamed('out')).toEqual(row?.name === 'Clear out' ? [tag.id] : []);
	});

	it('is deleted, or named by a sale, a launch, a coupon or a product, never both', async () => {
		const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
		const event = (type: 'sale' | 'launch', tagId: string) =>
			eventsCopy().create(
				ShopEventCreate.parse({
					type,
					name: 'Puja',
					title: { en: 'Puja' },
					message: { en: 'Puja' },
					startsAt: at(1),
					endsAt: type === 'sale' ? at(5) : null,
					...(type === 'sale' ? { sale: { tags: [{ tagId, rule }] } } : { launch: { tagIds: [tagId] } }),
				}),
				'adm',
			);
		const named: Record<string, (tagId: string, round: number) => Promise<unknown>> = {
			sale: (tagId) => event('sale', tagId),
			launch: (tagId) => event('launch', tagId),
			coupon: (tagId, round) =>
				couponsCopy().create(
					CouponWrite.parse({
						code: `CLEAR${round}`,
						title: 'Clear out',
						kind: 'percentOff',
						value: 10,
						scope: { kind: 'tags', tagIds: [tagId] },
					}),
					'adm',
				),
			product: (tagId) => copy().change({ ids: ['p1'], putOn: [tagId], takeOff: [], dryRun: false }, 'adm'),
		};
		await product('p1');
		for (const [kind, name] of Object.entries(named)) {
			for (let round = 0; round < 6; round += 1) {
				const tag = await add(`${kind} ${round}`);
				const [use, removed] = (await raceAtOnce(2, (index): Promise<unknown> =>
					index ? copy().remove(tag.id, 'adm') : name(tag.id, round),
				)) as [RaceResult<unknown>, RaceResult<unknown>];
				const gone = !(await tags.findById(tag.id));
				const uses = (await tags.uses([tag.id], new Date())).get(tag.id) ?? [];
				const onProduct = (await tagsOf('p1'))?.includes(tag.id) ?? false;
				// A product with the tag does not keep it from being deleted: it comes off.
				if (kind === 'product') expect([gone, onProduct]).not.toEqual([true, true]);
				else {
					expect([use.ok, removed.ok].filter(Boolean)).toHaveLength(1);
					expect(gone).toBe(removed.ok);
					expect(uses.map((row) => row.kind)).toEqual(gone ? [] : [kind]);
					expect(refusals([use, removed])).toEqual([
						gone ? (kind === 'coupon' ? 'product_tag_missing' : 'unknown_item') : 'product_tag_in_use',
					]);
				}
			}
		}
	}, 60_000);

	it('changes each product once when tags for many are pressed twice', async () => {
		const [puja, slow] = [await add('Puja 2027'), await add('Slow movers')];
		await product('p1', [slow.id]);
		await product('p2', [puja.id]);
		const body = { ids: ['p1', 'p2', 'gone'], putOn: [puja.id], takeOff: [slow.id], dryRun: false };
		const ended = await raceAtOnce(2, () => copy().change(body, 'adm'));
		const rows = ended.flatMap((row) => (row.ok ? row.value.rows : []));
		expect(rows.map((row) => `${row.id} ${row.outcome}`).sort()).toEqual([
			'gone refused',
			'gone refused',
			'p1 done',
			'p1 skipped',
			'p2 skipped',
			'p2 skipped',
		]);
		expect(await tagsOf('p1')).toEqual([puja.id]);
		expect(await tagsOf('p2')).toEqual([puja.id]);
		// Nothing here is in a sale, so no price is read again.
		expect(catalog.pricesMoved).not.toHaveBeenCalled();
	});

	it('keeps a tag put on after an older copy of the product was read', async () => {
		const [puja, slow] = [await add('Puja 2027'), await add('Slow movers')];
		const read = await product('p1', [slow.id]);
		await copy().change({ ids: ['p1'], putOn: [puja.id], takeOff: [slow.id], dryRun: false }, 'adm');
		await products.save({ ...read, featured: true });
		expect(await products.findById('p1', 'admin')).toMatchObject({ featured: true, tags: [puja.id] });
	});

	it('saves a form open since before a bulk change without undoing it: the product form and a set’s Details', async () => {
		const [puja, slow, window, photo] = [
			await add('Puja 2027'),
			await add('Slow movers'),
			await add('Front window'),
			await add('Shoot again'),
		];
		const row = ProductVariant.parse({
			id: 'v1',
			productId: 'p1',
			sku: 'P1',
			optionSelections: [{ attributeCode: 'size', termCode: 'free' }],
			optionSelectionHash: 'size:free',
			priceINR: 1000,
			status: 'live',
			stock: { tracked: true, quantity: 1, held: 0 },
		});
		const variants = { listForProduct: async () => [row], findBySku: async () => null, save: async () => row };
		const Catalog = CatalogService as unknown as new (...parts: unknown[]) => CatalogService;
		const nothing = new Array(18).fill(null);
		const sales = { changed: vi.fn(async () => undefined) };
		const catalogOf = () =>
			new Catalog(products, {}, variants, {}, null, null, transactions, ...nothing, tags, sales);
		await product('p1', [slow.id, photo.id]);
		await products.save(
			Product.parse({
				...(await products.findById('p1', 'admin')),
				id: 'set1',
				type: 'bundle',
				sku: 'SET1',
				slug: 'set1',
				tags: [slow.id, photo.id],
			}),
		);
		// Both forms are open here; then somebody else changes the tags of both products.
		const bulk = { ids: ['p1', 'set1'], putOn: [puja.id], takeOff: [slow.id], dryRun: false };
		await copy().change(bulk, 'adm');
		// The product form saves a price and nothing about tags; then puts one on and takes one off.
		const form = {
			sku: 'P1',
			status: 'live',
			featured: false,
			madeToOrder: false,
			estimatedDeliveryText: null,
			lowStockThreshold: null,
			pinnedBadges: [],
			hiddenBadges: [],
			addonPriceINR: null,
			shipping: { weightGrams: null, lengthCm: null, widthCm: null, heightCm: null },
			hsnCode: null,
			variants: [
				{
					id: 'v1',
					sku: 'P1',
					mrpINR: null,
					sellingINR: 900,
					quantity: 1,
					available: true,
					weightGrams: null,
					lengthCm: null,
					widthCm: null,
					heightCm: null,
					barcode: null,
					hsnCode: null,
				},
			],
		};
		await catalogOf().updateMerchandising('p1', ProductMerchandisingWrite.parse(form));
		expect(await tagsOf('p1')).toEqual([photo.id, puja.id]);
		const tagChange = { putOn: [window.id], takeOff: [photo.id] };
		await catalogOf().updateMerchandising('p1', ProductMerchandisingWrite.parse({ ...form, tagChange }));
		expect(await tagsOf('p1')).toEqual([puja.id, window.id]);
		// The set's Details, the same.
		const details = {
			title: { en: 'Wedding set' },
			shortDescription: {},
			description: {},
			categoryIds: [],
			seo: { title: {}, description: {} },
			faqEnabled: false,
			featured: false,
			showOnShop: true,
			lowStockThreshold: null,
		};
		const setsOf = () =>
			new BundleAdminService(catalogOf(), products, {} as never, {} as never, {} as never, {} as never);
		await setsOf().saveDetails('set1', BundleDetailsWrite.parse(details), null);
		expect(await tagsOf('set1')).toEqual([photo.id, puja.id]);
		await setsOf().saveDetails('set1', BundleDetailsWrite.parse({ ...details, tagChange }), null);
		expect(await tagsOf('set1')).toEqual([puja.id, window.id]);
	});

	it('answers staff by tag, and the shop never', async () => {
		const puja = await add('Puja 2027');
		await product('p1', [puja.id]);
		await product('p2');
		const ids = async (filter: Parameters<typeof products.list>[0]) =>
			(await products.list(filter)).items.map((row) => row.id).sort();
		const searchTagIds = await tags.idsNamed('puja');
		expect(await ids({ audience: 'admin', tagIds: [puja.id] })).toEqual(['p1']);
		expect(await ids({ audience: 'admin', search: 'puja', searchTagIds })).toEqual(['p1']);
		expect(await ids({ audience: 'public', tagIds: [puja.id] })).toEqual(['p1', 'p2']);
		expect(await ids({ audience: 'public', search: 'puja', searchTagIds })).toEqual([]);
		expect(await ids({ audience: 'public', search: puja.id })).toEqual([]);
	});

	it('takes the theme’s demo tags off once, and leaves staff’s own', async () => {
		const puja = await add('Puja 2027');
		await product('p1', ['fashions', puja.id, 'groceries']);
		await product('p2', ['groceries']);
		await product('p3', [puja.id]);
		expect(await takeDemoTagsOffProducts()).toBe('demo tags taken off 2 products');
		expect([await tagsOf('p1'), await tagsOf('p2'), await tagsOf('p3')]).toEqual([[puja.id], [], [puja.id]]);
		expect(await takeDemoTagsOffProducts()).toBe('no product has a demo tag');
	});
});

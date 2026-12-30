import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import {
	InventoryLedgerModel,
	LocationModel,
	LocationStockModel,
	MongoInventoryCostLayerRepository,
	MongoLocationRepository,
	MongoProductBundleRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSearchOutboxRepository,
	MongoStockHoldRepository,
	MongoStockMovement,
	MongoStockReadRepository,
	MongoTransactionManager,
	ProductBundleModel,
	ProductModel,
	ProductVariantModel,
	SearchOutboxModel,
	StockHoldModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import {
	Location,
	Order,
	Product,
	ProductBundle,
	ProductMerchandisingWrite,
	ProductVariant,
} from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { CatalogService } from '../src/catalog/catalog.service';
import { FollowedStockMovement } from '../src/infra/followed-stock-movement';
import { LocationsService } from '../src/locations/locations.service';
import { StockWriter } from '../src/purchasing/stock-writer';
import { composeBundleStockSync } from '../src/worker/bundle-stock-sync';
import { composeWebsiteStockSync } from '../src/worker/website-stock-sync';
import { meanwhile } from './accuracy/meanwhile';

/**
 * A set's stock is worked out from its pieces and kept on the set. Every stock move of a piece asks, in its own
 * transaction, for the sets holding it to be worked out again (`FollowedStockMovement`), and the worker does it. On the real replica set, with
 * each "copy" its own set of services:
 *
 * - two sales at once, with the worker's pass running into them on two copies, leave the set at the pieces that are left;
 * - a sale, a staff hold and a location taken off the website by two copies, all at once, are all counted;
 * - a location taken off the website by a copy that stops before it counts is counted by the worker;
 * - a product two people move to different categories at once leaves every set filled from a category right;
 * - a set filled from a category, saved at the moment a product leaves it, is worked out again without that product;
 * - an API copy killed right after its commit (a process of its own, SIGKILL) loses nothing: the next pass refreshes;
 * - an order that is undone leaves no request, and a pass over nothing changes nothing;
 * - an older figure never lands over a newer one, and a move made while a set is worked out is not lost.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/set-stock-follows-orders-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_set_stock';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const PIECES = ['p_saree', 'p_blouse', 'p_shelf'] as const;
const START = 6;
/** Any State does: nothing here reads it. */
const STORE_STATE = '19';

const orderOf = (id: string, productId: string, quantity: number) =>
	Order.parse({
		id,
		orderNumber: `ST-2612-${id}`,
		currency: 'INR',
		lines: [
			{
				lineId: `${id}_1`,
				productId,
				variationId: `v_${productId}`,
				title: { en: 'Tant Saree' },
				sku: `SKU-${productId}`,
				quantity,
				unitPriceINR: 1_000,
				unitPricePaid: 1_000,
				lineTotalINR: 1_000 * quantity,
				lineTotalPaid: 1_000 * quantity,
			},
		],
		subtotalINR: 1_000 * quantity,
		subtotalPaid: 1_000 * quantity,
		totalINR: 1_000 * quantity,
		totalPaid: 1_000 * quantity,
		status: 'processing',
		paymentStatus: 'paid',
		createdAt: '2026-12-24T05:00:00.000Z',
	});

/** One API copy: its own order-stock service over the shared database. */
const movementOf = () =>
	new FollowedStockMovement(
		new MongoStockMovement(),
		new MongoSearchOutboxRepository(),
		new MongoTransactionManager(),
	);
const apiCopy = () => {
	const stock = new OrderStock(movementOf(), {} as never, {} as never);
	const transactions = new MongoTransactionManager();
	return (order: Order, after?: () => Promise<void>) =>
		transactions.withTransaction(async (context) => {
			await stock.reserve(order, order.lines, null, context, new Date().toISOString());
			await after?.();
		});
};

/** The product form saved from one API copy, filing the shelf piece under other categories. */
const fileUnder = async (categoryIds: string[]) => {
	const none = null as never;
	// Its categories are not stored here: each counts as there while the form is saved.
	const categories = { hold: async (ids: string[]) => ids } as never;
	const catalog = new CatalogService(
		new MongoProductRepository(),
		categories,
		new MongoProductVariantRepository(),
		none,
		none,
		none,
		new MongoTransactionManager(),
	);
	Reflect.set(catalog, 'searchOutbox', new MongoSearchOutboxRepository());
	Reflect.set(catalog, 'bundleRepo', new MongoProductBundleRepository());
	return catalog.updateMerchandising(
		'p_shelf',
		ProductMerchandisingWrite.parse({
			sku: 'SKU-p_shelf',
			status: 'live',
			featured: false,
			madeToOrder: false,
			estimatedDeliveryText: null,
			lowStockThreshold: null,
			pinnedBadges: [],
			hiddenBadges: [],
			addonPriceINR: null,
			shipping: { weightGrams: 450, lengthCm: null, widthCm: null, heightCm: null },
			hsnCode: '5007',
			variants: [
				{
					id: 'v_p_shelf',
					sku: 'SKU-p_shelf',
					mrpINR: null,
					sellingINR: 1_000,
					quantity: START,
					available: true,
					weightGrams: null,
					lengthCm: null,
					widthCm: null,
					heightCm: null,
					barcode: null,
					hsnCode: null,
				},
			],
			content: {
				title: { en: 'Shelf piece' },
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
	);
};

describe.skipIf(!hasMongoEnv())('a set’s stock follows the orders of its pieces, on the replica set', () => {
	const models = [
		InventoryLedgerModel,
		LocationModel,
		LocationStockModel,
		ProductBundleModel,
		ProductModel,
		ProductVariantModel,
		SearchOutboxModel,
		StockHoldModel,
	] as unknown as Array<{ deleteMany(filter: object): Promise<unknown>; syncIndexes(): Promise<unknown> }>;
	const bundles = new MongoProductBundleRepository();
	const setsPossible = async (productId: string) =>
		(await bundles.findByProductId(productId, 'admin'))?.stock?.setsPossible;
	const waiting = async () => (await new MongoSearchOutboxRepository().stockMoved(50)).map((row) => row.productId);

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
		const products = new MongoProductRepository();
		const variants = new MongoProductVariantRepository();
		const make = async (id: string, type: 'simple' | 'bundle', categoryIds: string[]) => {
			await products.save(
				Product.parse({
					id,
					type,
					sku: `SKU-${id}`,
					title: { en: id },
					slug: id.replace('_', '-'),
					basePriceINR: 1_000,
					categoryIds,
					status: 'live',
				}),
			);
			await variants.save(
				ProductVariant.parse({
					id: `v_${id}`,
					productId: id,
					sku: `SKU-${id}`,
					status: 'live',
					optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
					optionSelectionHash: 'base',
					isBaseVariant: true,
					priceINR: 1_000,
					stock: { tracked: true, quantity: START, held: 0 },
				}),
			);
		};
		for (const id of PIECES) await make(id, 'simple', id === 'p_shelf' ? ['cat_shelf'] : ['cat_other']);
		for (const id of ['p_set', 'p_filled']) await make(id, 'bundle', []);
		const pricing = { methodId: 'bpm_fixed_price', params: { setPrice: 1_800 } };
		await bundles.save(
			ProductBundle.parse({
				id: 'bnd_set',
				productId: 'p_set',
				levels: [
					{ code: 'saree', label: { en: 'Saree' }, items: [{ productId: 'p_saree' }] },
					{ code: 'blouse', label: { en: 'Blouse' }, items: [{ productId: 'p_blouse' }] },
				],
				pricing,
				status: 'live',
			}),
		);
		await bundles.save(
			ProductBundle.parse({
				id: 'bnd_filled',
				productId: 'p_filled',
				levels: [
					{
						code: 'any',
						label: { en: 'Any' },
						source: { kind: 'category', categoryId: 'cat_shelf', limit: 5 },
						items: [],
					},
				],
				pricing,
				status: 'live',
			}),
		);
		// Both sets start worked out from full shelves, as a purchase leaves them.
		await new MongoSearchOutboxRepository().requestStockMoved(['p_set', 'p_filled'], new Date());
		await composeBundleStockSync()();
		await SearchOutboxModel.deleteMany({}).exec();
		expect([await setsPossible('p_set'), await setsPossible('p_filled')]).toEqual([START, START]);
	});

	afterEach(() => vi.restoreAllMocks());
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('leaves the set right after two sales at once, with two workers’ passes running into them', async () => {
		const [one, two] = [apiCopy(), apiCopy()];
		const calls = [
			() => one(orderOf('a', 'p_saree', 1)),
			() => two(orderOf('b', 'p_saree', 2)),
			() => composeBundleStockSync()(),
			() => composeBundleStockSync()(),
		];
		const results = await raceAtOnce(calls.length, (index) => (calls[index] as () => Promise<unknown>)());
		expect(results.filter((result) => !result.ok)).toEqual([]);
		await composeBundleStockSync()();
		expect(await setsPossible('p_set')).toBe(START - 3);
		expect(await waiting()).toEqual([]);
		// The set goes to search with its new stock, and so does the piece.
		expect((await SearchOutboxModel.distinct('_id', { doneAt: null }).exec()).sort()).toEqual(['p_saree', 'p_set']);
		// A repeat ends the same.
		expect(await composeBundleStockSync()()).toEqual({ pieces: 0, sets: 0, failed: [] });
		expect(await setsPossible('p_set')).toBe(START - 3);
	});

	it('counts a sale, a staff hold and a location taken off the website by two copies, all at once', async () => {
		// Two of the six blouses stand at a store whose stock is about to leave the website.
		await LocationStockModel.create({
			_id: 'v_p_blouse:loc_store',
			variantId: 'v_p_blouse',
			productId: 'p_blouse',
			locationId: 'loc_store',
			onHand: 2,
			held: 0,
			reserved: 0,
			updatedAt: '2026-12-24T05:00:00.000Z',
		} as never);
		const writer = new StockWriter(
			new MongoStockReadRepository(),
			movementOf(),
			new MongoInventoryCostLayerRepository(),
			new MongoStockHoldRepository(),
		);
		const hold = () =>
			new MongoTransactionManager().withTransaction((context) =>
				writer.apply(
					{
						variantId: 'v_p_blouse',
						action: 'hold',
						quantity: 1,
						reasonCode: null,
						holdReason: 'quality_check',
						holdId: null,
						note: 'A stain to look at',
						referenceType: 'stock_adjustment',
						referenceId: 'adj_1',
						referenceNumber: null,
						actor: null,
						approver: null,
						source: 'manual_adjustment',
					},
					context,
				),
			);
		const calls = [
			() => apiCopy()(orderOf('c', 'p_blouse', 1)),
			hold,
			() => movementOf().recountOffWebsite(['loc_store']),
			() => movementOf().recountOffWebsite(['loc_store']),
			() => composeBundleStockSync()(),
		];
		const results = await raceAtOnce(calls.length, (index) => (calls[index] as () => Promise<unknown>)());
		expect(results.filter((result) => !result.ok)).toEqual([]);
		await composeBundleStockSync()();
		// Six blouses: one sold, one held, two off the website.
		expect(await setsPossible('p_set')).toBe(START - 4);
		expect(await waiting()).toEqual([]);
	});

	it('counts a location’s stock off the website after the copy that saved it stopped before its count', async () => {
		const locations = new MongoLocationRepository();
		const store = Location.parse({
			id: 'loc_store',
			name: 'Gariahat store',
			shortCode: 'GRH',
			stateCode: STORE_STATE,
			warehouse: true,
			store: true,
			shipsOnline: true,
			active: true,
			createdAt: '2026-11-01T00:00:00.000Z',
			updatedAt: '2026-11-01T00:00:00.000Z',
		});
		await locations.save(store, null);
		await LocationStockModel.create({
			_id: 'v_p_blouse:loc_store',
			variantId: 'v_p_blouse',
			productId: 'p_blouse',
			locationId: 'loc_store',
			onHand: 5,
			held: 0,
			reserved: 0,
			updatedAt: '2026-12-24T05:00:00.000Z',
		} as never);
		const none = {} as never;
		const stopped = new LocationsService(locations, none, none, none, none, null, null, null, null, null, null, {
			recountOffWebsite: async () => Promise.reject(new Error('the copy stopped')),
		});
		// The save stands and is answered; the request is on the location's own row, and the figures are the old ones.
		await stopped.setActive('loc_store', false, null);
		const [asked] = await locations.websiteRecounts();
		expect(asked).toMatchObject({ locationId: 'loc_store' });
		expect(await locations.get('loc_store')).not.toHaveProperty('websiteRecount');
		expect(await setsPossible('p_set')).toBe(START);

		// Two workers' passes at once, then the sets: five of the six blouses are off the website.
		const passes = await raceAtOnce(2, () => composeWebsiteStockSync()());
		expect(passes.filter((pass) => !pass.ok)).toEqual([]);
		await composeBundleStockSync()();
		expect(await setsPossible('p_set')).toBe(START - 5);
		expect(await locations.websiteRecounts()).toEqual([]);
		expect(await composeWebsiteStockSync()()).toBe(0);

		// Back on: ending the first save's request never ends this one's.
		await stopped.setActive('loc_store', true, null);
		await locations.endWebsiteRecount(asked as NonNullable<typeof asked>);
		expect(await locations.websiteRecounts()).toHaveLength(1);
		await composeWebsiteStockSync()();
		await composeBundleStockSync()();
		expect(await setsPossible('p_set')).toBe(START);
	});

	it('follows a product that two people move to other categories at once, in the sets filled from each', async () => {
		const filledFrom = async (categoryId: string) => {
			const productId = `p_from_${categoryId}`;
			await bundles.save(
				ProductBundle.parse({
					id: `bnd_${categoryId}`,
					productId,
					levels: [
						{
							code: 'any',
							label: { en: 'Any' },
							source: { kind: 'category', categoryId, limit: 5 },
							items: [],
						},
					],
					pricing: { methodId: 'bpm_fixed_price', params: { setPrice: 1_800 } },
					status: 'live',
				}),
			);
			await new MongoProductRepository().save(
				Product.parse({
					id: productId,
					type: 'bundle',
					sku: `BND-${categoryId}`,
					title: { en: productId },
					slug: productId.replaceAll('_', '-'),
					basePriceINR: 0,
					status: 'live',
				}),
			);
			return productId;
		};
		const [silk, cotton] = [await filledFrom('cat_silk'), await filledFrom('cat_cotton')];
		await new MongoSearchOutboxRepository().requestStockMoved([silk, cotton], new Date());
		await composeBundleStockSync()();
		expect([await setsPossible(silk), await setsPossible(cotton)]).toEqual([0, 0]);

		const calls = [
			() => fileUnder(['cat_silk']),
			() => fileUnder(['cat_cotton']),
			() => composeBundleStockSync()(),
			() => composeBundleStockSync()(),
		];
		const results = await raceAtOnce(calls.length, (index) => (calls[index] as () => Promise<unknown>)());
		expect(results.filter((result) => !result.ok)).toEqual([]);
		await composeBundleStockSync()();
		// The product is where the last save put it. Only that category's set has it; the one it was in first has not.
		const filed = (await new MongoProductRepository().findById('p_shelf', 'admin'))?.categoryIds;
		expect([['cat_silk'], ['cat_cotton']]).toContainEqual(filed);
		const inSilk = filed?.[0] === 'cat_silk';
		expect([await setsPossible(silk), await setsPossible(cotton), await setsPossible('p_filled')]).toEqual([
			inSilk ? START : 0,
			inSilk ? 0 : START,
			0,
		]);
		expect(await waiting()).toEqual([]);

		// One after the other, with a pass between: the set of the category it leaves is worked out again too.
		await fileUnder(['cat_shelf']);
		await composeBundleStockSync()();
		expect([await setsPossible(silk), await setsPossible(cotton), await setsPossible('p_filled')]).toEqual([
			0,
			0,
			START,
		]);
	});

	it('works out a set filled from a category again when it was saved while a product was leaving that category', async () => {
		const [set] = await bundles.listByProductIds(['p_filled']);
		await bundles.save({ ...(set as ProductBundle), levels: [] });
		// Filled from the category and worked out just before the leaving is final: the product still counts.
		const fillTheSet = async () => {
			await bundles.save(set as ProductBundle);
			await new MongoSearchOutboxRepository().requestStockMoved(['p_filled'], new Date());
			await composeBundleStockSync()();
			expect(await setsPossible('p_filled')).toBe(START);
		};
		meanwhile(MongoSearchOutboxRepository.prototype, 'requestStockMoved', 'before', fillTheSet);
		await fileUnder(['cat_silk']);
		await composeBundleStockSync()();
		expect(await setsPossible('p_filled')).toBe(0);
		expect(await waiting()).toEqual([]);
	});

	it('refreshes the set after a copy was killed right after its commit, a set filled from a category too', async () => {
		for (const [productId, set] of [
			['p_blouse', 'p_set'],
			['p_shelf', 'p_filled'],
		] as const) {
			const child = spawn(
				process.execPath,
				[
					'--import',
					'tsx',
					join(__dirname, 'fixtures/sell-a-piece-and-die.ts'),
					JSON.stringify(orderOf(`die_${productId}`, productId, 4)),
				],
				{ cwd: join(__dirname, '..'), env: process.env, stdio: ['ignore', 'ignore', 'inherit'] },
			);
			const [code, signal] = (await once(child, 'exit')) as [number | null, string | null];
			expect([code, signal]).toEqual([null, 'SIGKILL']);
			// The sale stands and the set still shows the old figure: only the request is left of that copy.
			expect(await setsPossible(set)).toBe(START);
			expect(await waiting()).toEqual([productId]);
			await composeBundleStockSync()();
			expect(await setsPossible(set)).toBe(START - 4);
			expect(await waiting()).toEqual([]);
		}
	}, 120_000);

	it('leaves no request behind an order that was undone', async () => {
		await expect(
			apiCopy()(orderOf('undone', 'p_saree', 1), async () => Promise.reject(new Error('the order was refused'))),
		).rejects.toThrow('the order was refused');
		expect(await waiting()).toEqual([]);
		expect(await SearchOutboxModel.countDocuments({}).exec()).toBe(0);
	});

	it('refuses an older figure over a newer one, and keeps a move made while a set is worked out', async () => {
		const queue = new MongoSearchOutboxRepository();
		const read = await bundles.readForStock('p_set');
		await apiCopy()(orderOf('later', 'p_saree', 5));
		const [seen] = await queue.stockMoved(10);
		await composeBundleStockSync()();
		// The slow copy's figure, from before the sale, is refused.
		expect(await bundles.saveStock('p_set', read?.bundle.stock as never, read?.stockRevision as number)).toBe(
			false,
		);
		expect(await setsPossible('p_set')).toBe(START - 5);
		// A second sale replaces the request; ending the first one leaves the second waiting.
		await apiCopy()(orderOf('last', 'p_saree', 1));
		await queue.endStockMoved(seen as NonNullable<typeof seen>);
		expect(await waiting()).toEqual(['p_saree']);
		await composeBundleStockSync()();
		expect(await setsPossible('p_set')).toBe(0);
	});
});

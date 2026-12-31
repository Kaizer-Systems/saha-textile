import {
	InventoryLedgerModel,
	IssuedNumberModel,
	LocationStockModel,
	MongoAdminOrderRepository,
	MongoLocationUse,
	MongoStockMovement,
	MongoTransactionManager,
	OrderModel,
	ProductModel,
	ProductVariantModel,
	SequenceModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { CheckoutPlace, type Order, type OrderRoutingSettings, type WorklistRow } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { LocationStockMovement } from '../src/infra/location-stock-movement';
import { WorklistService } from '../src/payroll/worklist';
import { NOW, checkoutCopy, request, shopper, type World } from './checkout-copy';
import { inSteps } from './steps';

/**
 * The shop sells only pieces the website may sell, each from a place that has it, on the real replica set: the real
 * checkout, order stock, routing and stock movement over the real stock rows.
 *
 * - the last online piece, wanted by two shoppers at once while a store that doesn't ship has another: one order;
 * - the same when every order waits for a manager, so the order has no place yet;
 * - two places that ship with one piece each, two shoppers at once: two orders, one from each place, none refused, and
 *   the same when the other sale lands at the very moment between reading the stock and keeping the piece;
 * - the first order after the shop's first warehouse is made goes from it: pieces counted in before had no place;
 * - a hold that ended, kept again: where the order was, or from another place that ships once its own has run out; two
 *   late payments for one last piece end with one order keeping it;
 * - a location with more kept for orders than it has is a row on the Worklist until it has enough again.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/shop-stock-guard-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_shop_stock';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const VARIANT = 'var_1';
const PRODUCT = 'prd_1';
const place = (id: string, name: string, shipsOnline: boolean, createdAt: string) => ({
	id,
	name,
	active: true,
	warehouse: true,
	shipsOnline,
	createdAt,
	city: '',
	pin: '',
	stateCode: '19',
	gstRegistrationId: null,
});
const NORTH = place('loc_north', 'North warehouse', true, '2026-01-01T00:00:00.000Z');
const SOUTH = place('loc_south', 'South warehouse', true, '2026-02-01T00:00:00.000Z');
const STORE = place('loc_store', 'Gariahat store', false, '2026-03-01T00:00:00.000Z');
const PLACES = [NORTH, SOUTH, STORE];

describe.skipIf(!hasMongoEnv())('the shop sells what the website may sell, from where it is (replica set)', () => {
	const orders = new MongoAdminOrderRepository();
	const transactions = new MongoTransactionManager();
	const world: World = { unitPriceINR: 10_000, quantity: 1, deliveryINR: 0, coupon: null };
	let mode: OrderRoutingSettings['mode'];

	const movement = () => new LocationStockMovement(new MongoStockMovement(), { list: async () => PLACES } as never);
	/** One API copy's order stock over the shared database. */
	const stock = (moves = movement()) => {
		const service = new OrderStock(
			moves,
			{
				listForProduct: async () => [{ id: VARIANT, isBaseVariant: true }],
				findById: async () => ProductVariantModel.findById(VARIANT).lean().exec(),
			} as never,
			{} as never,
		);
		Reflect.set(service, 'locations', { list: async () => PLACES });
		Reflect.set(service, 'routing', { get: async () => ({ mode }) });
		return service;
	};
	const pay = async (customer: string, moves = movement()) => {
		const copy = () => checkoutCopy(() => world, { onStart: () => undefined, stock: stock(moves) });
		const shown = await copy().quote(request(), shopper(customer), NOW);
		return () =>
			copy().place(
				CheckoutPlace.parse({
					...request(),
					expected: { total: shown.totals.total, walletTakes: 0 },
					seen: shown.seen,
					idempotencyKey: `shop-${customer}-0123456789abcdef`,
				}),
				shopper(customer),
				'en',
				NOW,
			);
	};
	const twoAtOnce = async () => {
		const [asma, riya] = [await pay('cus_asma'), await pay('cus_riya')];
		return raceAtOnce(2, (index: number) => (index === 0 ? asma : riya)());
	};
	/** Pieces on hand at each place, as the stock screens split them. */
	const fill = async (onHand: Partial<Record<string, number>>) => {
		const rows = PLACES.map((at) => ({ at, count: onHand[at.id] ?? 0 }));
		await ProductModel.collection.insertOne({ _id: PRODUCT, title: { en: 'Kanjivaram saree' } } as never);
		await ProductVariantModel.collection.insertOne({
			_id: VARIANT,
			productId: PRODUCT,
			sku: 'KS-1',
			stock: {
				tracked: true,
				quantity: rows.reduce((sum, row) => sum + row.count, 0),
				held: 0,
				reserved: 0,
				offWebsite: onHand[STORE.id] ?? 0,
			},
		} as never);
		for (const { at, count } of rows)
			await LocationStockModel.collection.insertOne({
				_id: `${VARIANT}:${at.id}`,
				variantId: VARIANT,
				productId: PRODUCT,
				locationId: at.id,
				onHand: count,
				held: 0,
				reserved: 0,
				updatedAt: NOW.toISOString(),
			} as never);
	};
	const reserved = async () => {
		const rows = await LocationStockModel.find({}).lean<Array<{ locationId: string; reserved?: number }>>().exec();
		return Object.fromEntries(rows.map((row) => [row.locationId, row.reserved ?? 0]));
	};
	const codeOf = (error: unknown) =>
		(error as { getResponse?: () => { issues?: Array<{ code: string }> } }).getResponse?.().issues?.[0]?.code;

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all([
			OrderModel.syncIndexes(),
			IssuedNumberModel.syncIndexes(),
			LocationStockModel.syncIndexes(),
		]);
		for (const model of [InventoryLedgerModel, ProductModel, ProductVariantModel, SequenceModel])
			await model.createCollection();
	}, 180_000);

	beforeEach(async () => {
		mode = 'auto';
		await Promise.all([
			OrderModel.deleteMany({}),
			IssuedNumberModel.deleteMany({}),
			SequenceModel.deleteMany({}),
			InventoryLedgerModel.deleteMany({}),
			LocationStockModel.deleteMany({}),
			ProductModel.deleteMany({}),
			ProductVariantModel.deleteMany({}),
		]);
	}, 120_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	for (const [name, routing] of [
		['at the place it goes from', 'auto'],
		['while a manager is still to choose its place', 'manual'],
	] as const)
		it(`sells the last online piece once, ${name}, and leaves the store's own`, { timeout: 120_000 }, async () => {
			mode = routing;
			await fill({ [NORTH.id]: 1, [STORE.id]: 1 });

			const two = await twoAtOnce();

			expect(two.filter((result) => result.ok)).toHaveLength(1);
			expect(two.flatMap((result) => (result.ok ? [] : [codeOf(result.error)]))).toEqual(['out_of_stock']);
			expect(await OrderModel.countDocuments({})).toBe(1);
			expect(await reserved()).toEqual({ [NORTH.id]: 1, [SOUTH.id]: 0, [STORE.id]: 0 });
		});

	it('sends two shoppers’ orders from the two places that have one each', { timeout: 120_000 }, async () => {
		await fill({ [NORTH.id]: 1, [SOUTH.id]: 1 });

		const two = await twoAtOnce();

		expect(two.filter((result) => !result.ok)).toEqual([]);
		expect(await reserved()).toEqual({ [NORTH.id]: 1, [SOUTH.id]: 1, [STORE.id]: 0 });
	});

	it(
		'sends an order from the other place when a sale empties the one just chosen',
		{ timeout: 120_000 },
		async () => {
			await fill({ [NORTH.id]: 1, [SOUTH.id]: 1 });
			// Riya's sale is set up outside Asma's transaction, so it is a sale of its own; it starts when the gate opens.
			let open = () => undefined as void;
			const gate = new Promise<void>((resolve) => {
				open = resolve;
			});
			const riya = await pay('cus_riya');
			const sale = gate.then(() => riya());
			// Asma's order reads the stock, and Riya's takes the north piece and commits before Asma's keeps anything.
			const moves = movement();
			const read = moves.locationStock.bind(moves);
			let reads = 0;
			moves.locationStock = async (ids, context) => {
				const rows = await read(ids, context);
				reads += 1;
				if (reads === 1) {
					open();
					await sale;
				}
				return rows;
			};

			const asma = await (await pay('cus_asma', moves))();

			expect((await orders.findById((await sale).orderId))?.shipsFromLocationId).toBe(NORTH.id);
			expect((await orders.findById(asma.orderId))?.shipsFromLocationId).toBe(SOUTH.id);
			expect(await reserved()).toEqual({ [NORTH.id]: 1, [SOUTH.id]: 1, [STORE.id]: 0 });
			// The database ran Asma's step again, planning and all; nothing here did.
			expect(reads).toBe(2);
		},
	);

	it(
		'keeps pieces again where the order was, else at another place that has them',
		{ timeout: 120_000 },
		async () => {
			await fill({ [NORTH.id]: 1, [SOUTH.id]: 1 });
			const made = await (await pay('cus_asma'))();
			const order = (await orders.findById(made.orderId)) as Order;
			expect(order.shipsFromLocationId).toBe(NORTH.id);
			const again = (from: Order) =>
				transactions.withTransaction((context) => stock().keepAgain(from, null, context, NOW.toISOString()));
			const letGo = (from: Order) =>
				transactions.withTransaction((context) =>
					stock().release(from, from.lines, null, context, NOW.toISOString()),
				);
			await letGo(order);

			// Its own place still has the piece: it stays there.
			expect((await again(order)).shipsFromLocationId).toBe(NORTH.id);
			await letGo(order);

			// Sold there meanwhile: the payment is not refunded for want of a piece the other warehouse has.
			await (
				await pay('cus_riya')
			)();
			expect((await again(order)).shipsFromLocationId).toBe(SOUTH.id);
			expect(await reserved()).toEqual({ [NORTH.id]: 1, [SOUTH.id]: 1, [STORE.id]: 0 });

			// Nothing left online: refused, and the payment goes back.
			const late = await again({ ...order, id: 'ord_late' }).catch((error: unknown) => error);
			expect(codeOf(late)).toBe('out_of_stock');
		},
	);

	/** Stock counted in before the shop had a warehouse: the item has pieces, and no place has a row for them. */
	const unplaced = async (pieces: number) => {
		await fill({ [NORTH.id]: pieces });
		await LocationStockModel.deleteMany({});
	};

	it(
		'sends the very first order after the first warehouse is made from that warehouse',
		{ timeout: 120_000 },
		async () => {
			await unplaced(3);

			const made = await (await pay('cus_asma'))();

			expect((await orders.findById(made.orderId))?.shipsFromLocationId).toBe(NORTH.id);
			expect(await reserved()).toEqual({ [NORTH.id]: 1 });
		},
	);

	it('does so on an API copy that took an order before there was a warehouse', { timeout: 120_000 }, async () => {
		await unplaced(3);
		// That order's move found no warehouse. The warehouse is made next, and the word of it has not come yet.
		let made: typeof PLACES = [];
		const moves = new LocationStockMovement(new MongoStockMovement(), { list: async () => made } as never);
		expect(await moves.defaultLocation()).toBeNull();
		made = PLACES;

		const first = await (await pay('cus_asma', moves))();

		expect((await orders.findById(first.orderId))?.shipsFromLocationId).toBe(NORTH.id);
		expect(await reserved()).toEqual({ [NORTH.id]: 1 });
	});

	it('shows the warehouse in the plan before any order is made', { timeout: 120_000 }, async () => {
		await unplaced(3);
		const line = { lineId: 'l1', productId: PRODUCT, variationId: VARIANT, sku: 'KS-1', quantity: 1 };

		const { plan } = await stock().planNow({ lines: [line], addresses: null } as never);

		expect(plan?.places).toEqual([NORTH.id]);
		expect(await reserved()).toEqual({ [NORTH.id]: 0 });
	});

	it('does the same for two first orders at once, on two copies of the API', { timeout: 120_000 }, async () => {
		await unplaced(2);

		const two = await twoAtOnce();

		expect(two.filter((result) => !result.ok)).toEqual([]);
		const made = await OrderModel.find({}).lean<Array<{ shipsFromLocationId?: string }>>().exec();
		expect(made.map((order) => order.shipsFromLocationId)).toEqual([NORTH.id, NORTH.id]);
		expect(await reserved()).toEqual({ [NORTH.id]: 2 });
	});

	it('gives one last piece to one of two payments that land late together', { timeout: 120_000 }, async () => {
		await fill({ [NORTH.id]: 1, [STORE.id]: 1 });
		const made = await (await pay('cus_asma'))();
		const order = (await orders.findById(made.orderId)) as Order;
		await transactions.withTransaction((context) =>
			stock().release(order, order.lines, null, context, NOW.toISOString()),
		);

		const two = await raceAtOnce(2, (index: number) =>
			transactions.withTransaction((context) =>
				stock().keepAgain({ ...order, id: `ord_late_${index}` }, null, context, NOW.toISOString()),
			),
		);

		expect(two.filter((result) => result.ok)).toHaveLength(1);
		expect(await reserved()).toEqual({ [NORTH.id]: 1, [SOUTH.id]: 0, [STORE.id]: 0 });
	});

	it('puts a location that is short on the Worklist of those who work there, until it has enough', async () => {
		await fill({ [NORTH.id]: 1, [STORE.id]: 2 });
		await LocationStockModel.collection.updateOne({ _id: `${VARIANT}:${NORTH.id}` } as never, {
			$set: { reserved: 3 },
		});
		const rowsFor = async (ids: string[], permissions = ['stock.adjust']): Promise<WorklistRow[]> => {
			const none = {} as never;
			const worklist = new WorklistService(
				none,
				none,
				none,
				{ list: async () => PLACES } as never,
				none,
				none,
				none,
				inSteps,
			);
			Reflect.set(worklist, 'stockAt', new MongoLocationUse());
			Reflect.set(worklist, 'reach', { scope: async () => ({ all: false, ids }) });
			return worklist.rows({ userId: 'adm_1', permissions } as never, NOW);
		};

		expect(await rowsFor([NORTH.id])).toEqual([
			expect.objectContaining({
				id: `stock_below_zero:${VARIANT}:${NORTH.id}`,
				kind: 'stock_below_zero',
				needs: 'check',
				area: 'stock',
				params: {
					title: 'Kanjivaram saree',
					sku: 'KS-1',
					location: 'North warehouse',
					short: 2,
					soldBy: 'piece',
				},
				open: { path: ['/stock/items', VARIANT], query: {} },
			}),
		]);
		// Not where the person doesn't work, nor for someone who can't correct stock.
		expect(await rowsFor([STORE.id])).toEqual([]);
		expect(await rowsFor([NORTH.id], ['stock.index'])).toEqual([]);

		await LocationStockModel.collection.updateOne({ _id: `${VARIANT}:${NORTH.id}` } as never, {
			$set: { onHand: 3 },
		});
		expect(await rowsFor([NORTH.id])).toEqual([]);
	});
});

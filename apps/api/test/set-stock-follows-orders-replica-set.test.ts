import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import {
	InventoryLedgerModel,
	MongoProductBundleRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoSearchOutboxRepository,
	MongoStockMovement,
	MongoTransactionManager,
	ProductBundleModel,
	ProductModel,
	ProductVariantModel,
	SearchOutboxModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Order, Product, ProductBundle, ProductVariant } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { OrderStock } from '../src/admin-orders/order-stock';
import { composeBundleStockSync } from '../src/worker/bundle-stock-sync';

/**
 * A set's stock is worked out from its pieces and kept on the set. An order that moves a piece asks, in its own
 * transaction, for the sets holding it to be worked out again, and the worker does it. On the real replica set, with
 * each "copy" its own set of services:
 *
 * - two sales at once, with the worker's pass running into them on two copies, leave the set at the pieces that are left;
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
const apiCopy = () => {
	const stock = new OrderStock(new MongoStockMovement(), {} as never, {} as never, new MongoSearchOutboxRepository());
	const transactions = new MongoTransactionManager();
	return (order: Order, after?: () => Promise<void>) =>
		transactions.withTransaction(async (context) => {
			await stock.reserve(order, order.lines, null, context, new Date().toISOString());
			await after?.();
		});
};

describe.skipIf(!hasMongoEnv())('a set’s stock follows the orders of its pieces, on the replica set', () => {
	const models = [
		InventoryLedgerModel,
		ProductBundleModel,
		ProductModel,
		ProductVariantModel,
		SearchOutboxModel,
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

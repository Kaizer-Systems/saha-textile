import { ConflictException } from '@nestjs/common';
import {
	InventoryCostLayerModel,
	InventoryLedgerModel,
	LocationStockModel,
	MongoAdjustmentRequestRepository,
	MongoInventoryCostLayerRepository,
	MongoProductRepository,
	MongoProductVariantRepository,
	MongoStockCountRepository,
	MongoStockHoldRepository,
	MongoStockMovement,
	MongoStockReadRepository,
	MongoTransactionManager,
	ProductModel,
	ProductVariantModel,
	StockAdjustmentModel,
	StockCountModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Product, ProductVariant } from '@saha-textile/contracts';
import { StaleVersionError, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { StockCountUndoService } from '../src/purchasing/stock-count-undo.service';
import { StockCountsService } from '../src/purchasing/stock-counts.service';
import { StockWriter } from '../src/purchasing/stock-writer';

/**
 * Reversing a posted stock count, on the real replica set, with each "copy" of the API its own services: a count that
 * found one item short (drawn from two cost layers) and another over is posted and reversed; stock, every layer and the
 * books stand exactly as before it. Two presses at the same moment reverse it once; pieces it added and since sold
 * refuse the whole reversal, leaving nothing half done. The count and its reversal both stay.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/stock-count-reverse-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_count_reverse';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const reasonOf = (error: unknown) =>
	JSON.stringify((error as { response?: unknown } | null)?.response ?? String(error));
const BOSS = {
	userId: 'adm_1',
	permissions: ['stock.approve', 'stock.cost', 'stock_count.post', 'accounts.lock'],
} as never;
const REASON = { reason: 'The rack was counted twice' };

describe.skipIf(!hasMongoEnv())('reversing a posted stock count, on the replica set', () => {
	/** The books' vouchers of the test, by key: what the counts posted and what turned them round. */
	const vouchers = new Map<
		string,
		{ id: string; number: string; date: string; paise: number; reversedById: string | null }
	>();
	const reversals: string[] = [];
	let filed = false;
	let numbers = 0;

	const support = () => {
		const tx = new MongoTransactionManager();
		return {
			nameOf: async () => 'Rina',
			record: async () => undefined,
			today: () => '2026-12-24',
			inTransaction: <T>(work: (context: TransactionContext) => Promise<T>) => tx.withTransaction(work),
			guardStale: async <T>(work: () => Promise<T>) => {
				try {
					return await work();
				} catch (error) {
					if (error instanceof StaleVersionError) throw new ConflictException('stale_version');
					throw error;
				}
			},
		} as never;
	};
	const books = {
		number: async () => `SA/${(numbers += 1)}`,
		posted: async (row: { id: string; valueINR: number; action: string }) => {
			const paise = Math.round(row.valueINR * 100) * (row.action === 'remove' ? -1 : 1);
			const voucher = {
				id: `v_${row.id}`,
				number: `JV/${row.id}`,
				date: '2026-12-20',
				paise,
				reversedById: null,
			};
			vouchers.set(`stockAdjustment:${row.id}`, voucher);
			return { number: '', outcome: null, itcReversedINR: null, journalNumber: voucher.number };
		},
	};
	const ledger = {
		isSuperAdmin: async (principal: unknown) => principal === BOSS,
		undoHold: async () => (filed ? 'undo_gst_filed' : null),
		voucherByKey: async (key: string) => vouchers.get(key) ?? null,
		reverseForDocument: async (id: string, write: { idempotencyKey: string }) => {
			reversals.push(write.idempotencyKey);
			return { id: `r_${id}`, number: `JV/R/${id}` };
		},
	};
	/** One API copy. */
	const copy = () => {
		const read = new MongoStockReadRepository();
		const movement = new MongoStockMovement();
		const layers = new MongoInventoryCostLayerRepository();
		const writer = new StockWriter(read, movement, layers, new MongoStockHoldRepository());
		const counts = new MongoStockCountRepository();
		const requests = new MongoAdjustmentRequestRepository();
		return {
			counts: new StockCountsService(counts, read, requests, {} as never, writer, support(), books as never),
			undo: new StockCountUndoService(
				counts,
				requests,
				read,
				movement,
				layers,
				writer,
				support(),
				books as never,
				ledger as never,
				{ nearestYearEnd: async () => null },
			),
		};
	};
	const stockNow = async () => ({
		onHand: Object.fromEntries(
			(await ProductVariantModel.find({}).lean().exec()).map((row) => [row._id, row.stock?.quantity]),
		),
		layers: (await InventoryCostLayerModel.find({}).sort({ _id: 1 }).lean().exec()).map((row) => [
			row._id,
			row.quantityRemaining,
			row.unitCostINR,
		]),
	});

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await getMongoose().connection.db?.dropDatabase();
		for (const model of [StockAdjustmentModel, StockCountModel, LocationStockModel]) await model.syncIndexes();
	});
	beforeEach(async () => {
		vouchers.clear();
		reversals.length = 0;
		filed = false;
		for (const model of [
			InventoryCostLayerModel,
			InventoryLedgerModel,
			LocationStockModel,
			ProductModel,
			ProductVariantModel,
			StockAdjustmentModel,
			StockCountModel,
		])
			await (model as unknown as { deleteMany(filter: object): Promise<unknown> }).deleteMany({});
		for (const id of ['a', 'b']) {
			await new MongoProductRepository().save(
				Product.parse({
					id: `p_${id}`,
					type: 'simple',
					sku: `SKU-${id}`,
					title: { en: `Saree ${id}` },
					slug: `saree-${id}`,
					basePriceINR: 1_000,
					status: 'live',
				}),
			);
			await new MongoProductVariantRepository().save(
				ProductVariant.parse({
					id: `v_${id}`,
					productId: `p_${id}`,
					sku: `SKU-${id}`,
					status: 'live',
					optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
					optionSelectionHash: 'base',
					isBaseVariant: true,
					priceINR: 1_000,
					stock: { tracked: true, quantity: 10, held: 0 },
				}),
			);
		}
		const layers = new MongoInventoryCostLayerRepository();
		for (const [id, variantId, quantity, unitCostINR, at] of [
			['lay_a_old', 'v_a', 4, 100.1, '2026-01-01'],
			['lay_a_new', 'v_a', 6, 150.33, '2026-06-01'],
			['lay_b', 'v_b', 10, 80, '2026-01-01'],
		] as const)
			await layers.createLayer({
				id,
				variantId,
				purchaseInvoiceId: null,
				sourceType: 'purchase_invoice',
				sourceLineId: null,
				sourceNumber: 'PE/1',
				unitCostINR,
				quantityReceived: quantity,
				quantityRemaining: quantity,
				receivedAt: `${at}T06:00:00.000Z`,
			});
	});
	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	});

	/** A count of both items: five of A missing, two of B found; posted by one copy. */
	const postCount = async () => {
		const now = new Date(Date.now() - 1_000).toISOString();
		const row = (variantId: string, counted: number) => ({
			variantId,
			productId: variantId.replace('v_', 'p_'),
			sku: variantId,
			title: variantId,
			optionsLabel: '',
			imageUrl: null,
			soldBy: 'piece',
			atStart: 10,
			counted,
			note: null,
			countedBy: 'adm_2',
			countedAt: now,
			recount: false,
		});
		await StockCountModel.collection.insertOne({
			_id: 'sc_1',
			number: 'SC/26-27/000001',
			label: 'Rack 3',
			scope: { kind: 'skus', categoryIds: [], variantIds: ['v_a', 'v_b'] },
			locationId: null,
			blind: false,
			counterIds: [],
			counterNames: ['Asha'],
			status: 'review',
			startedAt: now,
			startedBy: 'adm_2',
			lines: [row('v_a', 5), row('v_b', 12)],
			totals: {},
			version: 1,
		} as never);
		return copy().counts.apply('sc_1', 'adm_2', 'adm_1', false);
	};

	it('puts stock, every cost layer and the books back exactly, and keeps the count and its reversal', async () => {
		const before = await stockNow();
		const posted = await postCount();
		expect(posted.totals).toMatchObject({ missingPieces: 5, foundPieces: 2, missingValueINR: -550.73 });
		expect((await stockNow()).onHand).toEqual({ v_a: 5, v_b: 12 });

		const done = await copy().undo.reverse('sc_1', REASON, BOSS);
		const after = await stockNow();
		expect(after.onHand).toEqual(before.onHand);
		// The layer the count made for the two found pieces is empty; every other layer is as it was, at its own cost.
		expect(after.layers.filter(([, left]) => left !== 0)).toEqual(before.layers);
		expect(reversals.sort()).toEqual(['stockAdjustment:sc_1:v_a:undo', 'stockAdjustment:sc_1:v_b:undo']);

		expect(done).toMatchObject({ status: 'posted', reversal: { reason: REASON.reason, byName: 'Rina' } });
		// The count reads as it was posted, beside its reversal's own record.
		expect((await copy().counts.get('sc_1', BOSS)).totals).toEqual(posted.totals);
		const [record] = await StockAdjustmentModel.find({}).lean().exec();
		expect(record).toMatchObject({ kind: 'count', reverses: 'sc_1', countSummary: { missing: 2, found: 5 } });
		await expect(copy().undo.reverse('sc_1', REASON, BOSS)).rejects.toThrow();
		expect((await stockNow()).onHand).toEqual(before.onHand);
	});

	it('reverses once when it is pressed three times at the same moment, on copies of the API', async () => {
		const before = await stockNow();
		await postCount();
		const runs = await raceAtOnce(3, () => copy().undo.reverse('sc_1', REASON, BOSS));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		for (const run of runs)
			if (!run.ok) expect(reasonOf(run.error)).toMatch(/count_already_reversed|stale_version/);
		const after = await stockNow();
		expect(after.onHand).toEqual(before.onHand);
		expect(after.layers.filter(([, left]) => left !== 0)).toEqual(before.layers);
		expect(await StockAdjustmentModel.countDocuments({}).exec()).toBe(1);
	});

	it('refuses whole when a piece it added was sold since, one in a filed return, and anyone but the super admin', async () => {
		await postCount();
		const made = await InventoryCostLayerModel.findOne({ sourceType: 'manual_adjustment' }).lean().exec();
		await new MongoStockMovement().consumeLayer(String(made?._id), 1);
		const mid = await stockNow();
		expect(await copy().undo.reverse('sc_1', REASON, BOSS).catch(reasonOf)).toContain('stock_moved_meanwhile');
		// The short item had already gone back in the same transaction: nothing of it stays.
		expect(await stockNow()).toEqual(mid);
		filed = true;
		expect(await copy().undo.reverse('sc_1', REASON, BOSS).catch(reasonOf)).toContain('count_gst_filed');
		filed = false;
		const clerk = { userId: 'adm_3', permissions: ['stock.approve'] } as never;
		expect(await copy().undo.reverse('sc_1', REASON, clerk).catch(reasonOf)).toContain('reverse_super_admin_only');
		expect(await StockAdjustmentModel.countDocuments({}).exec()).toBe(0);
	});
});

import { CreditNote, InsightSettings, OrderReturn, type Product } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	AnalyticsDailyAggregateModel,
	CategoryModel,
	CreditNoteModel,
	InsightOrderChangeModel,
	InsightSettingModel,
	OrderModel,
	OrderReturnModel,
	ProductModel,
	ProductVariantModel,
} from '../src/models/index';
import { MongoInsightsRepository } from '../src/repositories/insights.repository';
import { orderChanged } from '../src/repositories/insight-order-changes';
import { MongoOrderRepository } from '../src/repositories/order.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoCreditNoteRepository, MongoOrderReturnRepository } from '../src/repositories/returns.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * The list of changed orders against a real replica set: a change is listed with the write that makes it (or not at
 * all), a refresh that ran before a write was saved still catches it afterwards, an order placed long ago is refreshed
 * when its money changes, and two refreshes at once lose nothing and write nothing twice.
 *
 * The refresh empties the whole list, so this file needs a database of its own:
 *   node scripts/secrets/test-login.mjs run saha_textile_insights_changes_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/insights-changes.persistence.test.ts
 */
const P = 'inschg_';
/** The refreshes run "today"; the orders were placed more than a year before, far outside the look-back days. */
const NOW = new Date('2031-06-01T06:00:00.000Z');
const PLACED = new Date('2030-03-10T06:00:00.000Z');

const settings = InsightSettings.parse({
	seasons: [],
	attributeRoles: { fabric: null, colour: null, occasion: null },
	kindLevel: 1,
	demandWeights: { faster: 25, hearts: 25, searches: 25, alerts: 25, soldOut: 25 },
	packingPerOrder: 0,
	tabAccess: [],
	revision: 0,
	updatedAt: null,
	updatedBy: null,
});

const raw = (filter: object) => filter as never;
const mine = raw({ _id: { $regex: `^${P}` } });

/** One delivered order of two sarees at ₹5,250 each (GST ₹250 inside each), cost ₹2,600 each. */
const seedOrder = (id: string) =>
	insertRaw(OrderModel, {
		_id: `${P}${id}`,
		orderNumber: `${P}${id}`,
		status: 'delivered',
		currency: 'INR',
		subtotalINR: 10500,
		subtotalPaid: 10500,
		totalINR: 10500,
		totalPaid: 10500,
		channel: 'shop',
		coupons: [],
		statusTimeline: [],
		userId: null,
		revision: 4,
		lines: [
			{
				lineId: 'l1',
				productId: `${P}p1`,
				variationId: null,
				title: { en: 'Red Katan' },
				sku: 'V1',
				quantity: 2,
				unitPriceINR: 5250,
				unitPricePaid: 5250,
				lineTotalINR: 10500,
				lineTotalPaid: 10500,
				couponINR: 0,
				unitCostINR: 2600,
				tax: { hsn: '5007', ratePercent: 5, taxINR: 500 },
				categoryIds: [],
				role: 'product',
			},
		],
		createdAt: PLACED,
		updatedAt: PLACED,
	});

const orderReturn = (id: string, orderId: string): OrderReturn =>
	OrderReturn.parse({
		id: `${P}${id}`,
		number: `${P}${id}`,
		orderId: `${P}${orderId}`,
		orderNumber: `${P}${orderId}`,
		invoiceId: `${P}inv`,
		invoiceNumber: 'TI/1',
		status: 'received',
		lines: [{ lineId: 'l1', sku: 'V1', title: 'Red Katan', quantity: 1, unitPriceINR: 5250 }],
		reason: 'changed_mind',
		how: 'customer_sends',
		refundTo: 'original_payment',
		createdAt: '2031-05-20T06:00:00.000Z',
		updatedAt: '2031-05-20T06:00:00.000Z',
	});

const creditNote = (id: string, orderId: string): CreditNote =>
	CreditNote.parse({
		id: `${P}${id}`,
		number: `${P}${id}`,
		status: 'issued',
		kind: 'goods_returned',
		date: '2031-05-21',
		invoiceId: `${P}inv`,
		invoiceNumber: 'TI/1',
		invoiceDate: '2030-03-10',
		gstRegistrationId: `${P}reg`,
		gstin: `${P}19AAAAA0000A1Z5`,
		locationId: `${P}loc`,
		orderId: `${P}${orderId}`,
		orderNumber: `${P}${orderId}`,
		buyer: { name: 'A buyer', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		reason: 'Did not like the colour',
		refundTo: 'original_payment',
		lines: [
			{
				lineId: 'l1',
				sku: 'V1',
				title: 'Red Katan',
				hsn: '5007',
				quantity: 1,
				unitPriceINR: 5250,
				ratePercent: 5,
				taxableINR: 5000,
				cgstINR: 125,
				sgstINR: 125,
				totalINR: 5250,
				outcome: 'restock',
				unitCostINR: 2600,
			},
		],
		taxableINR: 5000,
		cgstINR: 125,
		sgstINR: 125,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 5250,
		deadline: '2031-11-30',
		createdAt: '2031-05-21T06:00:00.000Z',
		issuedAt: '2031-05-21T06:00:00.000Z',
	});

const rowsOf = (grain: 'sales' | 'returns' | 'credits', orderId: string) =>
	AnalyticsDailyAggregateModel.find({ grain, 'dims.orderId': `${P}${orderId}` })
		.lean<Array<{ _id: string; metrics: Record<string, number> }>>()
		.exec();
const listedFor = (orderId: string) => InsightOrderChangeModel.countDocuments({ orderId: `${P}${orderId}` }).exec();

/** Something one part of a test tells another has happened. */
function signal(): { given: Promise<void>; give: () => void } {
	let give = (): void => undefined;
	const given = new Promise<void>((done) => {
		give = done;
	});
	return { given, give };
}

describe.skipIf(!hasMongoEnv())('the list of changed orders (integration)', () => {
	const repo = new MongoInsightsRepository(7);
	const tx = new MongoTransactionManager();
	const returns = new MongoOrderReturnRepository();
	const notes = new MongoCreditNoteRepository();
	const refresh = (mode: 'changed' | 'recent' | 'all' = 'changed') => repo.refresh({ mode, settings, now: NOW });

	async function wipe(): Promise<void> {
		await Promise.all([
			OrderModel.collection.deleteMany(mine),
			OrderReturnModel.collection.deleteMany(mine),
			CreditNoteModel.collection.deleteMany(mine),
			ProductModel.collection.deleteMany(mine),
			ProductVariantModel.collection.deleteMany(mine),
			AnalyticsDailyAggregateModel.collection.deleteMany(raw({ 'dims.orderId': { $regex: `^${P}` } })),
			InsightOrderChangeModel.collection.deleteMany({}),
			InsightSettingModel.collection.deleteMany(raw({ _id: { $in: ['refresh', 'settings'] } })),
			CategoryModel.collection.deleteMany(mine),
		]);
	}

	beforeAll(async () => {
		await connectMongo();
		// The list is first written inside a transaction here: its collection is there before any test runs.
		await InsightOrderChangeModel.createCollection();
	});
	beforeEach(wipe);
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('counts what comes back at its part of what the line was sold for, not at a price per tenth of a metre rounded first', async () => {
		await seedOrder('o1');
		// 2.3 m at ₹175.55 a metre is ₹403.77; the invoice's ₹17.56 a tenth × 23 would read ₹403.88.
		await OrderModel.collection.updateOne(raw({ _id: `${P}o1` }), {
			$set: { 'lines.0.quantity': 23, 'lines.0.unitPriceINR': 175.55, 'lines.0.lineTotalINR': 403.77 },
		});
		const back = (id: string, quantity: number) => {
			const entry = orderReturn(id, 'o1');
			return returns.insert({
				...entry,
				lines: entry.lines.map((l) => ({ ...l, quantity, unitPriceINR: 17.56 })),
			});
		};
		await back('r_all', 23);
		await refresh('all');
		expect((await rowsOf('returns', 'o1')).map((row) => row.metrics.returns)).toEqual([403.77]);
		await back('r_part', 10);
		await refresh('changed');
		expect((await rowsOf('returns', 'o1')).map((row) => row.metrics.returns).sort()).toEqual([175.55, 403.77]);
	});

	it('a return on an order placed long before the look-back days shows after the next refresh, and the order is left as it was', async () => {
		await seedOrder('o1');
		await refresh('all');
		expect(await rowsOf('sales', 'o1')).toHaveLength(1);
		expect(await rowsOf('returns', 'o1')).toHaveLength(0);

		await returns.insert(orderReturn('r1', 'o1'));
		expect(await listedFor('o1')).toBe(1);
		// The nightly look-back would never reach this order: it was placed and last saved over a year before.
		expect(await refresh('changed')).toEqual({ orders: 1, rows: 2 });
		const [back] = await rowsOf('returns', 'o1');
		expect(back?.metrics).toMatchObject({ returns: 5250, returnedPieces: 1 });
		expect(await listedFor('o1')).toBe(0);
		// Listing an order never touches the order: its revision and its last-saved time stand.
		const order = await OrderModel.findById(`${P}o1`).lean<{ revision: number; updatedAt: Date }>().exec();
		expect(order?.revision).toBe(4);
		expect(order?.updatedAt.toISOString()).toBe(PLACED.toISOString());
	});

	it('a credit note that is rolled back lists nothing; one that is saved lists its order once, and profit\u2019s row carries its GST and cost', async () => {
		await seedOrder('o1');
		await refresh('all');
		await expect(
			tx.withTransaction(async (context) => {
				await notes.insert(creditNote('cn1', 'o1'), context);
				throw new Error('refused later in the same step');
			}),
		).rejects.toThrow('refused later in the same step');
		expect(await listedFor('o1')).toBe(0);
		expect(await CreditNoteModel.countDocuments(raw({ _id: `${P}cn1` })).exec()).toBe(0);

		await tx.withTransaction((context) => notes.insert(creditNote('cn1', 'o1'), context));
		expect(await listedFor('o1')).toBe(1);
		await refresh();
		const credits = await rowsOf('credits', 'o1');
		expect(credits.map((row) => [row._id, row.metrics])).toEqual([
			[`2031-05-21:credits:${P}cn1:l1`, { credited: 5250, gst: 250, cost: 2600, claims: 0, delivery: 0 }],
		]);
		expect(await repo.creditsByPart({ range: { from: '2031-05-01', to: '2031-05-31' }, filters: {} })).toEqual([
			{ part: 'returned', credited: 5250, gst: 250, cost: 2600, claims: 0, delivery: 0 },
		]);

		// Cancelled: the note nets off by leaving, on the refresh after the save that cancelled it.
		const saved = await notes.get(`${P}cn1`);
		await notes.save({ ...(saved as CreditNote), status: 'cancelled' }, (saved as CreditNote).version);
		await refresh();
		expect(await rowsOf('credits', 'o1')).toHaveLength(0);
	});

	it('a commercial credit note gives the money back and lowers no GST, so the shop bears it', async () => {
		await seedOrder('o1');
		await notes.insert({ ...creditNote('cc1', 'o1'), commercial: true });
		await refresh('all');
		expect((await rowsOf('credits', 'o1')).map((row) => row.metrics)).toEqual([
			{ credited: 5250, gst: 0, cost: 2600, claims: 0, delivery: 0 },
		]);
	});

	it('a write saved after a refresh has already run is caught by the next one, whatever the clocks say', async () => {
		await seedOrder('o1');
		await refresh('all');
		const written = signal();
		const looked = signal();
		const writing = tx.withTransaction(async (context) => {
			await notes.insert(creditNote('cn1', 'o1'), context);
			written.give();
			await looked.given;
		});
		await written.given;
		// The refresh runs while the write is still open: it cannot see it, and moves no mark past it.
		expect(await refresh()).toEqual({ orders: 0, rows: 0 });
		looked.give();
		await writing;
		expect(await refresh()).toEqual({ orders: 1, rows: 2 });
		expect(await rowsOf('credits', 'o1')).toHaveLength(1);
		expect(await InsightOrderChangeModel.countDocuments({}).exec()).toBe(0);
	});

	describe('a product filed under another category', () => {
		const products = new MongoProductRepository();
		const filed = (categoryIds: string[]) => ({
			...(product as Product),
			categoryIds: categoryIds.map((id) => `${P}${id}`),
		});
		let product: Product | null = null;
		const categoryOf = async (orderId: string) =>
			(
				await AnalyticsDailyAggregateModel.findOne({ grain: 'sales', 'dims.orderId': `${P}${orderId}` })
					.lean<{ dims: { categoryId: string | null } }>()
					.exec()
			)?.dims.categoryId;
		/** The order's one line, sold as this item; `categoryIds` when it kept the categories of its day. */
		const soldAs = (id: string, line: Record<string, unknown>) =>
			OrderModel.collection.updateOne(raw({ _id: `${P}${id}` }), {
				$set: Object.fromEntries(Object.entries(line).map(([key, value]) => [`lines.0.${key}`, value])),
			});
		const refile = (from: string[], to: string[], after?: () => void) =>
			tx.withTransaction(async (context) => {
				await products.change(filed(from), filed(to), { context });
				after?.();
			});

		beforeEach(async () => {
			await insertRaw(ProductModel, {
				_id: `${P}p1`,
				sku: `${P}P1`,
				slug: `${P}p1`,
				title: { en: 'Red Katan', bn: 'লাল কাতান' },
				productKind: 'simple',
				status: 'live',
				basePriceINR: 5250,
				categoryIds: [`${P}katan`],
				media: { imageAssetIds: [], videoAssetIds: [] },
			});
			await insertRaw(ProductVariantModel, {
				_id: `${P}v1`,
				productId: `${P}p1`,
				sku: `${P}V1`,
				priceINR: 5250,
				optionSelections: [],
				optionSelectionHash: 'one',
				status: 'live',
			});
			product = await products.findById(`${P}p1`);
			// Sold long before the look-back days: as an item without a category of its own, as a line that names no item,
			// and as one that kept the category of its day.
			for (const id of ['o1', 'o2', 'o3']) await seedOrder(id);
			await soldAs('o1', { variationId: `${P}v1` });
			await soldAs('o3', { variationId: `${P}v1`, categoryIds: [`${P}katan`], mainCategoryId: `${P}katan` });
			await refresh('all');
		});

		it('counts what sold without a category of its own where the product stands now; a line keeps the one it was sold under', async () => {
			expect([await categoryOf('o1'), await categoryOf('o2'), await categoryOf('o3')]).toEqual(
				Array(3).fill(`${P}katan`),
			);
			await refile(['katan'], ['silk', 'katan']);
			expect([await listedFor('o1'), await listedFor('o2'), await listedFor('o3')]).toEqual([1, 1, 0]);
			expect(await refresh()).toMatchObject({ orders: 2 });
			expect([await categoryOf('o1'), await categoryOf('o2'), await categoryOf('o3')]).toEqual([
				`${P}silk`,
				`${P}silk`,
				`${P}katan`,
			]);
		});

		it('lists nothing when only a further category changes, or when the save is undone', async () => {
			await refile(['katan'], ['katan', 'silk']);
			await expect(
				refile(['katan', 'silk'], ['silk'], () => {
					throw new Error('refused later in the same step');
				}),
			).rejects.toThrow('refused later in the same step');
			expect(await InsightOrderChangeModel.countDocuments({}).exec()).toBe(0);
		});
	});

	it('a slow refresh that read an order before it changed never writes over the refresh that read it after', async () => {
		await seedOrder('o1');
		await orderChanged(`${P}o1`, null);
		const slow = new MongoInsightsRepository(7);
		const read = signal();
		const go = signal();
		// Held after it has read the order, before it reads the order's credit notes and writes: `gstRates` is between.
		const rates = vi
			.spyOn(slow as unknown as { gstRates(): Promise<readonly []> }, 'gstRates')
			.mockImplementationOnce(async () => {
				read.give();
				await go.given;
				return [];
			});
		const first = slow.refresh({ mode: 'changed', settings, now: NOW });
		await read.given;
		// Meanwhile the order is cancelled, and another copy's refresh works the list off with what it reads now.
		await new MongoOrderRepository().updateStatus(`${P}o1`, 'cancelled');
		await refresh();
		expect(await rowsOf('sales', 'o1')).toHaveLength(0);
		go.give();
		// The slow one's list row was taken: it gives its rows up instead of bringing the cancelled sale back.
		expect(await first).toEqual({ orders: 0, rows: 0 });
		expect(rates).toHaveBeenCalledTimes(1);
		expect(await rowsOf('sales', 'o1')).toHaveLength(0);
	});

	it('two refreshes at once both finish, write each row once and leave the list empty', async () => {
		const ids = Array.from({ length: 30 }, (_, at) => `m${at}`);
		for (const id of ids) await seedOrder(id);
		await orderChanged(
			ids.map((id) => `${P}${id}`),
			null,
		);
		const [one, two] = await Promise.all([refresh(), refresh()]);
		// Each order is taken by one of the two, never by both.
		expect(one.orders + two.orders).toBe(30);
		expect(one.rows + two.rows).toBe(30);
		const rows = await AnalyticsDailyAggregateModel.find(
			raw({ grain: 'sales', 'dims.orderId': { $regex: `^${P}m` } }),
		)
			.lean<Array<{ _id: string }>>()
			.exec();
		expect(rows).toHaveLength(30);
		expect(new Set(rows.map((row) => row._id)).size).toBe(30);
		expect(await InsightOrderChangeModel.countDocuments({}).exec()).toBe(0);
	});

	it('changes saved while a refresh runs are kept: after the next refresh every one of them shows', async () => {
		const ids = Array.from({ length: 30 }, (_, at) => `m${at}`);
		for (const id of ids) await seedOrder(id);
		await orderChanged(
			ids.map((id) => `${P}${id}`),
			null,
		);
		const running = refresh();
		// Ten returns land while the refresh is reading and writing.
		await Promise.all(ids.slice(0, 10).map((id) => returns.insert(orderReturn(`r-${id}`, id))));
		await running;
		await refresh();
		const back = await AnalyticsDailyAggregateModel.countDocuments(
			raw({ grain: 'returns', 'dims.orderId': { $regex: `^${P}m` } }),
		).exec();
		expect(back).toBe(10);
		expect(await InsightOrderChangeModel.countDocuments({}).exec()).toBe(0);
	});

	it('the order store lists an order whose status it saves', async () => {
		await seedOrder('o1');
		await new MongoOrderRepository().updateStatus(`${P}o1`, 'cancelled');
		expect(await listedFor('o1')).toBe(1);
		await refresh();
		// A cancelled order is no sale: its rows are gone.
		expect(await rowsOf('sales', 'o1')).toHaveLength(0);
	});

	it('a cancelled first order makes the customer’s next one their first, and paying it again undoes that', async () => {
		const later = new Date('2030-04-10T06:00:00.000Z');
		await seedOrder('o1');
		await seedOrder('o2');
		await seedOrder('o3');
		for (const id of ['o1', 'o2', 'o3'])
			await OrderModel.collection.updateOne(raw({ _id: `${P}${id}` }), {
				$set: { buyer: { kind: 'person', customerId: `${P}c1` }, ...(id === 'o1' ? {} : { createdAt: later }) },
			});
		await OrderModel.collection.updateOne(raw({ _id: `${P}o3` }), {
			$set: { createdAt: new Date('2030-05-10T06:00:00.000Z') },
		});
		const types = async () => {
			const rows = await AnalyticsDailyAggregateModel.find(raw({ grain: 'sales', 'dims.customerId': `${P}c1` }))
				.sort({ date: 1 })
				.lean<Array<{ dims: { orderId: string; customerType: string } }>>()
				.exec();
			return rows.map((row) => [row.dims.orderId.slice(P.length), row.dims.customerType]);
		};
		await refresh('all');
		expect(await types()).toEqual([
			['o1', 'new'],
			['o2', 'returning'],
			['o3', 'returning'],
		]);
		const orders = new MongoOrderRepository();
		await orders.updateStatus(`${P}o1`, 'cancelled');
		await refresh();
		expect(await types()).toEqual([
			['o2', 'new'],
			['o3', 'returning'],
		]);
		await orders.updateStatus(`${P}o1`, 'placed');
		await refresh();
		expect(await types()).toEqual([
			['o1', 'new'],
			['o2', 'returning'],
			['o3', 'returning'],
		]);
		expect(await InsightOrderChangeModel.countDocuments({}).exec()).toBe(0);
	});

	it('a write made outside any transaction is listed with it, and a refused one lists nothing', async () => {
		await seedOrder('o1');
		await notes.insert(creditNote('cn1', 'o1'));
		expect(await listedFor('o1')).toBe(1);
		// The same note again is refused by its own key: the listing goes with it.
		await expect(notes.insert(creditNote('cn1', 'o1'))).rejects.toThrow('duplicate_credit_note');
		// A save from an older reading is refused, and lists nothing either.
		await expect(notes.save(creditNote('cn1', 'o1'), 99)).rejects.toThrow('credit_note_changed');
		expect(await listedFor('o1')).toBe(1);
	});

	it('making every row again keeps the rows of orders that are there and removes those of an order that is gone', async () => {
		await seedOrder('o1');
		await seedOrder('o2');
		await refresh('all');
		await OrderModel.collection.deleteOne(raw({ _id: `${P}o2` }));
		await refresh('all');
		expect(await rowsOf('sales', 'o1')).toHaveLength(1);
		expect(await rowsOf('sales', 'o2')).toHaveLength(0);
	});

	it('settings every row is written with ask for every order in their own step, and the next refresh follows them', async () => {
		const kinds = async () =>
			AnalyticsDailyAggregateModel.distinct('dims.kindId', { 'dims.orderId': { $regex: `^${P}` } }).exec();
		await insertRaw(CategoryModel, {
			...{ _id: `${P}katan`, slug: `${P}katan`, name: { en: 'Katan' } },
			path: [`${P}silk`, `${P}katan`],
		});
		for (const id of ['o1', 'o2']) await seedOrder(id);
		await OrderModel.collection.updateMany(mine, {
			$set: { 'lines.0.categoryIds': [`${P}katan`], 'lines.0.mainCategoryId': `${P}katan` },
		});
		await refresh('all');
		expect(await kinds()).toEqual([`${P}silk`]);

		const { updatedAt: _at, updatedBy: _by, ...input } = settings;
		const second = { ...input, kindLevel: 2 };
		const stopped = tx.withTransaction(async (context) => {
			await repo.saveSettings(second, 'Owner', NOW, context);
			throw new Error('the server stopped');
		});
		await expect(stopped).rejects.toThrow('the server stopped');
		expect(await refresh()).toEqual({ orders: 0, rows: 0 });

		// The save alone: the server stopped before the refresh that follows it. This one still holds the settings before.
		await repo.saveSettings(second, 'Owner', NOW);
		expect(await refresh()).toMatchObject({ orders: 2 });
		expect(await kinds()).toEqual([`${P}katan`]);
		expect(await refresh()).toEqual({ orders: 0, rows: 0 });
		// Packing isn't written into a row: nothing is asked for.
		await repo.saveSettings({ ...second, revision: 1, packingPerOrder: 20 }, 'Owner', NOW);
		expect(await refresh()).toEqual({ orders: 0, rows: 0 });
	});

	it('the nightly refresh rewrites an order saved in the look-back days that nothing listed', async () => {
		await seedOrder('o1');
		// Saved by something that lists nothing (a write straight to the collection), a week before the run.
		await OrderModel.collection.updateOne(raw({ _id: `${P}o1` }), {
			$set: { updatedAt: new Date('2031-05-25T06:00:00.000Z') },
		});
		expect(await refresh('changed')).toEqual({ orders: 0, rows: 0 });
		const night = await refresh('recent');
		expect(night.orders).toBeGreaterThanOrEqual(1);
		expect(await rowsOf('sales', 'o1')).toHaveLength(1);
	});
});

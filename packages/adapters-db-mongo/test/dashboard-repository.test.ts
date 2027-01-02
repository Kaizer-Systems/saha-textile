import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	CreditNoteModel,
	CustomerModel,
	OrderModel,
	ProductModel,
	ProductVariantModel,
	ReviewModel,
} from '../src/models/index';
import { MongoDashboardRepository } from '../src/repositories/index';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

const P = runPrefix('dashboard');
const repo = new MongoDashboardRepository();

/** Far in the future, so rows left by other suites never fall inside these ranges. */
const range = { from: '2090-01-01T00:00:00.000Z', to: '2091-01-01T00:00:00.000Z' };
const at = (day: string) => new Date(`${day}T06:00:00.000Z`);
const title = (en: string) => ({ en });

const line = (productId: string, quantity: number, unit: number) => ({
	productId,
	title: title(productId),
	sku: `${productId}_sku`,
	quantity,
	unitPriceINR: unit,
	lineTotalINR: unit * quantity,
});

const order = (
	id: string,
	status: string,
	createdAt: Date,
	totalINR: number,
	lines: unknown[] = [],
	shipsFromLocationId?: string,
) => ({
	_id: `${P}${id}`,
	...(shipsFromLocationId ? { shipsFromLocationId: `${P}${shipsFromLocationId}` } : {}),
	orderNumber: `${P}${id}`,
	userId: null,
	currency: 'INR',
	lines,
	subtotalINR: totalINR,
	subtotalPaid: totalINR,
	totalINR,
	totalPaid: totalINR,
	status,
	createdAt,
	updatedAt: createdAt,
});

describe.skipIf(!hasMongoEnv())('dashboard repository (integration, rs0)', () => {
	beforeAll(async () => {
		await connectMongo();
		await Promise.all([ProductVariantModel.syncIndexes(), OrderModel.syncIndexes(), ReviewModel.syncIndexes()]);
		for (const doc of [
			order('paid', 'paid', at('2090-03-10'), 1000, [line(`${P}a`, 2, 400), line(`${P}b`, 1, 200)], 'store'),
			// The same product on two lines of one order is one order (da-top).
			order(
				'delivered',
				'delivered',
				at('2090-03-20'),
				500,
				[line(`${P}a`, 1, 300), line(`${P}a`, 1, 200)],
				'store',
			),
			order('shipped', 'shipped', at('2090-06-01'), 300, [line(`${P}b`, 1, 300)]),
			order('pending', 'pending', at('2090-03-11'), 9999, [line(`${P}c`, 99, 100)]),
			order('refunded', 'refunded', at('2090-03-12'), 9999, [line(`${P}c`, 99, 100)]),
			order('outside', 'paid', at('2091-02-01'), 9999, [line(`${P}c`, 99, 100)]),
			// 19:00 UTC on 31 March is already April in India.
			order('late', 'paid', new Date('2090-03-31T19:00:00.000Z'), 700),
		]) {
			await insertRaw(OrderModel, doc);
		}
		const note = (id: string, status: string, date: string, totalINR: number) => ({
			_id: `${P}${id}`,
			gstin: `${P}gstin`,
			status,
			kind: 'goods_returned',
			date,
			totalINR,
		});
		for (const doc of [
			note('cn1', 'issued', '2090-03-05', 250),
			note('cn2', 'issued', '2090-03-28', 100),
			note('cn3', 'issued', '2090-05-01', 75),
			note('cancelled', 'cancelled', '2090-03-06', 9999),
			note('draft', 'draft', '2090-03-07', 9999),
			// The range ends at midnight UTC, 05:30 on 1 January in India, so 1 January is its last day.
			note('after', 'issued', '2091-01-02', 9999),
		]) {
			await insertRaw(CreditNoteModel, doc);
		}
	});

	afterAll(async () => {
		const byId = { _id: { $regex: `^${P}` } };
		await Promise.all([
			OrderModel.deleteMany(byId),
			ProductModel.deleteMany(byId),
			ProductVariantModel.deleteMany(byId),
			ReviewModel.deleteMany(byId),
			CustomerModel.deleteMany(byId),
			CreditNoteModel.deleteMany(byId),
		]);
		await disconnectMongo();
	});

	it('adds up purchased orders inside the range only', async () => {
		await expect(repo.salesTotals(range)).resolves.toEqual({ revenueINR: 2500, orders: 4 });
	});

	it('answers zero for a range with no sales', async () => {
		const empty = { from: '2095-01-01T00:00:00.000Z', to: '2095-02-01T00:00:00.000Z' };
		await expect(repo.salesTotals(empty)).resolves.toEqual({ revenueINR: 0, orders: 0 });
	});

	it('groups revenue and orders by month in India time', async () => {
		await expect(repo.revenueByMonth(range)).resolves.toEqual([
			{ month: '2090-03', revenueINR: 1500, orders: 2 },
			{ month: '2090-04', revenueINR: 700, orders: 1 },
			{ month: '2090-06', revenueINR: 300, orders: 1 },
		]);
	});

	it('adds up issued credit notes by the month of their own date, the last day of the range included', async () => {
		await expect(repo.returnsByMonth(range)).resolves.toEqual([
			{ month: '2090-03', returnsINR: 350 },
			{ month: '2090-05', returnsINR: 75 },
		]);
		// An end at midnight in India leaves that day out.
		const march = { from: '2090-02-28T18:30:00.000Z', to: '2090-03-27T18:30:00.000Z' };
		await expect(repo.returnsByMonth(march)).resolves.toEqual([{ month: '2090-03', returnsINR: 250 }]);
	});

	it('adds up sales by the location orders ship from, the best first', async () => {
		await expect(repo.salesByLocation(range)).resolves.toEqual([
			{ locationId: `${P}store`, revenueINR: 1500, orders: 2 },
			{ locationId: null, revenueINR: 1000, orders: 2 },
		]);
	});

	it('ranks products by units sold, keeping the latest title, with the average price and orders counted once', async () => {
		const [first, second] = await repo.topProducts(range, 2);
		expect(first).toEqual({
			productId: `${P}a`,
			title: title(`${P}a`),
			lastSoldAt: at('2090-03-20').toISOString(),
			soldBy: 'piece',
			averagePriceINR: 325,
			orders: 2,
			quantitySold: 4,
			metresSold: null,
			revenueINR: 1300,
		});
		expect(second).toMatchObject({
			productId: `${P}b`,
			orders: 2,
			quantitySold: 2,
			revenueINR: 500,
			averagePriceINR: 250,
		});
	});

	it('adds up what orders come to without the pieces left out of them', async () => {
		const year = { from: '2096-01-01T00:00:00.000Z', to: '2097-01-01T00:00:00.000Z' };
		// ₹3,000 as placed, of which ₹1,000 went back with a stock-out note.
		await insertRaw(OrderModel, {
			...order('short', 'paid', at('2096-02-01'), 3000, [], 'store'),
			balance: { totalINR: 3000, leftOutINR: 1000 },
		});
		await expect(repo.salesTotals(year)).resolves.toEqual({ revenueINR: 2000, orders: 1 });
		await expect(repo.revenueByMonth(year)).resolves.toEqual([{ month: '2096-02', revenueINR: 2000, orders: 1 }]);
		await expect(repo.salesByLocation(year)).resolves.toEqual([
			{ locationId: `${P}store`, revenueINR: 2000, orders: 1 },
		]);
	});

	it('counts a cut of fabric as one piece at its price per metre, and no set line (R4-13)', async () => {
		const year = { from: '2095-01-01T00:00:00.000Z', to: '2096-01-01T00:00:00.000Z' };
		await insertRaw(ProductModel, {
			_id: `${P}mulmul`,
			slug: `${P}mulmul`,
			sku: `${P}mulmul`,
			status: 'live',
			soldBy: 'metre',
		});
		await insertRaw(
			OrderModel,
			order('fabric', 'paid', at('2095-02-01'), 0, [
				// 5.5 m at ₹400 a metre, with a ₹200 coupon: ₹2,000.
				{ ...line(`${P}mulmul`, 55, 40), couponINR: 200 },
				// 4.5 m at ₹400: ₹1,800.
				line(`${P}mulmul`, 45, 40),
				// A set at ₹0 and its two pieces.
				{ ...line(`${P}set`, 1, 0), role: 'bundle' },
				{ ...line(`${P}saree`, 2, 1500), role: 'piece' },
				// Three ordered, one left out on the stock-out note: two at ₹1,000.
				{ ...line(`${P}stole`, 3, 1000), leftOut: [{ quantity: 1 }] },
				// Left out whole.
				{ ...line(`${P}none`, 1, 900), leftOut: [{ quantity: 1 }] },
			]),
		);
		const rows = await repo.topProducts(year, 9);
		// Two pieces each; the dearest first. 10 m of fabric came to ₹3,800: ₹380 a metre.
		expect(
			rows.map((row) => [
				row.productId.slice(P.length),
				row.soldBy,
				row.quantitySold,
				row.metresSold,
				row.revenueINR,
				row.averagePriceINR,
			]),
		).toEqual([
			['mulmul', 'metre', 2, 10, 3800, 380],
			['saree', 'piece', 2, null, 3000, 1500],
			['stole', 'piece', 2, null, 2000, 1000],
		]);
	});

	it('stops at the limit', async () => {
		await expect(repo.topProducts(range, 1)).resolves.toHaveLength(1);
	});

	it('lists the newest orders in any status', async () => {
		const [newest] = await repo.recentOrders(1);
		expect(newest?.createdAt).toBeDefined();
		const orders = await repo.recentOrders(50);
		const dates = orders.map((row) => row.createdAt ?? '');
		expect(dates).toEqual([...dates].sort().reverse());
	});

	// Other suites write customers at the same time, so this checks the question it asks.
	it('counts every customer but the deleted', async () => {
		const count = vi.spyOn(CustomerModel, 'countDocuments');
		await expect(repo.customerCount()).resolves.toEqual(expect.any(Number));
		expect(count).toHaveBeenCalledWith({ status: { $ne: 'deleted' } });
		count.mockRestore();
	});

	describe('lowestStock', () => {
		const product = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
			_id: `${P}${id}`,
			title: title(id),
			slug: `${P}${id}`,
			sku: `${P}${id}`,
			status,
			categoryIds: [`${P}cat`],
			...extra,
		});
		const variant = (id: string, productId: string, quantity: number, extra: Record<string, unknown> = {}) => ({
			_id: `${P}${id}`,
			productId: `${P}${productId}`,
			sku: `${P}${id}_sku`,
			status: 'live',
			optionSelectionHash: id,
			stock: { tracked: true, quantity, lowStockThreshold: null },
			...extra,
		});

		beforeAll(async () => {
			for (const doc of [
				product('p1', 'live', { lowStockThreshold: 4, media: { gallery: ['asset_1', 'asset_2'] } }),
				product('p2', 'draft'),
				product('p3', 'live', { categoryIds: [`${P}other`] }),
			]) {
				await insertRaw(ProductModel, doc);
			}
			for (const doc of [
				variant('v1', 'p1', -5000),
				variant('v2', 'p1', -4000, { stock: { tracked: true, quantity: -4000, lowStockThreshold: 2 } }),
				variant('hidden', 'p2', -6000),
				variant('other', 'p3', -3000),
				variant('untracked', 'p1', -7000, { stock: { tracked: false, quantity: -7000 } }),
				variant('disabled', 'p1', -8000, { status: 'disabled' }),
			]) {
				await insertRaw(ProductVariantModel, doc);
			}
		});

		it('lists live tracked variants of live products, lowest first', async () => {
			await expect(repo.lowestStock({ limit: 3 })).resolves.toEqual([
				{
					variantId: `${P}v1`,
					productId: `${P}p1`,
					sku: `${P}v1_sku`,
					title: title('p1'),
					galleryAssetId: 'asset_1',
					soldBy: 'piece',
					quantity: -5000,
					variantThreshold: null,
					productThreshold: 4,
				},
				expect.objectContaining({ variantId: `${P}v2`, variantThreshold: 2 }),
				expect.objectContaining({
					variantId: `${P}other`,
					galleryAssetId: null,
					productThreshold: null,
				}),
			]);
		});

		it('puts 4 m of fabric before 5 pieces (R4-13)', async () => {
			await insertRaw(ProductModel, product('f1', 'live', { categoryIds: [`${P}mix`], soldBy: 'metre' }));
			await insertRaw(ProductModel, product('s1', 'live', { categoryIds: [`${P}mix`] }));
			await insertRaw(ProductVariantModel, variant('s5', 's1', 5));
			await insertRaw(ProductVariantModel, variant('f40', 'f1', 40));
			const rows = await repo.lowestStock({ limit: 8, categoryId: `${P}mix` });
			expect(rows.map((row) => [row.sku, row.soldBy, row.quantity])).toEqual([
				[`${P}f40_sku`, 'metre', 40],
				[`${P}s5_sku`, 'piece', 5],
			]);
		});

		it('counts what is free to sell, without the pieces held and kept for orders', async () => {
			await insertRaw(ProductModel, product('k1', 'live', { categoryIds: [`${P}kept`] }));
			const stock = { tracked: true, quantity: 5, held: 1, reserved: 3, lowStockThreshold: null };
			await insertRaw(ProductVariantModel, variant('k5', 'k1', 5, { stock }));
			await insertRaw(ProductVariantModel, variant('k2', 'k1', 2));
			const rows = await repo.lowestStock({ limit: 8, categoryId: `${P}kept` });
			expect(rows.map((row) => [row.variantId, row.quantity])).toEqual([
				[`${P}k5`, 1],
				[`${P}k2`, 2],
			]);
		});

		it('narrows to a category', async () => {
			const rows = await repo.lowestStock({ limit: 8, categoryId: `${P}other` });
			expect(rows.map((row) => row.variantId)).toEqual([`${P}other`]);
		});

		it('finds nothing in an empty category', async () => {
			await expect(repo.lowestStock({ limit: 8, categoryId: `${P}none` })).resolves.toEqual([]);
		});
	});

	it('lists the newest reviews in any moderation state', async () => {
		await insertRaw(ReviewModel, {
			_id: `${P}r1`,
			productId: `${P}p1`,
			userId: `${P}c1`,
			orderId: `${P}paid`,
			rating: 5,
			body: 'Lovely',
			status: 'pending',
			createdAt: at('2099-01-01'),
		});
		const [newest] = await repo.latestReviews(1);
		expect(newest).toMatchObject({ id: `${P}r1`, status: 'pending', rating: 5 });
	});
});

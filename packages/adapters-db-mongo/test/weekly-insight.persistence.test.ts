import { runWeeklyInsight, type PurchasedOrder } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { ProductInsightSetModel, ProductModel, ProductRelationModel } from '../src/models/index';
import { MongoProductRelationRepository } from '../src/repositories/merchandising.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoProductInsightSetRepository } from '../src/repositories/stock-alert.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * The Monday job against the replica set: the badges, what is bought together and the week's own record change
 * together, and a product that keeps its badge isn't touched. The badges and the job's relations are the whole
 * collection's, so this file needs a database of its own.
 */
const P = 'weekly_';
const raw = (filter: object) => filter as never;
const mine = raw({ _id: { $regex: `^${P}` } });

describe.skipIf(!hasMongoEnv())('the weekly insight job (integration, rs0)', () => {
	const sets = new MongoProductInsightSetRepository();
	const run = (now: string, ...pairs: Array<[string, string]>) => {
		async function* eachPurchased(): AsyncGenerator<PurchasedOrder> {
			for (const ids of pairs)
				yield { placedAt: now, lines: ids.map((id) => ({ productId: `${P}${id}`, quantity: 1 })) };
		}
		return runWeeklyInsight({
			orders: { eachPurchased },
			products: new MongoProductRepository(),
			relations: new MongoProductRelationRepository(),
			insightSets: sets,
			transactions: new MongoTransactionManager(),
			now: () => new Date(now),
		});
	};
	const shown = async () => ({
		badges: await ProductModel.distinct('_id', { insightBadges: 'bestseller', _id: { $regex: `^${P}` } }).exec(),
		together: await ProductRelationModel.distinct('targetId', { source: 'insight_set' }).exec(),
		weeks: await ProductInsightSetModel.distinct('_id').exec(),
	});
	const wipe = () =>
		Promise.all([
			ProductModel.collection.deleteMany(mine),
			ProductRelationModel.deleteMany({ source: 'insight_set' }).exec(),
			ProductInsightSetModel.deleteMany({}).exec(),
		]);

	beforeAll(async () => {
		await connectMongo();
		await wipe();
		for (const id of ['a', 'b', 'c'])
			await insertRaw(ProductModel, {
				_id: `${P}${id}`,
				sku: `${P}${id}`,
				slug: `${P}${id}`,
				status: 'live',
				title: { en: id },
				insightBadges: [],
				updatedAt: new Date('2031-01-01T00:00:00.000Z'),
			});
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it("keeps last week's lists until this week's are whole, and leaves a product that keeps its badge as it is", async () => {
		await run('2031-06-02T04:00:00.000Z', ['a', 'b']);
		const first = await shown();
		expect(first).toMatchObject({ badges: [`${P}a`, `${P}b`], together: [`${P}a`, `${P}b`] });
		expect(first.weeks).toHaveLength(1);
		const savedAt = async (id: string) =>
			(await ProductModel.findById(`${P}${id}`).select('updatedAt').lean<{ updatedAt: Date }>().exec())
				?.updatedAt;
		const before = await savedAt('a');

		vi.spyOn(sets, 'save').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(run('2031-06-09T04:00:00.000Z', ['a', 'c'])).rejects.toThrow('the server stopped');
		expect(await shown()).toEqual(first);

		await run('2031-06-09T04:00:00.000Z', ['a', 'c']);
		expect(await shown()).toMatchObject({ badges: [`${P}a`, `${P}c`], together: [`${P}a`, `${P}c`] });
		expect(await savedAt('a')).toEqual(before);

		// The same Monday again, as after a stop: the same week's rows.
		await run('2031-06-09T04:00:00.000Z', ['a', 'c']);
		expect((await shown()).weeks).toHaveLength(2);
		await run('2031-06-16T04:00:00.000Z');
		expect(await shown()).toMatchObject({ badges: [], together: [] });
	});
});

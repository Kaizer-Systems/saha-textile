import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { ProductModel } from '../src/models/index';
import { MongoProductRepository } from '../src/repositories/product.repository';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(!hasMongoEnv())('product paging (integration)', () => {
	const products = new MongoProductRepository();
	const tag = `paging-${randomUUID()}`;
	const sameDate = new Date('2026-01-01T00:00:00.000Z');

	beforeAll(async () => {
		await connectMongo();
		await ProductModel.collection.insertMany(
			Array.from({ length: 30 }, (_, index) => ({
				_id: `prd_paging_${tag}_${String(index).padStart(2, '0')}` as never,
				type: 'simple',
				sku: `${tag}-${index}`,
				slug: `${tag}-${index}`,
				title: { en: `Paging ${index}` },
				basePriceINR: 1000,
				status: 'live',
				tags: [tag],
				createdAt: sameDate,
				updatedAt: sameDate,
			})),
		);
	});

	afterAll(async () => {
		await ProductModel.deleteMany({ tags: tag }).exec();
		await disconnectMongo();
	});

	it('returns every product once when they share a date', async () => {
		const seen: string[] = [];
		for (let page = 1; page <= 3; page += 1) {
			const { items } = await products.list({ audience: 'admin', tagIds: [tag], page, pageSize: 10 });
			seen.push(...items.map((product) => product.id));
		}

		expect(seen).toHaveLength(30);
		expect(new Set(seen).size).toBe(30);
	});

	it('goes on after an id, whatever its status, and a product deleted meanwhile moves none of the others', async () => {
		const id = (at: number) => `prd_paging_${tag}_${String(at).padStart(2, '0')}`;
		await ProductModel.updateOne({ _id: id(12) }, { $set: { status: 'draft', showOnShop: false } }).exec();
		await ProductModel.collection.updateOne({ _id: id(13) as never }, { $unset: { updatedAt: 1 } });
		const first = await products.listAfter(`prd_paging_${tag}_`, 10);
		expect(first.map((product) => product.id)).toEqual(Array.from({ length: 10 }, (_, at) => id(at)));
		await ProductModel.deleteOne({ _id: id(3) }).exec();
		const second = await products.listAfter(id(9), 5);
		expect(second.map((product) => product.id)).toEqual([10, 11, 12, 13, 14].map(id));

		const standings = await products.listStandings({ after: id(10), limit: 3 });
		expect(standings).toEqual([
			{ id: id(11), status: 'live', showOnShop: true, updatedAt: sameDate.toISOString() },
			{ id: id(12), status: 'draft', showOnShop: false, updatedAt: expect.any(String) },
			{ id: id(13), status: 'live', showOnShop: true, updatedAt: undefined },
		]);
		const named = await products.listStandings({ ids: [id(20), id(3), id(29)] });
		expect(named.map((product) => product.id).sort()).toEqual([id(20), id(29)]);
	});
});

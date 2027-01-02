import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildMongoConfig } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { AddonTemplateModel } from '../src/models/merchandising.model';
import { ProductModel } from '../src/models/index';
import { MongoAddonTemplateRepository } from '../src/repositories/addon-template.repository';
import { MongoProductRepository } from '../src/repositories/product.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';

/**
 * A price edit from the admin's add-on list must not replace a template's measurement fields.
 *
 *   RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

const field = (code: string, min: number, max: number) => ({
	code,
	label: { en: code },
	type: 'number',
	unit: 'in',
	required: true,
	validation: { min, max, step: 0.5 },
});

describe.runIf(hasMongoEnv())('add-on template persistence (rs0)', () => {
	const repo = new MongoAddonTemplateRepository();
	const code = `it-blouse-${randomUUID().slice(0, 8)}`;

	beforeAll(async () => {
		await connectMongo();
		await AddonTemplateModel.create({
			_id: randomUUID(),
			code,
			label: 'Blouse measurements',
			priceINR: 0,
			fields: [field('shoulder', 10, 24), field('chest', 24, 50), field('waist', 22, 48), field('sleeve', 4, 26)],
		});
	});

	afterAll(async () => {
		await AddonTemplateModel.deleteMany({ code }).exec();
		await disconnectMongo();
	});

	it('keeps every field through a save of the whole template', async () => {
		const before = await repo.findByCode(code);
		await repo.save({
			code,
			label: { en: 'Blouse measurements' },
			priceINR: 900,
			sizeGuide: [{ size: 'M', values: { chest: 36 } }],
			fields: before?.fields ?? [],
		});

		const saved = await repo.findByCode(code);
		expect(saved?.priceINR).toBe(900);
		expect(saved?.sizeGuide).toEqual([{ size: 'M', values: { chest: 36 } }]);
		expect(saved?.fields.map((row) => [row.code, row.min, row.max])).toEqual([
			['shoulder', 10, 24],
			['chest', 24, 50],
			['waist', 22, 48],
			['sleeve', 4, 26],
		]);
	});

	it('answers with the time it was saved, which a product that names it leaves as it is', async () => {
		const before = (await repo.findByCode(code))!;
		const saved = await repo.save({ ...before, priceINR: 950 });
		expect(saved).toEqual({ ...before, priceINR: 950, updatedAt: expect.any(String) });
		expect(Date.parse(saved.updatedAt!)).toBeGreaterThanOrEqual(Date.parse(before.updatedAt!));
		await new Promise((done) => setTimeout(done, 5));
		expect(await repo.claim(code)).toBe(true);
		expect(await repo.findByCode(code)).toEqual(saved);
	});

	it('is read as its step has left it, and as it was when the step stops', async () => {
		const before = (await repo.findByCode(code))!;
		const step = new MongoTransactionManager().withTransaction(async () => {
			await repo.save({ ...before, priceINR: 1 });
			expect((await repo.findByCode(code))?.priceINR).toBe(1);
			throw new Error('the line was not written');
		});
		await expect(step).rejects.toThrow('the line was not written');
		expect(await repo.findByCode(code)).toEqual(before);
	});

	it('is deleted or named by a product, never both, when the two come at once (B-18)', async () => {
		const products = new MongoProductRepository();
		const transactions = new MongoTransactionManager();
		const stamp = randomUUID().slice(0, 8);
		await AddonTemplateModel.init();
		await ProductModel.init();
		try {
			for (let round = 0; round < 12; round += 1) {
				const own = `race-${stamp}-${round}`;
				const productId = `prd-${own}`;
				await AddonTemplateModel.create({ _id: randomUUID(), code: own, label: 'Race', priceINR: 1 });
				await ProductModel.collection.insertOne({
					_id: productId,
					sku: own,
					slug: own,
					status: 'draft',
					addonTemplateCode: null,
				} as never);
				const name = transactions.withTransaction(async () => {
					if (!(await repo.claim(own))) return false;
					await ProductModel.updateOne(
						{ _id: productId },
						{ $set: { addonTemplateCode: own } },
						{ session: sessionFrom() },
					).exec();
					return true;
				});
				const remove = transactions.withTransaction(async () => {
					if ((await products.usingAddonTemplate(own)).count) return false;
					await repo.remove(own);
					return true;
				});
				const [named, removed] = await Promise.all([name, remove]);
				expect([named, removed].filter(Boolean)).toHaveLength(1);
				expect((await repo.findByCode(own)) === null).toBe(removed);
				expect(await products.usingAddonTemplate(own)).toEqual(
					named ? { count: 1, skus: [own] } : { count: 0, skus: [] },
				);
			}
			await ProductModel.collection.insertOne({
				_id: `prd-gone-${stamp}`,
				sku: `gone-${stamp}`,
				slug: `gone-${stamp}`,
				status: 'live',
				addonTemplateCode: `gone-${stamp}`,
				optionGroups: [{ terms: [{ code: 'sewn', requiresMeasurements: true }] }],
			} as never);
			const gone = await products.listLiveWithoutAddonTemplate(500);
			expect(gone.filter((row) => row.sku.includes(stamp)).map((row) => row.sku)).toEqual([`gone-${stamp}`]);
		} finally {
			await ProductModel.deleteMany({ sku: { $regex: stamp } }).exec();
			await AddonTemplateModel.deleteMany({ code: { $regex: stamp } }).exec();
		}
	});
});

import { DateRulesSettings } from '@saha-textile/contracts';
import { StaleRevisionError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { InventorySettingsModel, SiteSettingModel } from '../src/models/index';
import { MongoDateRulesRepository } from '../src/repositories/date-rules.repository';
import { MongoInventorySettingsRepository } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager, sessionFrom } from '../src/transaction-manager';
import { hasMongoEnv } from './mongo-test-env';

/** Settings › Date rules on a real replica set. Only this suite writes its row; it is taken away before and after. */
describe.runIf(hasMongoEnv())('the date rules’ settings (integration, rs0)', () => {
	const rules = new MongoDateRulesRepository();
	const stock = new MongoInventorySettingsRepository();
	const transactions = new MongoTransactionManager();
	const clear = () => SiteSettingModel.deleteOne({ _id: 'company.dateRules' }).exec();
	const undone = new Error('undone on purpose');

	beforeAll(async () => {
		await connectMongo();
	});
	beforeEach(clear);
	afterAll(async () => {
		await clear();
		await disconnectMongo();
	});

	it('reads the approved numbers until somebody saves, then what was saved', async () => {
		const before = await rules.get();
		expect(before).toEqual(DateRulesSettings.parse({}));
		const saved = await rules.save({ ...before, horizonMonths: 6 }, 0);
		expect(saved).toMatchObject({ horizonMonths: 6, revision: 1 });
		expect(await rules.get()).toEqual(saved);
	});

	it('two copies of the API saving at once: one save stands, the other is refused', async () => {
		const read = await rules.get();
		const both = await Promise.allSettled([
			rules.save({ ...read, staffBackDays: 3 }, read.revision),
			new MongoDateRulesRepository().save({ ...read, staffBackDays: 14 }, read.revision),
		]);
		expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		const refused = both.find((one) => one.status === 'rejected');
		expect((refused as PromiseRejectedResult).reason).toBeInstanceOf(StaleRevisionError);
		const now = await rules.get();
		expect(now.revision).toBe(1);
		await expect(rules.save(now, 0)).rejects.toBeInstanceOf(StaleRevisionError);
	});

	it('saves with the count’s distance in one step, or not at all', async () => {
		const read = await rules.get();
		const before = (await stock.get()).yearEndCount;
		const inside: unknown[] = [];
		const distance = async (context: Parameters<typeof sessionFrom>[0]) =>
			(
				await InventorySettingsModel.findById('inventory')
					.session(sessionFrom(context) ?? null)
					.lean<{ yearEndCount?: { rollDays?: number } }>()
					.exec()
			)?.yearEndCount?.rollDays;
		// Undone at the end, so the one stock settings row is as other suites left it.
		await expect(
			transactions.withTransaction(async (context) => {
				await rules.save({ ...read, claimBackDays: 60 }, read.revision, context);
				await stock.setCountRollDays(45, context);
				inside.push(await distance(context));
				await stock.setCountRollDays(null, context);
				inside.push(await distance(context));
				throw undone;
			}),
		).rejects.toBe(undone);
		expect(inside).toEqual([45, undefined]);
		expect((await rules.get()).claimBackDays).toBe(90);
		expect((await stock.get()).yearEndCount).toEqual(before);
	});
});

import { WageNotice } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { WageNoticeModel } from '../src/models/bank.model';
import { MongoWageNoticeRepository } from '../src/repositories/payroll.repository';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * The States' minimum-wage notices: kept by State and starting day, listed by the day they start, saved over themselves:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/wage-notices.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('minimum-wage notices store (integration, rs0)', () => {
	const P = runPrefix('wn');
	const repo = new MongoWageNoticeRepository();
	const notice = (from: string, unskilled: number) =>
		WageNotice.parse({
			id: `${P}${from}`,
			stateCode: '19',
			dated: '2027-02-20',
			number: '12/MW/2W-1/2027',
			from,
			levels: { unskilled },
			createdBy: null,
			createdAt: '2027-02-22T06:00:00.000Z',
		});
	const mine = async () => (await repo.list()).filter(({ id }) => id.startsWith(P));

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await WageNoticeModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('lists them by the day they start, gives one back as it was saved, and replaces its figures', async () => {
		await repo.save(notice('2027-07-01', 10_900_00));
		await repo.save(notice('2027-01-01', 14_000_00));
		expect((await mine()).map(({ from }) => from)).toEqual(['2027-01-01', '2027-07-01']);
		await repo.save(notice('2027-01-01', 10_400_00));
		expect(await repo.get(`${P}2027-01-01`)).toEqual(notice('2027-01-01', 10_400_00));
		expect(await mine()).toHaveLength(2);
		expect(await repo.get(`${P}2026-01-01`)).toBeNull();
	});
});

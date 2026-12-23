import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { StockAdjustmentModel } from '../src/models/index';
import { MongoAdjustmentRequestRepository } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Audit 2 B-14: a decision on a stock adjustment takes the request first, inside its transaction, so two approvers (or
 * two "Reverse" presses) at the same moment can't both move the stock.
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/adjustment-claim.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('claiming a stock adjustment for one decision (integration, rs0)', () => {
	const P = runPrefix('adj_claim');
	const id = (name: string) => `${P}${name}`;
	const requests = new MongoAdjustmentRequestRepository();
	const transactions = new MongoTransactionManager();
	const adjustment = (name: string, over: Record<string, unknown>) =>
		insertRaw(StockAdjustmentModel, {
			_id: id(name),
			kind: 'adjustment',
			requestedAt: '2026-06-20T05:00:00.000Z',
			...over,
		});

	beforeAll(async () => {
		await connectMongo();
		await adjustment('pending', { status: 'pending' });
		await adjustment('applied', { status: 'applied' });
		await adjustment('reversed', { status: 'applied', reversedBy: id('other') });
		await adjustment('raced', { status: 'pending' });
	});
	afterAll(async () => {
		await StockAdjustmentModel.deleteMany({ _id: { $regex: `^${P}` } }).exec();
		await disconnectMongo();
	});

	it('takes a pending request or an applied one not yet reversed, and nothing else', async () => {
		expect(await requests.claim(id('pending'), 'pending')).toBe(true);
		expect(await requests.claim(id('applied'), 'pending')).toBe(false);
		expect(await requests.claim(id('applied'), 'unreversed')).toBe(true);
		expect(await requests.claim(id('reversed'), 'unreversed')).toBe(false);
		expect(await requests.claim(id('missing'), 'pending')).toBe(false);
	});

	it('lets only one of two decisions at the same moment through', async () => {
		const decide = (by: string) =>
			transactions.withTransaction(async (context) => {
				if (!(await requests.claim(id('raced'), 'pending', context))) return 'refused';
				await StockAdjustmentModel.updateOne(
					{ _id: id('raced') },
					{ $set: { status: 'applied', decidedBy: by } },
					{ session: (context as { session: never }).session },
				).exec();
				return 'decided';
			});
		const outcomes = await Promise.all([decide('owner'), decide('super admin')]);
		expect(outcomes.sort()).toEqual(['decided', 'refused']);
		const doc = await StockAdjustmentModel.findById(id('raced')).lean<{ status: string }>().exec();
		expect(doc?.status).toBe('applied');
	});
});

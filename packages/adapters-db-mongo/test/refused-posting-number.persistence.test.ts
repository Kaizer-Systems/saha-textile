import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { SequenceModel } from '../src/models/purchasing.model';
import { MongoNumberAllocator } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * A refused posting never uses up a document number (audit 2 DT-03): every number is taken inside the transaction
 * that posts its voucher, so a voucher the books refuse (before the books start, a locked month) takes its number back
 * with it. Only this file's own counter is touched:
 *   node scripts/secrets/test-login.mjs run saha_textile_y_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/refused-posting-number.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('a refused posting and its number (integration, rs0)', () => {
	const allocator = new MongoNumberAllocator();
	const transactions = new MongoTransactionManager();
	const series = `${runPrefix('dt03')}EB`;

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await SequenceModel.deleteMany({ _id: { $regex: `^${series}` } });
		await disconnectMongo();
	});

	it('takes the number back when the posting in the same transaction is refused, and keeps it when it posts', async () => {
		expect(await transactions.withTransaction((context) => allocator.next(series, '2026-27', context))).toBe(1);
		await expect(
			transactions.withTransaction(async (context) => {
				await allocator.next(series, '2026-27', context);
				// The ledger refuses the voucher (voucher_problem:before_books_start) inside the same transaction.
				throw new Error('voucher_problem:before_books_start');
			}),
		).rejects.toThrow('voucher_problem:before_books_start');
		expect(await allocator.peek(series, '2026-27')).toBe(2);
		expect(await transactions.withTransaction((context) => allocator.next(series, '2026-27', context))).toBe(2);
	});
});

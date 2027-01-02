import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { keepChallansAndImportsOnce } from '../src/migrations/accounts-once-keys';
import { keepOneOrderPerCheckout } from '../src/migrations/checkout-order-key';
import { keepOneLoginPerEmployee } from '../src/migrations/employee-login-key';
import { keepOneOpenDisputePerPayment } from '../src/migrations/open-dispute-key';
import { keepOrderChildNumbersOnce } from '../src/migrations/order-child-number-keys';
import { missingOncePer, ONCE_PER, type IndexShape } from '../src/once-per';
import { allModels, databaseIndexesStep } from '../src/release/database-steps';
import { giftCardLineKeyStep } from '../src/release/gift-card-line-key';
import { invoicedLineKeyStep } from '../src/release/invoiced-line-key';

import { hasMongoEnv } from './mongo-test-env';

/**
 * NCOPY-DESIGN §3.2 on the real replica set: after the release's index steps, every "once per" rule of
 * `src/once-per.ts` has its unique index in the database, so a race between copies ends with one row. A database of its
 * own, dropped at the end.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/once-per-indexes.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_once_per`;

describe.skipIf(!hasMongoEnv() || !ownDatabase)('every "once per" rule has its unique index (integration, rs0)', () => {
	const collections = new Set(ONCE_PER.map((rule) => rule.collection));
	const models = () => allModels().filter((model) => collections.has(model.collection.collectionName));

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await Promise.all(models().map((model) => model.init()));
		await mongoose.connection.db?.dropDatabase();
	}, 120_000);

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('the release builds each one', async () => {
		await databaseIndexesStep(models).run();
		await giftCardLineKeyStep().run();
		await invoicedLineKeyStep().run();
		// The guarded keys the numbered steps build: parcels and requests, challans, employee logins, checkouts, disputes.
		await keepOrderChildNumbersOnce();
		await keepChallansAndImportsOnce();
		await keepOneLoginPerEmployee();
		await keepOneOrderPerCheckout();
		await keepOneOpenDisputePerPayment();
		const live = new Map<string, IndexShape[]>();
		for (const model of models()) live.set(model.collection.collectionName, await model.collection.indexes());
		expect(missingOncePer(ONCE_PER, (collection) => live.get(collection) ?? [])).toEqual([]);
	}, 120_000);
});

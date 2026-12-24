import { randomUUID } from 'node:crypto';

import { PaymentAttempt } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { PaymentAttemptModel } from '../src/models/orders-build.model';
import { MongoPaymentAttemptRepository } from '../src/repositories/orders-build.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * A payment attempt's row is written before its gateway is asked, by one press only: of several at the same moment (two
 * tabs, two API copies) one writes it and the others are told so.
 */
const P = runPrefix('attclaim');
/** An attempt's id has up to 30 letters, digits and hyphens, so the run's mark is short here and whole on the order. */
const ID = `ST${randomUUID().slice(0, 8)}`;
const attempt = (id: string, amountMinor = 6_000) =>
	PaymentAttempt.parse({
		id: `${ID}${id}`,
		orderId: `${P}order`,
		gateway: 'paypal',
		currency: 'USD',
		amountMinor,
		amountINR: 5_550,
		state: 'pending',
		createdAt: '2026-12-24T05:00:00.000Z',
		updatedAt: '2026-12-24T05:00:00.000Z',
	});

describe.runIf(hasMongoEnv())('one press writes a payment attempt (rs0)', () => {
	const attempts = new MongoPaymentAttemptRepository();
	const clean = () => PaymentAttemptModel.deleteMany({ orderId: `${P}order` }).exec();

	beforeAll(async () => {
		await connectMongo();
		await PaymentAttemptModel.syncIndexes();
		await clean();
	}, 60_000);
	afterEach(() => void vi.restoreAllMocks());
	afterAll(async () => {
		await clean();
		await disconnectMongo();
	});

	it('of six at once, and never over a row that is there already', async () => {
		const presses = await raceAtOnce(6, (index) => attempts.claim(attempt('-1', 6_000 + index)));
		expect(presses.map((press) => (press.ok ? press.value : press.error)).sort()).toEqual([
			false,
			false,
			false,
			false,
			false,
			true,
		]);
		const winner = presses.findIndex((press) => press.ok && press.value);
		expect((await attempts.findById(`${ID}-1`))?.amountMinor).toBe(6_000 + winner);
		expect(await attempts.claim(attempt('-1', 1))).toBe(false);
		expect((await attempts.findById(`${ID}-1`))?.amountMinor).toBe(6_000 + winner);
		expect(await attempts.claim(attempt('-2'))).toBe(true);
	});

	it('reads the database’s own "already there" as another press, and passes any other error on', async () => {
		const answer = (error: Error) =>
			vi
				.spyOn(PaymentAttemptModel, 'updateOne')
				.mockReturnValueOnce({ exec: () => Promise.reject(error) } as never);
		answer(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));
		expect(await attempts.claim(attempt('-3'))).toBe(false);
		answer(new Error('no connection'));
		await expect(attempts.claim(attempt('-3'))).rejects.toThrow('no connection');
	});
});

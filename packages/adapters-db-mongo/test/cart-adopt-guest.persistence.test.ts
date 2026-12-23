import type { Cart, CartLine } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { CartModel } from '../src/models/index';
import { MongoCartRepository } from '../src/repositories/cart.repository';
import { hasMongoEnv } from './mongo-test-env';

/**
 * A guest bag joins an account once, on the real replica set: the guest bag is taken by a guarded delete and the
 * account's bag written in the same transaction, so two sign-ins at the same moment (two tabs, a double submit, two API
 * copies) and a retry after the first finished add the guest's lines exactly once. A database of its own, dropped at
 * the end.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/cart-adopt-guest.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_cart_adopt`;

const line = (id: string, productId: string, quantity: number): CartLine => ({
	id,
	productId,
	variationId: null,
	quantity,
	addons: [],
	bundle: null,
	free: [],
});

/** Equal products join into one line, as the API's own rule does; the store only calls it. */
const merge = (account: Cart['lines'], guest: Cart['lines']): Cart['lines'] => {
	const out = account.map((row) => ({ ...row }));
	for (const row of guest) {
		const same = out.find((kept) => kept.productId === row.productId);
		if (same) same.quantity += row.quantity;
		else out.push({ ...row });
	}
	return out;
};

describe.skipIf(!hasMongoEnv() || !ownDatabase)('a guest bag joins an account once (integration, rs0)', () => {
	const GUEST_HASH = 'hash_of_the_guest_token';
	const guestBag = (): Cart => ({
		id: 'cart_guest',
		userId: null,
		guestToken: GUEST_HASH,
		currency: 'INR',
		lines: [line('line_g1', 'prod_saree', 2), line('line_g2', 'prod_blouse', 1)],
	});
	const accountBag = (): Cart => ({
		id: 'cart_account',
		userId: 'cus_1',
		guestToken: null,
		currency: 'INR',
		lines: [line('line_a1', 'prod_saree', 1)],
	});
	const adopt = (repo: MongoCartRepository) =>
		repo.adoptGuestCart({ guestCartId: 'cart_guest', guestTokenHash: GUEST_HASH, userId: 'cus_1', merge });
	const quantities = async () => {
		const bags = await CartModel.find({ userId: 'cus_1' }).lean().exec();
		return bags.map((bag) =>
			Object.fromEntries((bag.lines as CartLine[]).map((row) => [row.productId, row.quantity])),
		);
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await CartModel.init();
		await mongoose.connection.db?.dropDatabase();
		await CartModel.createIndexes();
	}, 120_000);

	beforeEach(async () => {
		await CartModel.deleteMany({}).exec();
	});

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('adds the guest lines once when eight copies merge the same guest bag at the same moment', async () => {
		const seed = new MongoCartRepository();
		await seed.save(guestBag());
		await seed.save(accountBag());
		// Each caller its own repository, as each API copy has its own.
		const results = await raceAtOnce(8, () => adopt(new MongoCartRepository()));
		expect(results.filter((result) => !result.ok)).toEqual([]);
		// 1 in the account's bag + 2 from the guest's, once; the blouse once.
		expect(await quantities()).toEqual([{ prod_saree: 3, prod_blouse: 1 }]);
		expect(await CartModel.countDocuments({ _id: 'cart_guest' }).exec()).toBe(0);
		// Every caller is answered the account's bag, whichever of them took the guest's.
		for (const result of results) expect(result.ok && result.value?.id).toBe('cart_account');
	});

	it('changes nothing on a run after the first: the guest bag is gone', async () => {
		const repo = new MongoCartRepository();
		await repo.save(guestBag());
		await repo.save(accountBag());
		await adopt(repo);
		const again = await adopt(repo);
		expect(again?.lines.map((row) => row.quantity)).toEqual([3, 1]);
		expect(await quantities()).toEqual([{ prod_saree: 3, prod_blouse: 1 }]);
	});

	it('makes the guest bag the account’s when the account has none, once under a race', async () => {
		await new MongoCartRepository().save(guestBag());
		const results = await raceAtOnce(4, () => adopt(new MongoCartRepository()));
		expect(results.filter((result) => !result.ok)).toEqual([]);
		expect(await quantities()).toEqual([{ prod_saree: 2, prod_blouse: 1 }]);
		expect(await CartModel.countDocuments({}).exec()).toBe(1);
		const kept = await CartModel.findOne({ userId: 'cus_1' }).lean().exec();
		expect(kept).toMatchObject({ _id: 'cart_guest', userId: 'cus_1', guestToken: null });
	});

	it('leaves a bag alone that is owned already or carries another token, and answers the account’s bag', async () => {
		const repo = new MongoCartRepository();
		await repo.save(accountBag());
		await repo.save({ ...guestBag(), guestToken: 'another_hash' });
		expect((await adopt(repo))?.lines.map((row) => row.quantity)).toEqual([1]);
		await repo.save({ ...guestBag(), userId: 'cus_other', guestToken: null });
		expect((await adopt(repo))?.lines.map((row) => row.quantity)).toEqual([1]);
		expect(await CartModel.countDocuments({ _id: 'cart_guest' }).exec()).toBe(1);
	});

	it('undoes the claim when the account bag cannot be written: the guest bag is still there', async () => {
		const repo = new MongoCartRepository();
		await repo.save(guestBag());
		await repo.save(accountBag());
		await expect(
			repo.adoptGuestCart({
				guestCartId: 'cart_guest',
				guestTokenHash: GUEST_HASH,
				userId: 'cus_1',
				merge: () => {
					throw new Error('stopped between the claim and the write');
				},
			}),
		).rejects.toThrow('stopped between the claim and the write');
		expect(await CartModel.countDocuments({ _id: 'cart_guest', guestToken: GUEST_HASH }).exec()).toBe(1);
		expect(await quantities()).toEqual([{ prod_saree: 1 }]);
	});
});

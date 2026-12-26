import { type BillKeyHolder, BillSeenBeforeError } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { SupplierBillKeyModel } from '../src/models/purchasing.model';
import { MongoSupplierBillRegister } from '../src/repositories/supplier-bill-register.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * The register of supplier papers with any number of copies (audit A-28, A-68): a supplier's paper is held by one
 * document, whichever kind it is, however many saves race for it.
 *  - two documents that claim one key at the same moment, each in its own transaction (two API copies): one holds it,
 *    the other's transaction ends with nothing written;
 *  - one document saved twice (a double click, a retry) holds each key once;
 *  - a claim made in a transaction that fails afterwards leaves no key behind;
 *  - a changed number moves the holder's keys, and a released holder frees them for another document.
 * Each case uses keys of its own run, so only this file's rows are touched:
 *   node scripts/secrets/test-login.mjs run saha_textile_s23_register_it -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/supplier-bill-register.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('the register of supplier papers (integration, rs0)', () => {
	const run = runPrefix('billreg');
	const transactions = new MongoTransactionManager();
	const at = '2026-12-24T06:00:00.000Z';
	const key = (name: string) => `bill|supplier:${run}|${name}|2026-04-01`;
	const holder = (kind: BillKeyHolder['kind'], id: string, number: string | null = null): BillKeyHolder => ({
		kind,
		id: `${run}${id}`,
		parentId: null,
		number,
		paperNumber: 'INV-7',
	});
	/** One document saved by one copy of the API: its own register, its own transaction. */
	const save = (who: BillKeyHolder, keys: string[]) =>
		transactions.withTransaction(async (context) => {
			await new MongoSupplierBillRegister().hold(who, keys, at, context);
			return who.id;
		});
	const rows = (keys: string[]) =>
		SupplierBillKeyModel.find({ key: { $in: keys } })
			.lean()
			.exec();

	beforeAll(async () => {
		// A database of its own: only the register's indexes are built (its unique key is what is being tested).
		await connectMongo({ autoIndex: false });
		await SupplierBillKeyModel.syncIndexes();
	});
	afterAll(async () => {
		await SupplierBillKeyModel.deleteMany({ holderId: { $regex: `^${run}` } });
		await disconnectMongo();
	});

	it('lets one of two documents hold a paper claimed at the same moment, whatever kind each is', async () => {
		const keys = [key('race'), `bill|gstin:${run}|race|2026-04-01`];
		const kinds = ['purchaseEntry', 'expenseBill'] as const;
		const { winner } = await expectOneWinner(
			2,
			(index) => save(holder(kinds[index] ?? 'pettyExpense', `race-${index}`), keys),
			{ lost: (error) => error instanceof BillSeenBeforeError },
		);
		const held = await rows(keys);
		expect(held).toHaveLength(2);
		expect(new Set(held.map((row) => row.holderId))).toEqual(new Set([winner.value]));
	});

	it('holds each key once for a document saved twice at the same moment, and again afterwards', async () => {
		const keys = [key('twice')];
		const who = holder('expenseBill', 'twice');
		await Promise.allSettled([save(who, keys), save(who, keys)]);
		await save({ ...who, number: 'EB/26-27/000004' }, keys);
		const held = await rows(keys);
		expect(held).toHaveLength(1);
		// The row follows its holder: the number it has now.
		expect(held[0]?.holderNumber).toBe('EB/26-27/000004');
	});

	it('keeps no key of a claim whose transaction failed afterwards', async () => {
		const keys = [key('refused')];
		await expect(
			transactions.withTransaction(async (context) => {
				await new MongoSupplierBillRegister().hold(holder('purchaseEntry', 'refused'), keys, at, context);
				throw new Error('voucher_problem:locked');
			}),
		).rejects.toThrow('voucher_problem:locked');
		expect(await rows(keys)).toHaveLength(0);
		// The paper is free for the next document.
		await save(holder('expenseBill', 'after-refused'), keys);
		expect(await rows(keys)).toHaveLength(1);
	});

	it('refuses a second document in words of its own, moves keys with a changed number and frees them on release', async () => {
		const register = new MongoSupplierBillRegister();
		const first = holder('purchaseEntry', 'first', 'PE/26-27/000012');
		const second = holder('pettyExpense', 'second', 'PC/26-27/000003');
		await save(first, [key('a')]);
		await expect(save(second, [key('a')])).rejects.toBeInstanceOf(BillSeenBeforeError);
		expect((await register.heldByAnother([key('a')], second))?.holder).toMatchObject({
			kind: 'purchaseEntry',
			number: 'PE/26-27/000012',
		});
		expect(await register.heldByAnother([key('a')], first)).toBeNull();
		// The first document's bill number is corrected: it lets go of the old key and holds the new one.
		await save(first, [key('b')]);
		expect(await rows([key('a')])).toHaveLength(0);
		await save(second, [key('a')]);
		// Cancelled, voided or deleted: its keys are free again.
		await register.release(first);
		expect(await rows([key('b')])).toHaveLength(0);
		await save(second, [key('a'), key('b')]);
		expect((await rows([key('a'), key('b')])).map((row) => row.holderId)).toEqual([second.id, second.id]);
	});
});

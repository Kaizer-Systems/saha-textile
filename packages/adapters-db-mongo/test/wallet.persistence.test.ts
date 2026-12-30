import type { WalletMove } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { CustomerWalletModel, WalletEntryModel } from '../src/models/wallet.model';
import { MongoWalletRepository } from '../src/repositories/wallet.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * The customer wallet (owner, 29 Nov 2026) against a real replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/wallet.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('customer wallet persistence (integration, rs0)', () => {
	const repo = new MongoWalletRepository();
	const tx = new MongoTransactionManager();
	const move = (patch: Partial<WalletMove>): WalletMove => ({
		id: `wal_${Math.random().toString(36).slice(2)}`,
		customerId: 'cus_1',
		kind: 'refund',
		amountINR: 9_400,
		orderId: 'ord_1',
		orderNumber: 'ST-2611-482190',
		document: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000019' },
		note: '',
		key: 'refundVoucher:rf_1:refund',
		at: '2026-11-27T10:00:00.000Z',
		by: null,
		...patch,
	});
	const wipe = () => Promise.all([CustomerWalletModel.deleteMany({}), WalletEntryModel.deleteMany({})]);

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([CustomerWalletModel.syncIndexes(), WalletEntryModel.syncIndexes()]);
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('lists every wallet holding a balance (picture 20)', async () => {
		await wipe();
		await repo.apply(move({ customerId: 'cus_a', key: 'k_a' }));
		await repo.apply(move({ customerId: 'cus_b', key: 'k_b', amountINR: 750 }));
		await repo.apply(move({ customerId: 'cus_c', key: 'k_c', amountINR: 500 }));
		await repo.apply(move({ customerId: 'cus_c', key: 'k_c2', kind: 'spent', amountINR: -500 }));
		expect(await repo.positiveBalances()).toEqual([
			{ customerId: 'cus_a', balanceINR: 9_400 },
			{ customerId: 'cus_b', balanceINR: 750 },
		]);
		await wipe();
	});

	it('credits, spends and lists, newest first, with the balance after each entry', async () => {
		expect(await repo.balance('cus_1')).toBe(0);
		const credit = await repo.apply(move({}));
		expect(credit.balanceAfterINR).toBe(9_400);
		const spend = await repo.apply(
			move({
				kind: 'spent',
				amountINR: -5_000,
				orderId: 'ord_2',
				orderNumber: 'ST-2611-503377',
				document: { type: 'payment', id: 'pay_9', number: 'RC/26-27/000430' },
				key: 'payment:pay_9:spent',
				at: '2026-11-29T10:00:00.000Z',
			}),
		);
		expect(spend.balanceAfterINR).toBe(4_400);
		expect(await repo.balance('cus_1')).toBe(4_400);
		const listed = await repo.list('cus_1', { page: 1, pageSize: 1 });
		expect(listed.total).toBe(2);
		expect(listed.items.map((e) => e.key)).toEqual(['payment:pay_9:spent']);
		expect((await repo.findByKey('refundVoucher:rf_1:refund'))?.balanceAfterINR).toBe(9_400);
		expect(await repo.findByKey('nothing')).toBeNull();
		expect((await repo.listForOrder('ord_2')).map((e) => e.amountINR)).toEqual([-5_000]);
		expect(await tx.withTransaction((context) => repo.listForOrder('ord_2', context))).toEqual(
			await repo.listForOrder('ord_2'),
		);
	});

	it('refuses a retry of the same entry and a spend bigger than the balance, and undoes the entry with it', async () => {
		await expect(repo.apply(move({}))).rejects.toThrow('duplicate_wallet_entry');
		await expect(
			tx.withTransaction((context) =>
				repo.apply(move({ kind: 'spent', amountINR: -50_000, key: 'payment:pay_10:spent' }), context),
			),
		).rejects.toThrow('wallet_balance_short');
		expect(await repo.findByKey('payment:pay_10:spent')).toBeNull();
		expect(await repo.balance('cus_1')).toBe(4_400);
		await expect(
			repo.apply(move({ customerId: 'cus_none', kind: 'spent', amountINR: -1, key: 'payment:pay_11:spent' })),
		).rejects.toThrow('wallet_balance_short');
	});

	it('holds part of a balance for a dispute, keeps it from a spend, and lets it go (30 Nov 2026)', async () => {
		await wipe();
		expect(await repo.held('cus_h')).toBe(0);
		await expect(repo.hold('cus_h', 100)).rejects.toThrow('wallet_hold_short');
		await repo.apply(move({ customerId: 'cus_h', key: 'refundVoucher:rf_h:refund', amountINR: 1_000 }));
		expect(await repo.hold('cus_h', 600)).toBe(600);
		await expect(repo.hold('cus_h', 500)).rejects.toThrow('wallet_hold_short');
		await expect(
			repo.apply(move({ customerId: 'cus_h', kind: 'spent', key: 'payment:p_h:spent', amountINR: -500 })),
		).rejects.toThrow('wallet_balance_short');
		await repo.apply(move({ customerId: 'cus_h', kind: 'spent', key: 'payment:p_h2:spent', amountINR: -400 }));
		await expect(repo.hold('cus_h', -700)).rejects.toThrow('wallet_hold_short');
		expect(await tx.withTransaction((context) => repo.hold('cus_h', -600, context))).toBe(0);
		expect(await repo.held('cus_h')).toBe(0);
	});

	it('lists a period, and opens it on the balance after the last entry before it (wallet brief W21)', async () => {
		await wipe();
		const at = (day: string, key: string, amountINR: number, kind: WalletMove['kind'] = 'refund') =>
			repo.apply(move({ customerId: 'cus_p', key, amountINR, kind, at: `${day}T10:00:00.000Z` }));
		await at('2026-03-20', 'refundVoucher:p1:refund', 1_000);
		await at('2026-04-10', 'refundVoucher:p2:refund', 2_000);
		await at('2026-12-02', 'payment:p3:spent', -500, 'spent');
		const since = '2026-03-31T18:30:00.000Z';
		const before = '2026-11-30T18:30:00.000Z';
		const period = await repo.list('cus_p', { page: 1, pageSize: 10, since, before });
		expect([period.total, period.items.map((e) => e.key)]).toEqual([1, ['refundVoucher:p2:refund']]);
		expect((await repo.list('cus_p', { page: 1, pageSize: 10, since })).total).toBe(2);
		expect((await repo.list('cus_p', { page: 1, pageSize: 10, before })).total).toBe(2);
		expect(await repo.balanceBefore('cus_p', since)).toBe(1_000);
		expect(await repo.balanceBefore('cus_p', '2026-01-01T00:00:00.000Z')).toBe(0);
	});

	it('passes on any other write failure untouched', async () => {
		await expect(repo.apply(move({ id: undefined as never, key: 'x:y:refund' }))).rejects.toThrow();
	});
});

import {
	CustomerWalletModel,
	LedgerEntryModel,
	MongoTransactionManager,
	MongoWalletRepository,
	SequenceModel,
	SiteSettingModel,
	TEST_DATABASE_NAME,
	WalletEntryModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { OrderPayment, PaymentDispute } from '@saha-textile/contracts';
import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WalletService } from '../src/wallet/wallet.service';

/**
 * MC-04 (owner-approved 12 Dec 2026): one operation at a time on a transaction session, on the real replica set.
 * MongoDB refuses two operations sent at once when they start a transaction (ConflictingOperationInProgress, the A-07
 * gift card failure), and the driver does not support two at once on one session at any point. Every adapter joins the
 * transaction of the async call stack (`sessionFrom()` falls back to it), so a `Promise.all` anywhere under a
 * transaction can put two operations on its session.
 *
 * The sweep (12 Dec 2026, builder D): every `Promise.all` / `allSettled` in apps/api/src whose branches reach a
 * database call that takes a session, explicit or joined, and which can run inside a transaction (type-resolved, the
 * TypeScript checker following calls from `withTransaction` / `inTransaction` callbacks and from functions taking a
 * `TransactionContext`). The cheaper first pass: a Promise.all whose body names the session (`context`, `session`,
 * `ctx`, `outer`, `within`) or sits inside a transaction callback.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/transaction-session-replica-set.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_session_order`;

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1' || !ownDatabase) return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

interface Call {
	name: string;
	session: unknown;
	start: number;
	end: number;
}

/** Wraps an async method to record when each call starts and ends, and the session it runs on. */
function watch<T extends object>(target: T, name: keyof T & string, calls: Call[], sessionAt: number): void {
	const original = (target[name] as (...args: unknown[]) => Promise<unknown>).bind(target);
	Object.assign(target, {
		[name]: async (...args: unknown[]) => {
			const call: Call = {
				name,
				session: (args[sessionAt] as TransactionContext | undefined)?.session ?? null,
				start: performance.now(),
				end: Number.POSITIVE_INFINITY,
			};
			calls.push(call);
			try {
				return await original(...args);
			} finally {
				call.end = performance.now();
			}
		},
	});
}

/** No two calls on one session overlap in time. */
function overlapsOnASession(calls: readonly Call[]): Call[] {
	return calls.filter((a) =>
		calls.some((b) => a !== b && a.session && a.session === b.session && a.start < b.end && b.start < a.end),
	);
}

describe.skipIf(!hasMongoEnv())('one operation at a time on a transaction session (MC-04, replica set)', () => {
	const tx = new MongoTransactionManager();

	beforeAll(async () => {
		await connectMongo();
		// This suite's own database: start it empty, whatever an earlier run left.
		await getMongoose().connection.db?.dropDatabase();
		const models = [LedgerEntryModel, CustomerWalletModel, WalletEntryModel, SequenceModel, SiteSettingModel];
		for (const model of models) await model.syncIndexes();
	}, 180_000);

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('holds wallet money inside a transaction, one read after the other', async () => {
		await CustomerWalletModel.create({ _id: 'cus_1', balancePaise: 20_000, heldPaise: 10_000 });
		const wallets = new MongoWalletRepository();
		await wallets.apply({
			id: 'wal_1',
			customerId: 'cus_1',
			kind: 'refund',
			amountINR: 300,
			orderId: 'ord_1',
			orderNumber: 'ST-2611-482190',
			document: { type: 'creditNote', id: 'cn_1', number: null },
			from: [{ paymentId: 'pay_1', amountINR: 300 }],
			note: '',
			key: 'creditNote:cn_1:refund',
			at: '2026-11-29T10:00:00.000Z',
			by: 'adm_1',
		});
		const calls: Call[] = [];
		for (const name of ['takeTurn', 'entriesInTurn', 'balance', 'held'] as const) watch(wallets, name, calls, 1);
		const wallet = new WalletService(
			wallets,
			null,
			null,
			{ listForOrder: async () => [], listOpen: async () => [], save: async (dispute) => dispute },
			{ listByOrder: async () => [{ id: 'pay_1', amount: 100, amountINR: 10_600 } as OrderPayment] },
		);
		const dispute = { id: 'pdp_1', orderId: 'ord_1', paymentId: 'pay_1', amount: 100, walletHeldINR: 0 };

		// As a payment dispute's draft does: the hold is the transaction's first work on its session.
		const held = await tx.withTransaction((context) => wallet.holdFor('cus_1', dispute as PaymentDispute, context));

		expect(held).toBe(300);
		expect(calls.map((call) => call.name)).toEqual(['takeTurn', 'entriesInTurn', 'balance', 'held']);
		expect(overlapsOnASession(calls)).toEqual([]);
		expect(calls.every((call) => call.session !== null)).toBe(true);
		expect(await wallets.held('cus_1')).toBe(400);
	}, 120_000);
});

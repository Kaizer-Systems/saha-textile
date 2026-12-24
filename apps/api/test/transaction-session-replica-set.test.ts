import {
	CustomerWalletModel,
	LedgerEntryModel,
	MongoDocumentNumberingRepository,
	MongoLedgerRepository,
	MongoNumberAllocator,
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
import { LedgerEntry } from '@saha-textile/contracts';
import { LAW_YEARS, type TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BusinessesService } from '../src/orders-setup/businesses.service';
import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';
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

	it('records two set-offs at the same moment and reverses one, each row written alone on its session', async () => {
		const ledger = new MongoLedgerRepository();
		const business = {
			id: 'biz_1',
			legalName: 'Nila Traders',
			roles: { customer: { zoneId: 'zone_retail' }, supplier: true },
			setOff: {
				mode: 'agreement',
				reference: 'Letter 1',
				signedOn: '2026-01-01',
				validUntil: null,
				mediaId: 'med_1',
			},
		};
		const service = new BusinessesService(
			{ findById: async () => business } as never,
			ledger,
			{} as never,
			tx,
			new DocumentNumbersService(
				new MongoDocumentNumberingRepository(),
				new MongoNumberAllocator(),
				{ ruleSetEntries: async () => LAW_YEARS.entries },
				{ getProfile: async () => null },
				// A company with no GST registration; no order has a tax invoice.
				{ registrationIdAt: async () => null, home: async () => null },
				{ listForOrder: async () => [] },
			),
		);
		Object.assign(service, { setOffBooks: { enter: async () => undefined } });
		const row = (id: string, side: 'receivable' | 'payable', kind: string, amountINR: number) =>
			LedgerEntry.parse({
				id,
				businessId: 'biz_1',
				side,
				kind,
				amountINR,
				documentType: kind,
				documentId: `doc_${id}`,
				at: '2026-11-01T06:00:00.000Z',
				by: 'adm',
			});
		await ledger.append(row('led_inv', 'receivable', 'invoice', 1_000));
		await ledger.append(row('led_bill', 'payable', 'purchaseEntry', 800));
		const calls: Call[] = [];
		watch(ledger, 'append', calls, 1);

		const setOff = (amountINR: number) =>
			service.recordSetOff(
				'biz_1',
				{
					requestKey: `setoff-${amountINR}-0001`,
					amountINR,
					basis: { kind: 'standingAgreement' },
					note: 'Agreed set-off',
					on: null,
				},
				'adm',
			);
		const [first, second] = await Promise.all([setOff(100), setOff(150)]);
		const reversed = await service.reverseSetOff('biz_1', first[0]?.documentId as string, 'Entered twice', 'adm');

		expect(overlapsOnASession(calls)).toEqual([]);
		expect(calls.every((call) => call.session !== null)).toBe(true);
		for (const entries of [first, second, reversed])
			expect(entries.map((entry) => entry.side).sort()).toEqual(['payable', 'receivable']);
		expect(new Set(reversed.map((entry) => entry.reversalOf))).toEqual(new Set(first.map((entry) => entry.id)));
		const saved = await LedgerEntryModel.find({ businessId: 'biz_1' }).lean<LedgerEntry[]>().exec();
		expect(saved.filter((entry) => entry.kind === 'setOff')).toHaveLength(4);
		expect(await ledger.balance('biz_1', 'receivable')).toBe(850);
		expect(await ledger.balance('biz_1', 'payable')).toBe(650);
	}, 120_000);

	it('holds wallet money inside a transaction, reading the balance and then what is held', async () => {
		await CustomerWalletModel.create({ _id: 'cus_1', balancePaise: 50_000, heldPaise: 10_000 });
		const wallets = new MongoWalletRepository();
		const calls: Call[] = [];
		watch(wallets, 'balance', calls, 1);
		watch(wallets, 'held', calls, 1);
		const wallet = new WalletService(wallets);

		// As a payment dispute's draft does: the hold is the transaction's first work on its session.
		const held = await tx.withTransaction((context) => wallet.hold('cus_1', 300, context));

		expect(held).toBe(300);
		expect(calls.map((call) => call.name)).toEqual(['balance', 'held']);
		expect(overlapsOnASession(calls)).toEqual([]);
		expect(calls.every((call) => call.session !== null)).toBe(true);
		expect(await wallets.held('cus_1')).toBe(400);
	}, 120_000);
});

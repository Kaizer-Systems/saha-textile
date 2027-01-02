import type { PeriodLock } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { closedDayToMonthLocks } from '../src/migrations/closed-day-to-month-locks';
import { CompanyProfileModel } from '../src/models/company.model';
import { AuditLogModel } from '../src/models/index';
import { JournalVoucherModel, PeriodLockModel } from '../src/models/ledger.model';
import { InventorySettingsModel } from '../src/models/purchasing.model';
import { DATA_MIGRATIONS } from '../src/release/data-migrations';
import { MongoPeriodLockRepository } from '../src/repositories/ledger.repository';
import { MongoInventorySettingsRepository } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Release step 0150 and the locks it sets, against the replica set, in a database of its own: the day once kept in
 * "Books closed up to" becomes the month locks of purchases and stock.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/closed-day-to-month-locks.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_closed_day`;

const REASON = 'Books closed up to, in Settings › Purchases and stock';
const NOW = new Date('2026-12-26T04:00:00.000Z');
const step = () => closedDayToMonthLocks(() => NOW);

describe.skipIf(!hasMongoEnv() || !ownDatabase)('a closed day that becomes month locks (rs0)', () => {
	const periods = new MongoPeriodLockRepository();
	const transactions = new MongoTransactionManager();
	const lock = (month: string, part: PeriodLock['part'], over: Partial<PeriodLock> = {}): PeriodLock => ({
		month,
		part,
		state: 'locked',
		reason: 'GST filed',
		by: 'adm_1',
		at: '2026-12-01T05:00:00.000Z',
		reopenedOn: null,
		...over,
	});
	const closedOn = (day: unknown) =>
		insertRaw(InventorySettingsModel, {
			_id: 'inventory',
			booksClosedUpTo: day,
			heldReminderDays: 30,
			updatedAt: null,
		});
	const booksFrom = (booksStartOn: string) => insertRaw(CompanyProfileModel, { _id: 'company', booksStartOn });
	const standing = async () =>
		(await periods.list()).map(({ month, part, state, reason }) => `${month} ${part} ${state} ${reason}`).sort();

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
	}, 120_000);
	beforeEach(async () => {
		for (const rows of [
			PeriodLockModel,
			InventorySettingsModel,
			AuditLogModel,
			CompanyProfileModel,
			JournalVoucherModel,
		])
			await rows.collection.deleteMany({});
	});
	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('does nothing where no day was saved, and is the step of its number', async () => {
		const nothing = 'no day was saved in "Books closed up to"';
		expect(await step()).toBe(nothing);
		await closedOn(null);
		expect(await DATA_MIGRATIONS.find((one) => one.id === '0150-closed-day-to-month-locks')?.up()).toBe(nothing);
		expect(await standing()).toEqual([]);
	});

	it('locks each month from the start of the books that isn’t locked, once, and says so in the audit log', async () => {
		await booksFrom('2026-09-01');
		await closedOn('2026-11-30');
		const standingBefore = [
			lock('2026-09', 'purchases'),
			lock('2026-10', 'stock', { state: 'closed_for_staff' }),
			lock('2026-09', 'bank'),
		];
		await transactions.withTransaction((context) => periods.save(standingBefore, undefined, context));
		expect(await step()).toBe('5 month locks set for purchases and stock, up to 2026-11-30');
		expect(await standing()).toEqual([
			'2026-09 bank locked GST filed',
			'2026-09 purchases locked GST filed',
			`2026-09 stock locked ${REASON}`,
			`2026-10 purchases locked ${REASON}`,
			`2026-10 stock locked ${REASON}`,
			`2026-11 purchases locked ${REASON}`,
			`2026-11 stock locked ${REASON}`,
		]);
		const [audit, ...more] = await AuditLogModel.find({}).lean<Record<string, unknown>[]>().exec();
		expect(more).toEqual([]);
		expect(audit).toMatchObject({
			action: 'accounts.period.lock',
			audience: 'system',
			retentionTier: 'books',
			metadata: { reason: REASON, storedDay: '2026-11-30', closedUpTo: '2026-11-30' },
		});
		expect(audit?.['diffs']).toContainEqual({
			field: '2026-10:stock',
			before: 'closed_for_staff',
			after: 'locked',
		});
		expect(audit?.['diffs']).toContainEqual({ field: '2026-11:stock', before: 'open', after: 'locked' });

		// Again: nothing is left to lock, and nothing is written.
		expect(await step()).toBe('purchases and stock were locked up to there already, or hold nothing that old');
		expect(await AuditLogModel.countDocuments({})).toBe(1);
		// The day itself stays for a rollback, also when the page is saved afterwards; no page reads it.
		const settings = new MongoInventorySettingsRepository();
		const read = await settings.get();
		expect(read).not.toHaveProperty('booksClosedUpTo');
		await settings.save({ ...read, updatedAt: NOW.toISOString() }, null);
		const stored = await InventorySettingsModel.findById('inventory').lean<{ booksClosedUpTo?: string }>().exec();
		expect(stored?.booksClosedUpTo).toBe('2026-11-30');
	});

	it('closes the months before a day inside a month, and names the days left open', async () => {
		await booksFrom('2026-10-01');
		await closedOn('2026-11-20');
		expect(await step()).toBe(
			'2 month locks set for purchases and stock, up to 2026-10-31. 2026-11-01 to 2026-11-20 are open: a lock holds whole months, so lock that month on Accounts › Periods and locks once it is over',
		);
		expect(await standing()).toEqual([`2026-10 purchases locked ${REASON}`, `2026-10 stock locked ${REASON}`]);
	});

	it('never locks a month still running, and counts from the oldest lock or the month itself without a start', async () => {
		await closedOn('2026-12-31');
		expect(await step()).toMatch(
			/^2 month locks set for purchases and stock, up to 2026-11-30\. 2026-12-01 to 2026-12-31 are open/,
		);
		expect(await standing()).toEqual([`2026-11 purchases locked ${REASON}`, `2026-11 stock locked ${REASON}`]);
	});

	it('counts from the month of the oldest entry in books with no start, run by its number on the day it is released', async () => {
		await closedOn('2026-04-30');
		await insertRaw(JournalVoucherModel, {
			_id: 'jv_march',
			kind: 'purchase',
			number: 'PV/25-26/000001',
			date: '2026-03-14',
			fy: '2025-26',
			replaced: false,
			reversedById: null,
			reversalOfId: null,
			source: { type: 'purchaseEntry', id: 'pe_march' },
			lines: [],
		});
		expect(await DATA_MIGRATIONS.find((one) => one.id === '0150-closed-day-to-month-locks')?.up()).toBe(
			'4 month locks set for purchases and stock, up to 2026-04-30',
		);
		expect(await standing()).toEqual([
			`2026-03 purchases locked ${REASON}`,
			`2026-03 stock locked ${REASON}`,
			`2026-04 purchases locked ${REASON}`,
			`2026-04 stock locked ${REASON}`,
		]);
	});

	it('sets locks in the caller’s own transaction: turned back with it, kept with it', async () => {
		const none = new Map([['2026-11:stock', null]]);
		await expect(
			transactions.withTransaction(async (context) => {
				await periods.save([lock('2026-11', 'stock')], none, context);
				throw new Error('the page’s other part failed');
			}),
		).rejects.toThrow('the page’s other part failed');
		expect(await standing()).toEqual([]);
		await transactions.withTransaction((context) => periods.save([lock('2026-11', 'stock')], none, context));
		expect(await standing()).toEqual(['2026-11 stock locked GST filed']);
	});
});

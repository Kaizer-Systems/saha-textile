import { ExpenseBill, JournalVoucher, OldDaySignOff, type PurchaseEntry } from '@saha-textile/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { JournalVoucherModel, OldDaySignOffModel } from '../src/models/ledger.model';
import { ExpenseBillModel, PurchaseInvoiceModel } from '../src/models/index';
import { MongoExpenseBillRepository } from '../src/repositories/expense-bill.repository';
import { MongoGeneralLedgerRepository, MongoOldDayRepository } from '../src/repositories/ledger.repository';
import { MongoPurchaseEntryRepository } from '../src/repositories/purchasing.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * "Days to put right" on the real replica set: the days its stores hold, the entries that still stand on the ones asked
 * for, and the sign-off, once. The rows are saved as they were before a day there isn't was refused. A database of its
 * own, dropped at the end.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_old_days_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/old-days.persistence.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_old_days_test';

const AT = '2026-12-01T06:00:00.000Z';

describe.skipIf(!hasMongoEnv())('days to put right (integration, rs0)', () => {
	const books = new MongoGeneralLedgerRepository();
	const purchases = new MongoPurchaseEntryRepository();
	const expenses = new MongoExpenseBillRepository();
	const signOffs = new MongoOldDayRepository();

	/** A journal voucher as it lies in the books; `over` marks it undone, undoing or replaced. */
	const voucher = (id: string, date: string, over: Record<string, unknown> = {}) => ({
		_id: id,
		number: `JV/26-27/${id}`,
		kind: 'journal',
		date,
		narration: 'Rent',
		lines: [
			{
				ledgerId: 'rent',
				locationId: 'loc_bar',
				gstRegistrationId: 'reg_wb',
				debitPaise: 420_000,
				creditPaise: 0,
			},
			{
				ledgerId: 'cash',
				locationId: 'loc_bar',
				gstRegistrationId: 'reg_wb',
				debitPaise: 0,
				creditPaise: 420_000,
			},
		],
		idempotencyKey: `key:${id}`,
		totalPaise: 420_000,
		createdAt: AT,
		...over,
	});
	const purchase = (id: string, billDate: string, goodsReceivedOn: string, status = 'posted') => ({
		_id: id,
		number: `PE/26-27/${id}`,
		status,
		supplierId: `sup_${id}`,
		billNumber: id,
		billNumberKey: id,
		billYearFrom: '2026-04-01',
		billDate,
		goodsReceivedOn,
		totals: { totalINR: 5_775 },
		version: 1,
		createdAt: AT,
	});
	const expense = (id: string, billDate: string, over: Record<string, unknown> = {}) => ({
		_id: id,
		supplierId: `sup_${id}`,
		billNumber: id,
		billDate,
		locationId: 'loc_bar',
		lines: [{ expenseLedgerId: 'led_rent', what: 'Rent', sac: '997212', taxableINR: 500, gstRatePct: 18 }],
		status: 'posted',
		number: `EB/26-27/${id}`,
		interState: false,
		taxableINR: 500,
		cgstINR: 45,
		sgstINR: 45,
		igstINR: 0,
		blockedTaxINR: 0,
		totalINR: 590,
		createdAt: AT,
		updatedAt: AT,
		version: 0,
		...over,
	});
	const signOff = (over: Partial<OldDaySignOff> = {}): OldDaySignOff =>
		OldDaySignOff.parse({
			id: 'purchase:p44',
			kind: 'purchase',
			recordId: 'p44',
			number: 'PE/26-27/000044',
			day: '2026-11-31',
			why: 'goods_no_such_day',
			reason: 'The goods came on 30 November.',
			by: 'adm_1',
			byName: 'Anita Sen',
			at: AT,
			...over,
		});
	const models = [JournalVoucherModel, PurchaseInvoiceModel, ExpenseBillModel, OldDaySignOffModel];
	const put = (model: { collection: mongoose.Collection }, rows: Record<string, unknown>[]) =>
		model.collection.insertMany(rows as never);

	beforeAll(async () => {
		await connectMongo();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 120_000);
	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({}).exec()));
	});
	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('names each day of the books once, and gives what still stands on the days asked for', async () => {
		await put(JournalVoucherModel, [
			voucher('june_a', '2026-06-31'),
			voucher('june_b', '2026-06-31', { reversedById: null, reversalOfId: null, replaced: false }),
			voucher('undone', '2026-06-31', { reversedById: 'undoing' }),
			voucher('undoing', '2026-06-31', { reversalOfId: 'undone' }),
			voucher('replaced', '2026-06-31', { replaced: true }),
			voucher('ahead', '2027-01-14'),
			voucher('fine', '2026-06-30'),
		]);
		expect((await books.voucherDays()).sort()).toEqual(['2026-06-30', '2026-06-31', '2027-01-14']);
		const standing = await books.standingOn(['2026-06-31', '2027-01-14']);
		expect(standing.map((one) => [one.id, one.date])).toEqual([
			['ahead', '2027-01-14'],
			['june_b', '2026-06-31'],
			['june_a', '2026-06-31'],
		]);
		expect(standing[0]).toEqual(JournalVoucher.parse({ ...voucher('ahead', '2027-01-14'), id: 'ahead' }));
		expect(await books.standingOn([])).toEqual([]);
	});

	it('finds a posted purchase by the day on its bill or the day its goods came, never a draft', async () => {
		await put(PurchaseInvoiceModel, [
			purchase('p44', '2026-11-28', '2026-11-31'),
			purchase('p90', '2027-01-03', '2026-12-20'),
			purchase('fine', '2026-11-28', '2026-11-30'),
			purchase('draft', '2026-02-30', '2026-02-30', 'draft'),
			purchase('gone', '2026-02-30', '2026-02-30', 'void'),
		]);
		expect((await purchases.postedDays()).sort()).toEqual([
			'2026-11-28',
			'2026-11-30',
			'2026-11-31',
			'2026-12-20',
			'2027-01-03',
		]);
		const found: PurchaseEntry[] = await purchases.postedOn(['2026-11-31', '2027-01-03', '2026-02-30']);
		expect(found.map((one) => [one.id, one.billDate, one.goodsReceivedOn])).toEqual([
			['p90', '2027-01-03', '2026-12-20'],
			['p44', '2026-11-28', '2026-11-31'],
		]);
		expect(await purchases.postedOn([])).toEqual([]);
	});

	it('finds a posted expense bill by its day, and reads one saved on 31 September', async () => {
		await put(ExpenseBillModel, [
			expense('e1', '2026-09-31'),
			expense('e2', '2026-11-01'),
			expense('draft', '2026-09-31', { status: 'draft', number: null }),
		]);
		expect((await expenses.postedDays()).sort()).toEqual(['2026-09-31', '2026-11-01']);
		const { _id, ...rest } = expense('e1', '2026-09-31');
		expect(await expenses.postedOn(['2026-09-31'])).toEqual([ExpenseBill.parse({ ...rest, id: _id })]);
		expect(await expenses.postedOn([])).toEqual([]);
	});

	it('keeps a sign-off once, with its step: two people at the same moment leave one, a later one changes nothing', async () => {
		const people = ['Anita Sen', 'Mou Ghosh'];
		const steps = new MongoTransactionManager();
		await expect(
			steps.withTransaction(async (context) => {
				await signOffs.sign(signOff(), context);
				throw new Error('no line in the edit log');
			}),
		).rejects.toThrow('no line in the edit log');
		expect(await signOffs.signOffs()).toEqual([]);
		const { winner } = await expectOneWinner(2, (index: number) =>
			steps.withTransaction((context) => signOffs.sign(signOff({ byName: people[index] as string }), context)),
		);
		expect(await signOffs.sign(signOff({ reason: 'Another reason' }))).toBe(false);
		expect(await signOffs.signOffs()).toEqual([signOff({ byName: people[winner.index] as string })]);
	});

	it('gives the newest sign-off first, one by nobody by no name', async () => {
		await signOffs.sign(signOff());
		const recordId = 'g:GSTR-3B:2026-06';
		await signOffs.sign(
			signOff({
				id: `gstFiling:${recordId}`,
				kind: 'gstFiling',
				recordId,
				by: null,
				byName: '',
				at: '2026-12-02T06:00:00.000Z',
			}),
		);
		expect((await signOffs.signOffs()).map((one) => [one.id, one.by, one.byName])).toEqual([
			[`gstFiling:${recordId}`, null, ''],
			['purchase:p44', 'adm_1', 'Anita Sen'],
		]);
	});
});

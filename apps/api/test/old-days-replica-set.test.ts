import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	ExpenseBillModel,
	JournalLineModel,
	JournalVoucherModel,
	MongoGstReturnRepository,
	TdsChallanModel,
} from '@saha-textile/adapters-db-mongo';
import { GstReturnFiling, JournalVoucherWrite, TdsChallanWrite, type JournalVoucher } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { EditLogService } from '../src/ledger/edit-log';
import { LedgerService } from '../src/ledger/ledger.service';
import { OldDaysService } from '../src/ledger/old-days';
import { TdsService } from '../src/ledger/tds.service';
import { bootOn, canRun, key, owner, refusal, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * "Days to put right" on the whole API and a replica set. Each entry is posted by its own service on a real day, then
 * moved to the day it was once saved on, as no service takes such a day any more. Each is then put right where the list
 * sends a person: undone on its own page, or signed off when its month's GST return is filed. The trial balance comes to
 * nothing after every step, and a sign-off moves nothing in the books.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_old_days_api_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/old-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_old_days_api_test';
const TODAY = '2026-12-26';

describe.skipIf(!canRun())('days to put right, over the real books', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	let supplier = '';
	const ledger = () => service(app, LedgerService);
	const oldDays = () => service(app, OldDaysService);
	const listed = async () => (await oldDays().list()).map((row) => [row.id, row.day, row.why, row.signOff]);
	/** A posted entry as it was saved then: its voucher, and the voucher's lines, on that day. */
	const saveOn = async (voucherId: string, date: string) => {
		await JournalVoucherModel.updateOne({ _id: voucherId }, { $set: { date } }).exec();
		await JournalLineModel.updateMany({ voucherId }, { $set: { date } }).exec();
	};
	const byHand = async (date: string): Promise<JournalVoucher> => {
		shop.minute();
		const { ledgers } = await ledger().chart();
		const rent = ledgers.find((one) => one.name === 'Rent')?.id as string;
		const line = { locationId: shop.storeId, narration: '' };
		return ledger().postByHand(
			JournalVoucherWrite.parse({
				kind: 'payment',
				date,
				narration: 'Shop rent',
				lines: [
					{ ...line, ledgerId: rent, debitPaise: 420_000, creditPaise: 0 },
					{ ...line, ledgerId: shop.bankId, debitPaise: 0, creditPaise: 420_000 },
				],
				idempotencyKey: key(),
			}),
			owner,
		);
	};
	const undo = async (voucher: JournalVoucher) => {
		shop.minute();
		await ledger().reverse(
			voucher.id,
			{ date: TODAY, reason: 'Entered on the wrong day', idempotencyKey: key() },
			owner,
		);
	};
	const billOn = async (day: string, savedOn: string) => {
		const bill = await shop.bill(supplier, 5_000, day);
		await ExpenseBillModel.updateOne({ _id: bill.id }, { $set: { billDate: savedOn } }).exec();
		const vouchers = await JournalVoucherModel.find({ 'source.id': bill.id }).lean<{ _id: string }[]>().exec();
		for (const { _id } of vouchers) await saveOn(_id, savedOn);
		return bill;
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		await shop.switches({ business_set_off: true });
		supplier = await shop.business();
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('lets an entry of 31 June, one before the books and one after today be reversed, and drops them', async () => {
		expect(await listed()).toEqual([]);
		const [june, eve, ahead] = [await byHand('2026-06-30'), await byHand('2026-04-01'), await byHand('2026-12-20')];
		await saveOn(june.id, '2026-06-31');
		await saveOn(eve.id, '2026-03-31');
		await saveOn(ahead.id, '2027-01-14');
		expect(await listed()).toEqual([
			[`payment:${ahead.id}`, '2027-01-14', 'after_today', false],
			[`payment:${june.id}`, '2026-06-31', 'no_such_day', false],
			[`payment:${eve.id}`, '2026-03-31', 'before_books', false],
		]);
		await undo(june);
		await undo(eve);
		// One dated ahead goes back on its own day, as its page asks for it (ruling 22).
		shop.minute();
		await ledger().reverse(
			ahead.id,
			{ date: '2027-01-14', reason: 'Entered on the wrong day', idempotencyKey: key() },
			owner,
		);
		expect(await listed()).toEqual([]);
		await shop.trial(TODAY);
		expect(await shop.trial('2027-03-31')).toEqual({});
	});

	it('lets a supplier’s bill dated ahead be cancelled, and a challan of month 13 be undone', async () => {
		const bill = await billOn('2026-12-20', '2027-01-03');
		const rent = await shop.bill(supplier, 60_000, '2026-11-02');
		await shop.payBill(rent.id, 40_000, '2026-11-05', {
			tds: { key: 'contractor_other_payment', baseINR: 50_000 },
		});
		shop.minute();
		const challan = await service(app, TdsService).challan(
			TdsChallanWrite.parse({
				month: '2026-11',
				code: '393',
				amountINR: 1_000,
				paidOn: '2026-12-05',
				cin: '0510308 05122026 00019',
				paidFromLedgerId: shop.bankId,
			}),
			owner,
		);
		await TdsChallanModel.updateOne({ _id: challan.id }, { $set: { month: '2026-13' } }).exec();
		expect(await listed()).toEqual([
			[`expense:${bill.id}`, '2027-01-03', 'bill_after_today', false],
			[`tdsChallan:${challan.id}`, '2026-13', 'no_such_month', false],
		]);
		await service(app, ExpenseBillsService).cancel(bill.id, 'Its day was typed wrong', owner);
		await service(app, TdsService).undoChallan(
			challan.id,
			{ reason: 'Its month was typed wrong', on: TODAY } as never,
			owner,
		);
		expect(await listed()).toEqual([]);
		// Undone, the ₹1,000 deducted in November is owed again.
		expect((await shop.trial(TODAY))['tds_payable']).toBe(-100_000);
		await shop.agree([supplier], TODAY);
	});

	it('signs a bill of a filed month off once, from two copies at once, and moves nothing', async () => {
		const bill = await billOn('2026-11-28', '2026-11-31');
		const [voucher] = await JournalVoucherModel.find({ 'source.id': bill.id })
			.lean<{ lines: { gstRegistrationId: string }[] }[]>()
			.exec();
		const id = `expense:${bill.id}`;
		expect(await listed()).toEqual([[id, '2026-11-31', 'no_such_day', false]]);
		const write = { id, reason: 'The bill says 30 November.' };
		expect(await refusal(oldDays().signOff(write, owner))).toBe('old_day_can_be_undone');
		await new MongoGstReturnRepository().insert(
			GstReturnFiling.parse({
				gstRegistrationId: voucher?.lines[0]?.gstRegistrationId,
				gstin: '19AABFN1001K1Z5',
				returnType: 'GSTR-3B',
				month: '2026-11',
				arn: 'AA1911260000001',
				filedOn: '2026-12-20',
				at: '2026-12-20T06:00:00.000Z',
			}),
		);
		expect((await oldDays().list())[0]).toMatchObject({ id, month: '2026-11', signOff: true, signed: null });
		const before = await shop.trial('2027-03-31');
		const both = await raceAtOnce(2, () => oldDays().signOff(write, owner));
		const signed = { by: 'Owner', on: TODAY, reason: 'The bill says 30 November.' };
		for (const one of both) expect(one).toMatchObject({ ok: true, value: [{ id, signed }] });
		const history = await service(app, EditLogService).entries('expenseBill', bill.id);
		expect(history.filter((row) => row.action === 'accounts.old_day.signed_off')).toHaveLength(1);
		expect(await shop.trial('2027-03-31')).toEqual(before);
		expect((await shop.billNow(bill.id)).billDate).toBe('2026-11-31');
	});
});

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	BookPart,
	BusinessWrite,
	ExpenseBillCreditNoteWrite,
	Gstr2bImportWrite,
	GstRegistrationWrite,
	PeriodLockWrite,
} from '@saha-textile/contracts';
import { MongoTdsRepository } from '@saha-textile/adapters-db-mongo';
import { rolesOf } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminOrdersService } from '../src/admin-orders/admin-orders.service';
import { CompanyService } from '../src/company/company.service';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { Gstr3bInputs } from '../src/gst/gstr3b-inputs';
import { LedgerService } from '../src/ledger/ledger.service';
import { TdsService } from '../src/ledger/tds.service';
import { BooksReportsService } from '../src/reports/books-reports.service';
import { bootOn, canRun, gstin, key, OWNER_ID, owner, refusal, rs, service, shutDown } from './accuracy/boot';
import { addPlace } from './accuracy/moving';
import { ONE_STORE_GSTIN, ONE_STORE_PAN } from './accuracy/one-store';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * A shop's days around a set-off (owner, 25 Dec 2026), in the order they come: the first day of the books, two GSTINs, a
 * full credit limit, delivery and paise, papers entered wrongly, the GST return that takes back credit on a bill unpaid
 * too long, and the year's last day before and after the year is shut. After every step the books and the papers agree.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_set_off_days_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/business-set-off-shop-days-replica-set.test.ts
 */
const DATABASE = 'saha_textile_set_off_days_test';
const TODAY = '2026-11-20';

describe.skipIf(!canRun())('a shop’s days around a set-off', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const everyone: string[] = [];
	const business = async (...args: Parameters<TwoAccounts['business']>) => {
		const id = await shop.business(...args);
		everyone.push(id);
		return id;
	};
	const agree = (day = TODAY) => shop.agree(everyone, day);

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', '2026-04-01');
		await shop.switches({ business_set_off: true });
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('is recorded on the first day of the books, and refused on the day before', async () => {
		shop.today('2026-04-01');
		const biz = await business({}, { signedOn: '2026-03-01' });
		await shop.bill(biz, 1_000, '2026-04-01');
		await shop.order('first', biz, 1_180);
		expect(await refusal(shop.record(biz, 100, { on: '2026-03-31' }))).toBe('date_before_books');
		const row = await shop.record(biz, 1_180, { on: '2026-04-01' });
		expect(await agree('2026-04-01')).toMatchObject({ [biz]: { owesUs: 0, weOwe: 0 } });
		await shop.undo(biz, row, '2026-04-01');
		expect(await agree('2026-04-01')).toMatchObject({ [biz]: { owesUs: 1_180, weOwe: 1_180 } });
		await shop.record(biz, 1_180);
	});

	it('settles bills of two GSTINs of ours, each at its own location', async () => {
		await service(app, CompanyService).saveRegistration(
			null,
			GstRegistrationWrite.parse({
				gstin: gstin('19', ONE_STORE_PAN, '2'),
				legalName: 'Second business',
				terms: { from: '2026-04-01', kind: 'regular', scheme: 'monthly' },
			}),
			true,
			() => 'gst_two',
		);
		const second = await addPlace(app, 'Salt Lake studio', 'SLK', 'gst_two');
		const biz = await business();
		const here = await shop.bill(biz, 1_000, '2026-11-01');
		const there = await shop.bill(biz, 2_000, '2026-11-02', { locationId: second });
		await shop.order('two', biz, 2_500);
		const row = await shop.record(biz, 2_500);
		expect([await shop.left(here.id), await shop.left(there.id)]).toEqual([0, 1_040]);
		const voucher = await service(app, LedgerService).voucher(row.setOff?.voucherId as string);
		const at = (locationId: string) =>
			voucher.lines
				.filter((line) => line.locationId === locationId)
				.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
		// Each GSTIN's own books balance: what its bill lost, its share of the buyer's debt lost too.
		expect([at(shop.storeId), at(second)]).toEqual([0, 0]);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 1_040 } });
	});

	it('frees credit to the rupee: an account at its limit takes an order of exactly what was set off', async () => {
		const biz = await business({ customer: { zoneId: 'zone_retail', creditLimitINR: 1_180, creditDays: 30 } });
		await shop.bill(biz, 1_000, '2026-11-01');
		await shop.order('limit', biz, 1_180);
		const account = async () =>
			(await shop.businesses.searchBuyers('Nila Traders', 50)).find((row) => row.id === biz);
		expect((await account())?.creditAvailableINR).toBe(0);
		await expect(shop.order('over', biz, 1, false)).rejects.toThrow();
		await shop.record(biz, 1_180);
		expect((await account())?.creditAvailableINR).toBe(1_180);
		await shop.order('again', biz, 1_180);
		expect((await account())?.creditAvailableINR).toBe(0);
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 1_180, weOwe: 0 } });
	});

	it('takes paise and a rounded bill, however many papers it is spread over', async () => {
		const biz = await business();
		for (const [index, taxable] of [33.33, 66.67, 0.35, 1_234.56].entries())
			await shop.bill(biz, taxable, `2026-11-0${index + 1}`);
		for (const [index, price] of [100, 1, 1_000].entries()) await shop.order(`paise${index}`, biz, price);
		const before = (await agree())[biz] as { owesUs: number; weOwe: number };
		const most = Math.min(before.owesUs, before.weOwe);
		expect((await shop.setOffs.choices(biz, TODAY)).mostINR).toBe(most);
		const rows = [await shop.record(biz, 0.07), await shop.record(biz, 99.94)];
		rows.push(await shop.record(biz, Math.round((most - 100.01) * 100) / 100));
		const after = (await agree())[biz] as { owesUs: number; weOwe: number };
		expect([rs(after.owesUs), rs(after.weOwe)]).toEqual([
			rs(before.owesUs) - rs(most),
			rs(before.weOwe) - rs(most),
		]);
		for (const row of rows.reverse()) await shop.undo(biz, row);
		expect((await agree())[biz]).toEqual(before);
	});

	it('is put right after a wrong business, a wrong amount or a bill entered twice', async () => {
		const [right, wrong] = [await business(), await business()];
		const bill = await shop.bill(wrong, 1_000, '2026-11-01');
		await shop.order('wrongbiz', wrong, 1_180);
		await shop.order('rightbiz', right, 1_180);
		const row = await shop.record(wrong, 1_180);
		const bills = service(app, ExpenseBillsService);
		// The bill was the other business's: it cannot go while the set-off settles it; undone, it can.
		const cancel = () => bills.cancel(bill.id, 'Another business’s bill', owner);
		expect(await refusal(cancel())).toBe('expense_bill_set_off');
		await shop.undo(wrong, row);
		await cancel();
		await shop.bill(right, 1_000, '2026-11-01');
		expect((await shop.record(right, 1_000)).amountINR).toBe(-1_000);
		expect(await agree()).toMatchObject({
			[wrong]: { owesUs: 1_180, weOwe: 0 },
			[right]: { owesUs: 180, weOwe: 180 },
		});
		// The supplier lowers the bill after it was settled: the rest of what was set off is theirs to give back.
		const [settled] = (await shop.setOffs.choices(right, TODAY)).bills;
		const kept = await shop.billNow(settled?.id as string);
		await bills.creditNote(
			kept.id,
			ExpenseBillCreditNoteWrite.parse({
				number: `CN/${key().slice(0, 6)}`,
				date: TODAY,
				lines: [{ line: 0, taxableINR: 300 }],
				version: kept.version,
			}),
			owner,
		);
		expect(await agree()).toMatchObject({ [right]: { owesUs: 180, weOwe: -174 } });
		expect(await refusal(shop.record(right, 1))).toBe('setoff_nothingToSetOff');
	});

	it('keeps the name it was recorded under when the business is renamed, and goes on settling it', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-01');
		await shop.order('renamed', biz, 1_180);
		const row = await shop.record(biz, 180);
		const was = await shop.businesses.get(biz);
		await shop.businesses.update(
			biz,
			BusinessWrite.parse({
				...was,
				legalName: 'Nila Traders and Sons',
				sellsToUs: true,
				supplier: { paymentTermsDays: 15, usesItemCodes: false },
				customer: { zoneId: 'zone_retail', creditLimitINR: 500_000, creditDays: 30 },
				revision: was.revision,
				// Its tax invoice carries the old name.
				change: { kind: 'day', on: TODAY },
			}),
			OWNER_ID,
			true,
			true,
		);
		const books = service(app, LedgerService);
		const nameOn = async (id?: string) => (await books.voucher(id as string)).narration;
		expect(await nameOn(row.setOff?.voucherId)).toContain(was.legalName);
		const later = await shop.record(biz, 1_000);
		expect(await nameOn(later.setOff?.voucherId)).toContain('Nila Traders and Sons');
		expect(await agree()).toMatchObject({ [biz]: { owesUs: 0, weOwe: 0 } });
	});

	it('is read by every list a shop keeps: the order’s money, the audit trail, the ledger’s statement', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-01');
		await shop.order('listed', biz, 1_180);
		const row = await shop.record(biz, 1_180);
		const page = await service(app, AdminOrdersService).detail('listed');
		expect(JSON.stringify(page)).toContain(row.documentNumber);
		const trail = await service(app, BooksReportsService).auditRows({ from: TODAY, to: TODAY });
		expect(trail.rows.find((entry) => entry.action === 'business.setoff' && entry.entityId === biz)).toBeDefined();
		// Both lines name the business, on the statement of the ledger each stands in.
		const books = service(app, LedgerService);
		const { ledgers } = await books.chart();
		const { legalName } = await shop.businesses.get(biz);
		for (const role of ['creditors_control', 'debtors_control'] as const) {
			const ledger = ledgers.find((row) => rolesOf(row).includes(role));
			const { rows } = await books.statement(
				ledger?.id as string,
				{ from: TODAY, to: TODAY, locationIds: [] },
				owner,
			);
			const line = rows.find((one) => one.number === row.documentNumber);
			expect([line?.debitPaise, line?.creditPaise]).toEqual(
				role === 'creditors_control' ? [rs(1_180), 0] : [0, rs(1_180)],
			);
			expect(line?.narration).toContain(legalName);
		}
		await agree();
	});

	it('gives back no GST credit on a bill a set-off paid in time, and does on one it was undone from', async () => {
		const biz = await business();
		const [paid, undone] = [await shop.bill(biz, 1_000, '2026-05-05'), await shop.bill(biz, 2_000, '2026-05-06')];
		shop.today('2026-10-20');
		await shop.order('credit', biz, 5_000);
		// Their return says both bills, so the credit on them stands.
		const { gstin: theirs } = await shop.businesses.get(biz);
		const line = (bill: { billNumber: string; taxableINR: number }, dt: string) => ({
			inum: bill.billNumber,
			dt,
			txval: bill.taxableINR,
			igst: 0,
			cgst: bill.taxableINR * 0.09,
			sgst: bill.taxableINR * 0.09,
			rev: 'N',
			itcavl: 'Y',
		});
		await service(app, Gstr2bService).import(
			Gstr2bImportWrite.parse({
				gstRegistrationId: 'gst_one',
				file: {
					data: {
						gstin: ONE_STORE_GSTIN,
						rtnprd: '052026',
						gendt: '14-06-2026',
						docdata: {
							b2b: [
								{
									ctin: theirs,
									trdnm: 'Nila',
									inv: [line(paid, '05-05-2026'), line(undone, '06-05-2026')],
								},
							],
						},
					},
				},
			}),
			owner,
		);
		// Both set off on 20 October, inside the days the law gives a bill of May.
		await shop.record(biz, 1_180, {
			bills: [{ kind: 'expenseBill', id: paid.id, amountINR: 1_180 }],
		});
		const row = await shop.record(biz, 2_360, {
			bills: [{ kind: 'expenseBill', id: undone.id, amountINR: 2_360 }],
		});
		expect(row.setOff?.bills).toHaveLength(1);
		shop.today(TODAY);
		// What the return after the limit takes back, as the books feed it.
		const takenBack = async () => (await service(app, Gstr3bInputs).collect('gst_one', '2026-12')).rule37;
		expect(await takenBack()).toEqual({ igst: 0, cgst: 0, sgst: 0 });
		await shop.undo(biz, row, TODAY);
		// Only the bill the undo left unpaid: ₹360 of credit.
		expect(await takenBack()).toEqual({ igst: 0, cgst: rs(180), sgst: rs(180) });
		await agree();
	});

	it('deducts TDS by the day it is dated: the old year’s payments count on 31 March, and none on 1 April', async () => {
		const biz = await business();
		await shop.bill(biz, 100_000, '2026-11-01');
		await shop.order('both_years', biz, 200_000);
		await shop.record(biz, 118_000);
		await shop.bill(biz, 20_000, '2026-11-03');
		shop.today('2027-04-05');
		const books = service(app, TdsService);
		const tds = { key: 'contractor_other_payment', baseINR: 20_000 };
		const quote = (day: string) => books.quote({ ...tds, supplierId: biz, day });
		const [march, april] = [await quote('2027-03-31'), await quote('2027-04-01')];
		expect([march.applies, march.paidThisYearINR, april.applies, april.paidThisYearINR]).toEqual([
			true,
			100_000,
			false,
			0,
		]);
		const taken = async () =>
			(await new MongoTdsRepository().deductions('2026-04-01', '2027-04-05')).filter(
				(one) => one.supplierId === biz,
			);
		const old = await shop.record(biz, 23_600 - march.amountINR, { on: '2027-03-31', tds });
		expect(await taken()).toMatchObject([{ date: '2027-03-31', amountINR: march.amountINR, reversed: false }]);
		await agree('2027-04-05');
		// Entered on the wrong day: undone on the day it was dated, and recorded again on the next, a new year's first.
		await shop.undo(biz, old, '2027-03-31');
		expect(await refusal(shop.record(biz, 23_600, { on: '2027-04-01', tds }))).toBe('tds_under_limit');
		await shop.record(biz, 23_600, { on: '2027-04-01' });
		expect(await taken()).toMatchObject([{ date: '2027-03-31', reversed: true }]);
		expect(await agree('2027-04-05')).toMatchObject({ [biz]: { owesUs: 58_400, weOwe: 0 } });
	});

	it('is dated the year’s last day while that year is open, and after it is shut only undone in the new one', async () => {
		const biz = await business();
		await shop.bill(biz, 1_000, '2026-11-01');
		await shop.order('march', biz, 1_180);
		shop.today('2027-04-05');
		const row = await shop.record(biz, 500, { on: '2027-03-31' });
		await agree('2027-04-05');
		const months = [...Array(12).keys()].map((n) => new Date(Date.UTC(2026, 3 + n, 1)).toISOString().slice(0, 7));
		await service(app, LedgerService).lockPeriods(
			PeriodLockWrite.parse({
				months,
				parts: [...BookPart.options],
				reason: 'The year is closed',
				state: 'locked',
			}),
			owner,
		);
		const year = await shop.trial('2027-03-31');
		expect(await refusal(shop.record(biz, 100, { on: '2027-03-31' }))).toBe('date_month_locked');
		expect(await refusal(shop.undo(biz, row, '2027-03-31'))).toBe('date_month_locked');
		await shop.undo(biz, row, '2027-04-05');
		await shop.record(biz, 680, { on: '2027-04-01' });
		expect(await shop.trial('2027-03-31')).toEqual(year);
		expect(await agree('2027-04-05')).toMatchObject({ [biz]: { owesUs: 500, weOwe: 500 } });
	});
});

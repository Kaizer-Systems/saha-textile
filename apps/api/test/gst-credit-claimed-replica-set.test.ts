import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DATA_MIGRATIONS, getMongoose } from '@saha-textile/adapters-db-mongo';
import {
	bankInvoiceOf,
	type ExpenseBill,
	ExpenseBillPayWrite,
	ExpenseBillWrite,
	FeeInvoiceWrite,
	Gstr2bImportWrite,
	GstOpeningWrite,
	GstReturnFilingWrite,
	GstReturnPrepare,
	PaymentMethodFeesWrite,
	type GstReturnDraft,
} from '@saha-textile/contracts';
import type { TransactionManagerPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { FeeInvoicesService } from '../src/expense-bills/fee-invoices';
import { CreditReturns } from '../src/gst/credit-returns';
import { GstLapsedCreditService } from '../src/gst/gst-lapsed-credit.service';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { GstReturnsService } from '../src/gst/gst-returns.service';
import { Gstr2bService } from '../src/gst/gstr2b.service';
import { TRANSACTION_MANAGER } from '../src/infra/tokens';
import { LedgerService } from '../src/ledger/ledger.service';
import { PaymentMethodsService } from '../src/payment-methods/payment-methods.service';
import { bootOn, type Books, canRun, gstin, owner, rs, service, shutDown } from './accuracy/boot';
import { ONE_STORE_GSTIN, oneStore, supplierOf } from './accuracy/one-store';

/**
 * What each GSTR-3B claimed, on the real books: a bill claimed in May and cancelled in June gives its credit back in
 * June's return, once; a bill booked after its month's return waits until a 2B shows it; the release step writes the
 * same lists on returns approved before they were kept; a provider's fee invoice is claimed through its own 2B line, once,
 * while a bank's charge is listed until its own invoice is matched; and a bill whose credit was written off as time-barred leaves the input
 * tax once when it is cancelled.
 *
 *   bash .claude/audit-verdict-23dec/dbtest.sh saha_textile_s27_credit_test pnpm --filter @saha-textile/api exec vitest run test/gst-credit-claimed-replica-set.test.ts
 */
const PAN = 'AAKFR1234M';
const PRINTER = gstin('19', PAN);

describe.skipIf(!canRun())('what a GSTR-3B claimed on each bill', { timeout: 60_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	let reg = '';
	let supplierId = '';
	let bankId = '';
	const kept: Record<string, ExpenseBill> = {};
	const bills = () => service(app, ExpenseBillsService);
	const returns = () => service(app, GstReturnsService);
	const at = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));

	beforeAll(async () => {
		app = await bootOn('saha_textile_s27_credit_test');
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-05-05');
		({ books, storeId, bankId, registrationId: reg } = await oneStore(app, '2026-04-01'));
		supplierId = (await supplierOf(app, 'Rang Printers', { kind: 'regular', gstin: PRINTER, pan: PAN })).id;
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	/** A posted bill with 18% GST: 9% each half. */
	const bill = async (number: string, billDate: string, taxableINR: number) => {
		const draft = await bills().create(
			ExpenseBillWrite.parse({
				supplierId,
				billNumber: number,
				billDate,
				locationId: storeId,
				lines: [{ expenseLedgerId: books.ledgerId('Rent'), what: 'Labels', taxableINR, gstRatePct: 18 }],
			}),
		);
		kept[number] = await bills().post(draft.id, owner);
		return kept[number];
	};
	const import2b = (
		month: string,
		lines: readonly (readonly [number: string, date: string, taxable: number])[] = [],
	) =>
		service(app, Gstr2bService).import(
			Gstr2bImportWrite.parse({
				gstRegistrationId: reg,
				file: {
					data: {
						gstin: ONE_STORE_GSTIN,
						rtnprd: `${month.slice(5)}${month.slice(0, 4)}`,
						gendt: `14-${month.slice(5)}-${month.slice(0, 4)}`,
						docdata: {
							b2b: lines.map(([inum, date, txval]) => ({
								ctin: PRINTER,
								trdnm: 'Rang Printers',
								inv: [
									{
										inum,
										dt: date.split('-').reverse().join('-'),
										txval,
										igst: 0,
										cgst: txval * 0.09,
										sgst: txval * 0.09,
										rev: 'N',
										itcavl: 'Y',
									},
								],
							})),
						},
					},
				},
			}),
			owner,
		);
	const prepare = (returnType: 'GSTR-1' | 'GSTR-3B', month: string) =>
		returns().prepare(GstReturnPrepare.parse({ gstRegistrationId: reg, returnType, month }), owner);
	const file = async (returnType: 'GSTR-1' | 'GSTR-3B', month: string, filedOn: string) => {
		let draft = await prepare(returnType, month);
		expect(draft.problems).toEqual([]);
		for (const to of ['checked', 'approved'] as const)
			draft = await returns().step(draft.id, { to, version: draft.version }, owner);
		await service(app, LedgerService).markFiled(
			GstReturnFilingWrite.parse({ gstRegistrationId: reg, returnType, month, arn: 'AA1905261234567', filedOn }),
			owner,
		);
		return draft;
	};
	const month = async (name: string, filedOn: string) => {
		await file('GSTR-1', name, filedOn);
		return file('GSTR-3B', name, filedOn);
	};
	const moves = (draft: GstReturnDraft) =>
		draft.credit?.map((one) => [one.why, one.number, one.tax.cgst, one.tax.sgst]);
	const waiting = (draft: GstReturnDraft) => draft.waiting?.map((one) => [one.why, one.number, one.tax.cgst]);
	/** What stands on Input CGST in the books on a day. */
	const inputCgst = async (day: string) => (await books.trial(day))['Input CGST'] ?? 0;
	const drafts = () => getMongoose().connection.collection('gstReturnDrafts');

	it('keeps what it claimed, bill by bill', async () => {
		await service(app, GstOpeningService).record(
			GstOpeningWrite.parse({
				gstRegistrationId: reg,
				month: '2026-04',
				basis: 'none',
				lastPeriod: null,
				credit: { igst: 0, cgst: 0, sgst: 0 },
				toReclaim: { igst: 0, cgst: 0, sgst: 0 },
				expectedUpdatedAt: null,
			}),
			owner,
		);
		await import2b('2026-04');
		expect((await month('2026-04', '2026-05-05')).credit).toEqual([]);

		at('2026-05-20');
		await bill('B1', '2026-05-10', 10_000);
		await bill('C1', '2026-05-12', 20_000);
		await bills().pay(
			(kept['B1'] as ExpenseBill).id,
			ExpenseBillPayWrite.parse({
				amountINR: 11_800,
				paidOn: '2026-05-20',
				mode: 'bank_transfer',
				reference: 'UTR1',
				version: (kept['B1'] as ExpenseBill).version,
			}),
			owner,
		);
		at('2026-06-05');
		await import2b('2026-05', [
			['B1', '2026-05-10', 10_000],
			['C1', '2026-05-12', 20_000],
		]);
		const may = await month('2026-05', '2026-06-05');
		expect(moves(may)?.sort()).toEqual([
			['claimed', 'B1', rs(900), rs(900)],
			['claimed', 'C1', rs(1_800), rs(1_800)],
		]);
		expect(await service(app, CreditReturns).onBill((kept['C1'] as ExpenseBill).id)).toEqual({
			claimedIn: '2026-05',
			taxINR: 3_600,
		});
	});

	it('the release step writes the same lists on returns approved before they were kept', async () => {
		// Cancelled after May was approved: May claimed it, and its list says so.
		at('2026-06-20');
		const id = (kept['C1'] as ExpenseBill).id;
		const runs = await raceAtOnce(2, () => bills().cancel(id, 'Billed twice', owner));
		expect(runs.filter((run) => run.ok)).toHaveLength(1);
		expect(await inputCgst('2026-06-20')).toBe(rs(900));

		const step = DATA_MIGRATIONS.find((one) => one.id.startsWith('0103-'));
		const lists = () =>
			drafts()
				.find({ returnType: 'GSTR-3B' })
				.project({ month: 1, credit: 1, waiting: 1 })
				.sort({ month: 1 })
				.toArray();
		const before = await lists();
		await drafts().updateMany({}, { $unset: { credit: '', waiting: '' } });
		expect(await step?.up()).toBe('2 approved GSTR-3B returns now say what was claimed on each bill');
		expect(await lists()).toEqual(before);
		expect(await step?.up()).toBe('every approved GSTR-3B already says what it claimed on each bill');

		// A return whose figures its bills don't explain: its bills are kept, and the difference is said.
		await drafts().updateOne(
			{ returnType: 'GSTR-3B', month: '2026-05' },
			{ $unset: { credit: '', waiting: '' }, $inc: { 'portal.itc_elg.itc_avl.$[bills].camt': 100 } },
			{ arrayFilters: [{ 'bills.ty': 'OTH' }] },
		);
		expect(await step?.up()).toContain(`${ONE_STORE_GSTIN} 2026-05 (IGST ₹0.00, CGST ₹100.00, SGST ₹0.00)`);
		const [, may] = await lists();
		expect(may?.['credit']).toEqual(before[1]?.['credit']);
		expect(may?.['waiting']).toMatchObject([
			{ why: 'credit_not_as_filed', tax: { igst: 0, cgst: rs(100), sgst: 0 } },
		]);
	});

	it('gives the cancelled bill’s credit back once, and a late bill waits for its 2B', async () => {
		// Dated in April, whose return is filed: the books take its credit on 1 June, the return only with a 2B.
		await bill('L1', '2026-04-20', 5_000);
		expect(await inputCgst('2026-06-20')).toBe(rs(1_350));
		at('2026-07-05');
		await import2b('2026-06');
		const june = await month('2026-06', '2026-07-05');
		expect(moves(june)).toEqual([['changed', 'C1', rs(-1_800), rs(-1_800)]]);
		expect(waiting(june)).toEqual([['late_bill_not_in_2b', 'L1', rs(450)]]);

		at('2026-08-05');
		await import2b('2026-07', [['L1', '2026-04-20', 5_000]]);
		const july = await month('2026-07', '2026-08-05');
		expect(moves(july)).toEqual([['claimed', 'L1', rs(450), rs(450)]]);
		expect(waiting(july)).toEqual([]);
		// Claimed 2,700, given back 1,800, claimed 450: what the books hold.
		expect(await inputCgst('2026-08-05')).toBe(rs(900 + 1_800 - 1_800 + 450));
	});

	it('claims a provider’s fee invoice once, through its own 2B line, and lists a bank’s charge until its own invoice is matched', async () => {
		// A provider bills a month from its last day on.
		at('2026-08-31');
		const before = await inputCgst('2026-08-31');
		const methods = service(app, PaymentMethodsService);
		const row = (await methods.rows()).find((one) => one.gateway === 'ccavenue');
		if (!row) throw new Error('no gateway row');
		await methods.setFees(
			row.id,
			PaymentMethodFeesWrite.parse({ feeInvoicesFrom: supplierId, chargesLedgerId: null, version: row.version }),
			null,
		);
		const fees = service(app, FeeInvoicesService);
		const invoice = await fees.create(
			FeeInvoiceWrite.parse({
				methodRowId: row.id,
				month: '2026-08',
				number: 'FEE/8',
				date: '2026-08-31',
				lines: [
					{
						what: 'Gateway rent',
						taxableINR: 4_000,
						gstINR: 720,
						how: 'debitedFromBank',
						bankLedgerId: bankId,
					},
				],
			}),
			owner,
		);
		// Matched twice at once it posts once, and its paper can't be typed as an expense bill too.
		await raceAtOnce(2, () => fees.match(invoice.id, owner));
		await expect(bill('FEE/8', '2026-08-31', 4_000)).rejects.toThrow('bill_seen_before:paper:feeInvoice:FEE/8');
		expect(await inputCgst('2026-08-31')).toBe(before + rs(360));

		// A bank's charge with its GST, taken from a statement; its invoice never came.
		const charge = {
			date: '2026-08-14',
			narration: 'Bank charge',
			lines: [
				{ ledger: { role: 'bank_charges' }, debitPaise: rs(100), locationId: storeId },
				{ ledger: { role: 'input_cgst' }, debitPaise: rs(9), locationId: storeId },
				{ ledger: { role: 'input_sgst' }, debitPaise: rs(9), locationId: storeId },
				{ ledger: { id: bankId }, creditPaise: rs(118), locationId: storeId },
			],
			source: { type: 'bankLine' as const, id: 'bl_1', number: 'bl_1' },
			idempotencyKey: 'bankLine:bl_1',
		};
		await app
			.get<TransactionManagerPort>(TRANSACTION_MANAGER, { strict: false })
			.withTransaction((context) => service(app, LedgerService).post(charge, context, null));
		at('2026-09-05');
		await import2b('2026-08', [
			['FEE/8', '2026-08-31', 4_000],
			['BANK/8', '2026-08-31', 100],
		]);
		await file('GSTR-1', '2026-08', '2026-09-05');
		expect(waiting(await prepare('GSTR-3B', '2026-08'))).toEqual([['charge_without_invoice', '2026-08', rs(9)]]);
		// The bank's invoice comes: matched twice at once, it claims what the statement booked and moves no money.
		const bankInvoice = (taxableINR: number, gstINR: number) =>
			FeeInvoiceWrite.parse({
				methodRowId: bankInvoiceOf(bankId),
				supplierId,
				month: '2026-08',
				number: 'BANK/8',
				date: '2026-08-31',
				lines: [{ what: 'Charges', taxableINR, gstINR, how: 'debitedFromBank' }],
			});
		const money = (await books.trial('2026-09-05'))['HDFC current account'];
		const bank = await fees.create(bankInvoice(100, 18), owner);
		await raceAtOnce(2, () => fees.match(bank.id, owner));
		expect((await books.trial('2026-09-05'))['HDFC current account']).toBe(money);
		const august = await file('GSTR-3B', '2026-08', '2026-09-05');
		expect(moves(august)?.sort()).toEqual([
			['claimed', 'BANK/8', rs(9), rs(9)],
			['claimed', 'FEE/8', rs(360), rs(360)],
		]);
		expect(waiting(august)).toEqual([]);

		// Its return filed, the match can't be undone: the provider's next invoice or note corrects it.
		await expect(fees.unmatch(invoice.id, { reason: 'Wrong provider', on: '2026-09-05' }, owner)).rejects.toThrow(
			'undo_gst_filed',
		);
		expect(await inputCgst('2026-09-05')).toBe(before + rs(369));
	});

	it('a bill whose credit was written off leaves the input tax once when it is cancelled', async () => {
		at('2026-09-20');
		const never = await bill('N1', '2026-09-10', 30_000);
		const held = await inputCgst('2026-09-20');
		at('2027-12-10');
		const lapsed = () => service(app, GstLapsedCreditService);
		const row = (await lapsed().list({ gstRegistrationId: reg })).rows.find((one) => one.billId === never.id);
		expect(row).toMatchObject({ billNumber: 'N1', voucherId: null });
		const write = { gstRegistrationId: reg, billId: never.id, kind: 'expense' as const };
		await raceAtOnce(2, () => lapsed().writeOff(write, owner));
		expect(await inputCgst('2027-12-10')).toBe(held - rs(2_700));
		const writtenOff = async () => (await books.trial('2027-12-10'))['Input tax not claimable (time-barred)'] ?? 0;
		expect(await writtenOff()).toBe(rs(5_400));
		await raceAtOnce(2, () => bills().cancel(never.id, 'Never delivered', owner));
		expect(await inputCgst('2027-12-10')).toBe(held - rs(2_700));
		expect(await writtenOff()).toBe(0);
		// Every debit has its credit.
		const trial = await books.trial('2027-12-10');
		expect(Object.values(trial).reduce((sum, paise) => sum + paise, 0)).toBe(0);
	});
});

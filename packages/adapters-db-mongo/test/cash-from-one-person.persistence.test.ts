import { buyerKeys, type CashBuyer } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { EmployeeModel, PayrollRunModel } from '../src/models/bank.model';
import { CashTurnModel, PettyExpenseModel } from '../src/models/cash.model';
import { PaymentDisputeModel } from '../src/models/payment-dispute.model';
import {
	CreditNoteModel,
	JournalLineModel,
	LedgerEntryModel,
	OrderModel,
	PaymentModel,
	SupplierModel,
} from '../src/models/index';
import { PurchaseInvoiceModel, SupplierPaymentModel } from '../src/models/purchasing.model';
import { PaymentVoucherModel } from '../src/models/self-invoices.model';
import { MongoCashRepository } from '../src/repositories/cash.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, type Doc, ownDatabase, put } from './own-database';
import { AT, creditNoteRow, disputeRow, orderRow, paymentRow } from './row-fixtures';

/**
 * What the limits on cash read: the cash one buyer handed over in a day or for one order, and the cash paid out to one
 * person in a day. Amounts are written in rupees and read in paise.
 */
const DAY = '2026-12-10';
const GSTIN = '19AAKFR1234M1ZV';

describe.skipIf(!hasMongoEnv())('cash taken from and paid to one person (integration, rs0)', () => {
	ownDatabase('cash_person');
	const repo = new MongoCashRepository();
	const transactions = new MongoTransactionManager();
	const buyer = (over: Partial<CashBuyer> = {}): CashBuyer => ({
		customerId: null,
		businessId: null,
		gstin: null,
		mobile: null,
		...over,
	});
	const paid = (id: string, orderId: string, amountINR: number, over: Doc = {}): Doc =>
		paymentRow(id, orderId, amountINR, { method: 'cash', receivedOn: DAY, ...over });
	const byPaise = (rows: { orderId: string | null; paise: number }[]) =>
		[...rows].sort((a, b) => b.paise - a.paise).map((row) => [row.orderId, row.paise]);

	it('takes a turn once for each name asked, and forgets a day’s turns a week after it', async () => {
		const turns = () => allStored(CashTurnModel);
		await transactions.withTransaction((context) =>
			repo.takeTurns(['payee:b', 'payee:a', 'payee:b'], DAY, context),
		);
		await transactions.withTransaction((context) => repo.takeTurns(['ledger:till', 'payee:a'], null, context));
		expect(await turns()).toEqual([
			{ _id: 'ledger:till', turns: 1, expiresAt: null },
			{ _id: 'payee:a', turns: 2, expiresAt: null },
			{ _id: 'payee:b', turns: 1, expiresAt: new Date('2026-12-17T00:00:00.000Z') },
		]);
	});

	it('says how often a turn was taken, its own transaction’s included', async () => {
		const turn = 'gst-returns:reg_turns';
		expect(await repo.turnsTaken(turn)).toBe(0);
		await transactions.withTransaction(async (context) => {
			await repo.takeTurns([turn], null, context);
			expect(await repo.turnsTaken(turn, context)).toBe(1);
			expect(await repo.turnsTaken('gst-returns:reg_other', context)).toBe(0);
		});
		expect(await repo.turnsTaken(turn)).toBe(1);
		await CashTurnModel.deleteOne({ _id: turn });
	});

	it('adds a cash ledger up by the day it was booked and by the day the money really moved', async () => {
		const line = (id: string, date: string, over: Doc): Doc => ({ _id: id, ledgerId: 'till', date, ...over });
		await put(
			JournalLineModel,
			line('l1', '2026-12-08', { debitPaise: 100_000, creditPaise: 0 }),
			line('l2', '2026-12-09', { debitPaise: 0, creditPaise: 30_000 }),
			// Booked on the 10th for money that came on the 8th.
			line('l3', DAY, { debitPaise: 5_000, creditPaise: 0, ownDate: '2026-12-08' }),
			line('l4', DAY, { creditPaise: 20_000 }),
			line('l5', DAY, { debitPaise: 2_000 }),
			{ ...line('l6', DAY, { debitPaise: 9_999 }), ledgerId: 'bank' },
		);
		const read = await repo.ledgerDays('till', '2026-12-09');
		expect(read.booked.beforePaise).toBe(100_000);
		expect(read.booked.days.sort((a, b) => a.date.localeCompare(b.date))).toEqual([
			{ date: '2026-12-09', paise: -30_000 },
			{ date: DAY, paise: -13_000 },
		]);
		expect(read.own.beforePaise).toBe(105_000);
		expect(read.own.days.sort((a, b) => a.date.localeCompare(b.date))).toEqual([
			{ date: '2026-12-09', paise: -30_000 },
			{ date: DAY, paise: -18_000 },
		]);
		expect(await transactions.withTransaction((context) => repo.ledgerDays('none', DAY, context))).toEqual({
			booked: { beforePaise: 0, days: [] },
			own: { beforePaise: 0, days: [] },
		});
	});

	it('counts the day’s cash at a counter and on delivery, less the credit an exchange brought, never a courier’s', async () => {
		const exchange = (noteId: string) => ({
			history: [{ detail: { counter: 'sold' } }, { detail: { creditNoteId: noteId } }],
		});
		await put(
			OrderModel,
			orderRow('o1', { buyer: { customerId: 'c1', mobile: '+919800000001' } }),
			orderRow('o2', { userId: 'u2', ...exchange('n1') }),
			orderRow('o3'),
			orderRow('o4', exchange('n1')),
			orderRow('o5', exchange('n_gone')),
			orderRow('o6', exchange('n_empty')),
		);
		await put(
			PaymentModel,
			paid('p1', 'o1', 150_000.1),
			paid('p2', 'o2', 2_000),
			paid('p3', 'o3', 800, { method: 'cashOnDelivery', collector: 'staff', state: 'partRefunded' }),
			// The note was worth more than the new bill: no cash came for it.
			paid('p4', 'o4', 300),
			paid('p5', 'o5', 70),
			paid('p6', 'o6', 60),
			// Its order is not there any more: counted, for a buyer nobody can name.
			paid('p7', 'o_gone', 40),
			paid('p8', 'o1', 0, { amountINR: undefined }),
			// Not cash in hand that day: a courier's, one entered wrongly, a UPI, another day's.
			paid('q1', 'o1', 999, { method: 'cashOnDelivery', collector: 'courier' }),
			paid('q2', 'o1', 999, { state: 'void' }),
			paid('q3', 'o1', 999, { method: 'upi' }),
			paid('q4', 'o1', 999, { receivedOn: '2026-12-11' }),
		);
		await put(CreditNoteModel, creditNoteRow('n1', 'old'), { _id: 'n_empty' });
		const read = await repo.cashReceivedOn(DAY);
		expect(byPaise(read)).toEqual([
			['o1', 15_000_010],
			// ₹2,000 less the note's ₹1,050.
			['o2', 95_000],
			['o3', 80_000],
			['o5', 7_000],
			['o6', 6_000],
			['o_gone', 4_000],
			['o4', 0],
			['o1', 0],
		]);
		const from = (orderId: string) => read.find((row) => row.orderId === orderId)?.buyer;
		// A phone an older counter bill holds as text is read as a number, and is the same buyer's either way.
		const mobile = { countryCallingCode: '91', number: '9800000001' };
		expect(from('o1')).toEqual(buyer({ customerId: 'c1', mobile }));
		expect(buyerKeys(buyer({ mobile }))).toEqual(buyerKeys(buyer({ mobile: '+919800000001' })));
		expect(from('o2')).toEqual(buyer({ customerId: 'u2' }));
		expect(from('o_gone')).toEqual(buyer());
		expect(await repo.cashReceivedOn('2026-12-12')).toEqual([]);
	});

	it('counts cash a buyer paid back after a lost dispute, on the day it came', async () => {
		const back = (on: string, method: string | null, amountINR: number) => ({ on, method, amountINR });
		await put(OrderModel, orderRow('o1', { buyer: { businessId: 'b1', gstin: GSTIN } }));
		await put(
			PaymentDisputeModel,
			disputeRow('d1', 'o1', {
				recoveries: [back(DAY, 'cash', 700), back(DAY, 'upi', 100), back(AT, 'cash', 50)],
			}),
			disputeRow('d2', 'o_gone', { recoveries: [back(DAY, 'cash', 20)] }),
			disputeRow('d3', 'o1', { recoveries: [back(DAY, 'bank', 900)] }),
			disputeRow('d4', 'o1'),
		);
		expect(await repo.cashReceivedOn(DAY)).toEqual([
			{ orderId: 'o1', paise: 70_000, buyer: buyer({ businessId: 'b1', gstin: GSTIN }) },
			{ orderId: 'o_gone', paise: 2_000, buyer: buyer() },
		]);
		// For the order itself, every day counts.
		expect(byPaise(await repo.cashReceivedFor(['o1']))).toEqual([
			['o1', 70_000],
			['o1', 5_000],
		]);
	});

	it('counts a business’s cash receipts of the Indian day, but not one taken back', async () => {
		const receipt = (id: string, businessId: string, amountINR: number, over: Doc = {}): Doc => ({
			_id: id,
			businessId,
			side: 'receivable',
			kind: 'receipt',
			method: 'cash',
			amountINR: -amountINR,
			at: `${DAY}T06:00:00.000Z`,
			documentId: `doc_${id}`,
			documentNumber: `RC/${id}`,
			...over,
		});
		await put(
			LedgerEntryModel,
			receipt('r1', 'b1', 10_000.5),
			// Saved before the way it was paid was kept: its note begins with it.
			receipt('r2', 'b2', 20, { method: null, note: 'cash · at the counter' }),
			receipt('r3', 'b_gone', 30, { method: null, note: 'cash' }),
			// Just inside the day in India, and just outside it on each side.
			receipt('r4', 'b1', 40, { at: '2026-12-09T18:30:00.000Z' }),
			receipt('r5', 'b1', 999, { at: '2026-12-09T18:29:59.999Z' }),
			receipt('r6', 'b1', 999, { at: '2026-12-10T18:30:00.000Z' }),
			receipt('r7', 'b1', 999, { method: null, note: 'cashew order' }),
			receipt('r8', 'b1', 999, { method: 'upi' }),
			receipt('r9', 'b1', 999),
			{ ...receipt('r10', 'b1', -999), kind: 'receiptReversed', documentId: 'doc_r9' },
		);
		await put(SupplierModel, { _id: 'b1', gstin: GSTIN, pan: 'AAKFR1234M' }, { _id: 'b2' });
		const read = await transactions.withTransaction((context) => repo.cashReceivedOn(DAY, context));
		expect(read.sort((a, b) => b.paise - a.paise)).toEqual([
			{ orderId: null, paise: 1_000_050, buyer: buyer({ businessId: 'b1', gstin: GSTIN, pan: 'AAKFR1234M' }) },
			{ orderId: null, paise: 4_000, buyer: buyer({ businessId: 'b1', gstin: GSTIN, pan: 'AAKFR1234M' }) },
			{ orderId: null, paise: 3_000, buyer: buyer({ businessId: 'b_gone', pan: null }) },
			{ orderId: null, paise: 2_000, buyer: buyer({ businessId: 'b2', pan: null }) },
		]);
	});

	it('gives each order its share of a cash receipt on account, the TDS settled beside it left out', async () => {
		const share = (id: string, orderId: string, amountINR: number, receiptNumber: string, over: Doc = {}): Doc =>
			paymentRow(id, orderId, amountINR, { method: 'onAccount', receiptNumber, ...over });
		const business = (id: string) => ({ buyer: { businessId: id } });
		await put(
			OrderModel,
			orderRow('o1', business('b1')),
			orderRow('o2', business('b1')),
			orderRow('o3', business('b2')),
			orderRow('o4'),
		);
		await put(
			PaymentModel,
			paid('p1', 'o1', 50),
			share('s1', 'o1', 6_000, 'RC/1'),
			share('s2', 'o2', 4_000, 'RC/1'),
			share('s3', 'o3', 500, 'RC/2'),
			share('s4', 'o2', 900, 'RC/3'),
			share('s5', 'o4', 100, 'RC/1'),
			share('s6', 'o_gone', 100, 'RC/1'),
			share('s7', 'o1', 0, 'RC/2', { amountINR: undefined }),
			share('s8', 'o1', 700, 'RC/1', { state: 'void' }),
		);
		const row = (id: string, businessId: string, kind: string, amountINR: number, over: Doc = {}): Doc => ({
			_id: id,
			businessId,
			side: 'receivable',
			kind,
			amountINR: -amountINR,
			at: AT,
			documentId: 'doc1',
			...over,
		});
		await put(
			LedgerEntryModel,
			// ₹9,800 in cash and ₹200 of TDS settle ₹10,000 of bills.
			row('l1', 'b1', 'receipt', 9_800, { method: 'cash', documentNumber: 'RC/1' }),
			row('l2', 'b1', 'tdsDeducted', 200),
			row('l3', 'b2', 'receipt', 500, { method: 'cash', documentNumber: 'RC/2', documentId: 'doc2' }),
			row('l4', 'b1', 'receipt', 900, { method: 'upi', documentNumber: 'RC/3', documentId: 'doc3' }),
			row('l5', 'b1', 'receipt', 5, { method: 'cash', documentId: 'doc4' }),
		);
		const read = await repo.cashReceivedFor(['o1', 'o2', 'o3', 'o4', 'o_gone']);
		expect(byPaise(read)).toEqual([
			// 98 paise of each rupee settled were cash.
			['o1', 588_000],
			['o2', 392_000],
			['o3', 50_000],
			['o4', 9_800],
			['o1', 5_000],
			['o1', 0],
		]);
		expect(read.find((one) => one.orderId === 'o3')?.buyer).toEqual(buyer({ businessId: 'b2' }));
		// Only cash paid on the orders themselves, when no receipt settled them.
		expect(await repo.cashReceivedFor(['o3x'])).toEqual([]);
	});

	it('lists the cash paid out in a stretch of days, each to the person behind it', async () => {
		const answer = {
			exception: null,
			limitINR: 10_000,
			paidBeforeINR: 9_000,
			at: AT,
			by: null,
		};
		const within = { from: '2026-12-01', to: '2026-12-31' };
		await put(
			SupplierModel,
			{ _id: 's1', legalName: 'Rang Textiles', gstin: GSTIN },
			{ _id: 's2', legalName: 'Bose Properties', pan: 'ABCPB1234C' },
		);
		await put(
			PurchaseInvoiceModel,
			{ _id: 'pe1', number: 'PE/1', billNumber: 'B-7' },
			{ _id: 'pe2', number: 'PE/2' },
		);
		const payment = (id: string, purchaseEntryId: string, amountINR: number, over: Doc = {}): Doc => ({
			_id: id,
			supplierId: 's1',
			purchaseEntryId,
			amountINR,
			paidOn: DAY,
			mode: 'cash',
			reversedAt: null,
			...over,
		});
		await put(
			SupplierPaymentModel,
			payment('sp1', 'pe1', 1_000.25, { cashOverLimit: answer }),
			payment('sp2', 'pe2', 200),
			payment('sp3', 'pe_gone', 30, { supplierId: 's_gone' }),
			payment('sp4', 'pe1', 999, { reversedAt: AT }),
			payment('sp5', 'pe1', 999, { mode: 'bank_transfer' }),
			payment('sp6', 'pe1', 999, { paidOn: '2027-01-01' }),
		);
		const voucher = (id: string, against: Doc, amountINR: number, over: Doc = {}): Doc => ({
			_id: id,
			number: `PV/${id}`,
			date: DAY,
			mode: 'cash',
			amountINR,
			supplierId: 's2',
			payeeName: 'Bose Properties Pvt',
			against,
			...over,
		});
		await put(
			PaymentVoucherModel,
			// The paper of the first payment above: it is that payment, not another.
			voucher('v1', { kind: 'purchaseEntry', id: 'pe1', number: 'PE/1' }, 1_000.25, { supplierPaymentId: 'sp1' }),
			voucher('v2', { kind: 'expenseBill', id: 'eb1', number: 'EB/1', detail: 'Printing' }, 300, {
				cashOverLimit: answer,
			}),
			voucher('v3', { kind: 'selfInvoice', id: 'si1', number: 'SI/1' }, 400, { supplierId: 's_gone' }),
			voucher('v4', { kind: 'expenseBill', id: 'eb2', number: 'EB/2' }, 999, { status: 'cancelled' }),
		);
		const petty = (id: string, over: Doc = {}): Doc => ({
			_id: id,
			number: `PC/${id}`,
			boxId: 'box',
			sheetId: null,
			locationId: 'loc',
			date: DAY,
			headLedgerId: 'led',
			headName: 'Conveyance',
			amountPaise: 12_000,
			paidTo: 'Courier rider',
			paidToKey: 'courier rider',
			whatFor: 'Saree to Jadavpur',
			billMediaId: null,
			gst: null,
			voucherId: 'jv',
			refillId: null,
			createdAt: AT,
			createdBy: null,
			...over,
		});
		const gst = {
			supplierGstin: GSTIN,
			billNumber: 'Q-1',
			billDate: DAY,
			ratePercent: 5,
			taxablePaise: 11_429,
			cgstPaise: 286,
			sgstPaise: 285,
			igstPaise: 0,
		};
		await put(
			PettyExpenseModel,
			petty('1'),
			petty('2', { gst, amountPaise: 12_000, cashOverLimit: answer }),
			petty('3', { date: '2026-11-30' }),
		);
		// A worker whose record is gone, on a payslip that was never numbered.
		await put(PayrollRunModel, {
			_id: 'run',
			month: '2026-11',
			paidInCash: true,
			paidOn: DAY,
			rows: [
				{ employeeId: 'emp_gone', name: 'Bimal', netPaise: 900_000 },
				{ employeeId: 'emp1', name: 'As printed', payslipNo: 'PS/1', netPaise: 800_000 },
				{ employeeId: 'emp1', name: 'As printed', payslipNo: 'PS/2', netPaise: 0 },
			],
		});
		await put(EmployeeModel, { _id: 'emp1', name: 'Asha', pan: 'abcpa1234c' });

		const read = await repo.cashPaid(within.from, within.to);
		expect(read.map((one) => [one.kind, one.id, one.number, one.paise, one.what])).toEqual([
			['supplierBill', 'pe1', 'PV/v1', 100_025, 'PE/1 · B-7'],
			['supplierBill', 'pe2', 'PE/2', 20_000, 'PE/2'],
			['supplierBill', 'pe_gone', '', 3_000, ''],
			['paymentVoucher', 'v2', 'PV/v2', 30_000, 'EB/1 · Printing'],
			['paymentVoucher', 'v3', 'PV/v3', 40_000, 'SI/1'],
			['pettyExpense', '1', 'PC/1', 12_000, 'Conveyance · Saree to Jadavpur'],
			['pettyExpense', '2', 'PC/2', 12_000, 'Conveyance · Saree to Jadavpur'],
			['payroll', '2026-11', '', 900_000, '2026-11'],
			['payroll', '2026-11', 'PS/1', 800_000, '2026-11'],
		]);
		const RANG = { supplierId: 's1', pan: 'AAKFR1234M', name: 'Rang Textiles' };
		expect(read.map((one) => one.payee)).toEqual([
			RANG,
			RANG,
			{ supplierId: 's_gone', pan: null, name: '' },
			{ supplierId: 's2', pan: 'ABCPB1234C', name: 'Bose Properties' },
			{ supplierId: 's_gone', pan: null, name: 'Bose Properties Pvt' },
			{ supplierId: null, pan: null, name: 'Courier rider' },
			{ supplierId: null, pan: 'AAKFR1234M', name: 'Courier rider' },
			{ supplierId: null, employeeId: null, pan: null, name: 'Bimal' },
			{ supplierId: null, employeeId: 'emp1', pan: 'ABCPA1234C', name: 'Asha' },
		]);
		expect(read.map((one) => one.expenseBillId).filter(Boolean)).toEqual(['eb1']);
		expect(read.filter((one) => one.answer).map((one) => one.id)).toEqual(['pe1', 'v2', '2']);
		expect(
			await transactions.withTransaction((context) => repo.cashPaid('2026-01-01', '2026-01-31', context)),
		).toEqual([]);

		// The same petty expense twice in a day is asked about, whatever the spaces and capitals in the name.
		expect(await repo.pettySameOn(DAY, ' COURIER  rider ', 12_000)).toBe('PC/2');
		expect(await repo.pettySameOn(DAY, 'Courier rider', 12_001)).toBeNull();
		expect(await repo.pettyPaidOn(DAY, 'courier Rider')).toBe(24_000);
	});
});

import type { CarryingPaper, TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { PayrollRunModel } from '../src/models/bank.model';
import { EDocumentModel } from '../src/models/edocs.model';
import { IssuedNumberModel } from '../src/models/issued-number.model';
import { TaxInvoiceModel } from '../src/models/ledger.model';
import { DocumentIssuerModel } from '../src/models/locations.model';
import { OrderModel } from '../src/models/order.model';
import { LedgerEntryModel, PaymentModel, ShipmentModel } from '../src/models/orders-build.model';
import { PurchaseOrderModel, PurchaseReturnModel } from '../src/models/purchasing.model';
import { CreditNoteModel, DebitNoteModel, RefundVoucherModel } from '../src/models/returns.model';
import { PaymentVoucherModel, SelfInvoiceModel } from '../src/models/self-invoices.model';
import { StockTransferModel } from '../src/models/transfer.model';
import { MongoDetailPapers } from '../src/repositories/detail-papers.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * The papers that carry a name, an address or a number ("When a detail changes", approved 31 Dec 2026) against the real
 * replica set: whose they are, which nobody has received yet, which e-invoices are fresh, and what isn't issued.
 */
const P = runPrefix('papers');
const id = (name: string) => `${P}${name}`;
/** Days no other suite's rows are dated, so the company's own papers can be counted beside theirs. */
const DAY = '2099-03-10';
const AT = `${DAY}T05:00:00.000Z`;
const HERE = id('loc_hat');
const AWAY = id('loc_sil');
const BUYER = id('biz');
const MAKER = id('maker');

const MODELS = [
	IssuedNumberModel,
	PurchaseOrderModel,
	PayrollRunModel,
	TaxInvoiceModel,
	CreditNoteModel,
	DebitNoteModel,
	RefundVoucherModel,
	SelfInvoiceModel,
	PaymentVoucherModel,
	PurchaseReturnModel,
	StockTransferModel,
	ShipmentModel,
	OrderModel,
	PaymentModel,
	LedgerEntryModel,
	EDocumentModel,
	DocumentIssuerModel,
];

describe.skipIf(!hasMongoEnv())('the papers that carry a detail (integration, rs0)', () => {
	const papers = new MongoDetailPapers();
	const wipe = () =>
		Promise.all(
			MODELS.map((model) => (model as typeof OrderModel).collection.deleteMany({ _id: { $regex: P } } as never)),
		);
	const put = (model: Parameters<typeof insertRaw>[0], name: string, more: object) =>
		insertRaw(model, { _id: id(name), number: id(name), ...more });
	const numbers = (found: CarryingPaper[]) => found.map((paper) => paper.number.replace(P, ''));
	const all = (of: Parameters<MongoDetailPapers['list']>[0], without: string[] = []) =>
		papers.list(of, { skip: 0, limit: 100, without });
	const places = { kind: 'places', ids: [HERE], unplaced: false } as const;
	const party = (who: string) => ({ kind: 'party', id: who }) as const;

	beforeAll(async () => {
		await connectMongo();
		await wipe();
		const order = (name: string, more: object) =>
			put(OrderModel, name, {
				orderNumber: id(name),
				status: 'delivered',
				createdAt: AT,
				totalINR: 5250,
				...more,
			});
		const made = { date: DAY, locationId: HERE, createdAt: AT };
		await Promise.all([
			order('ord', { shipsFromLocationId: HERE, buyer: { businessId: BUYER } }),
			// Open: one without an invoice, one whose only invoice was cancelled, and one already billed.
			order('open', {
				status: 'placed',
				shipsFromLocationId: HERE,
				buyer: { businessId: BUYER },
			}),
			order('again', { status: 'packed', shipsFromLocationId: AWAY, buyer: { businessId: BUYER } }),
			order('billed', { status: 'packed', shipsFromLocationId: AWAY, buyer: { businessId: BUYER } }),
			put(TaxInvoiceModel, 'i1', { ...made, gstin: P, orderId: id('ord'), status: 'issued' }),
			put(TaxInvoiceModel, 'i2', {
				...made,
				date: '2099-03-08',
				gstin: P,
				locationId: AWAY,
				orderId: id('billed'),
				status: 'issued',
			}),
			put(TaxInvoiceModel, 'i3', {
				...made,
				date: '2099-03-07',
				gstin: P,
				locationId: null,
				orderId: id('again'),
				status: 'cancelled',
			}),
			put(CreditNoteModel, 'cn', { ...made, orderId: id('ord'), status: 'issued' }),
			put(CreditNoteModel, 'ccn', { ...made, orderId: id('ord'), status: 'issued', commercial: true }),
			put(CreditNoteModel, 'draft', { ...made, number: null, orderId: id('ord'), status: 'draft' }),
			put(DebitNoteModel, 'dn', { ...made, orderId: id('ord') }),
			put(RefundVoucherModel, 'rv', { ...made, orderId: id('ord') }),
			put(SelfInvoiceModel, 'si', { ...made, supplierId: MAKER }),
			put(SelfInvoiceModel, 'si0', { ...made, number: null, supplierId: MAKER }),
			put(PaymentVoucherModel, 'pv', { ...made, supplierId: MAKER }),
			put(PurchaseReturnModel, 'prn', { ...made, supplierId: MAKER, sentAt: AT, status: 'sent' }),
			put(PurchaseReturnModel, 'prn0', {
				...made,
				number: null,
				supplierId: MAKER,
				status: 'draft',
				totalINR: 900,
			}),
			put(PurchaseOrderModel, 'po', {
				createdAt: AT,
				supplierId: MAKER,
				deliverToLocationId: HERE,
				status: 'sent',
				sentAt: AT,
				orderedValueINR: 84_000,
			}),
			put(PurchaseOrderModel, 'po0', {
				createdAt: '2099-03-09T20:00:00.000Z',
				supplierId: MAKER,
				deliverToLocationId: HERE,
				status: 'draft',
				orderedValueINR: 1200,
			}),
			// Left on the 10th in India, asked for earlier; the second keeps no moment at which it left.
			put(StockTransferModel, 'st', {
				fromLocationId: AWAY,
				toLocationId: HERE,
				challanNumber: id('dc'),
				timeline: [
					{ status: 'requested', at: '2099-03-01T05:00:00.000Z' },
					{ status: 'in_transit', at: '2099-03-09T19:00:00.000Z' },
				],
				updatedAt: '2099-03-12T05:00:00.000Z',
			}),
			put(StockTransferModel, 'bt', {
				fromLocationId: HERE,
				toLocationId: AWAY,
				branchInvoice: { number: id('bi') },
				updatedAt: AT,
			}),
			put(StockTransferModel, 'asked', { fromLocationId: HERE, toLocationId: AWAY, updatedAt: AT }),
			put(ShipmentModel, 'shp', {
				orderId: id('ord'),
				challans: [
					{ id: id('ch1'), number: id('ch1'), date: DAY, locationId: HERE },
					{ id: id('ch2'), number: id('ch2'), date: DAY, locationId: AWAY },
				],
			}),
			put(PaymentModel, 'pay', { orderId: id('ord'), receiptNumber: id('rc'), recordedAt: AT }),
			put(PaymentModel, 'pay0', { orderId: id('ord'), receiptNumber: null, recordedAt: AT }),
			put(LedgerEntryModel, 'le', {
				businessId: BUYER,
				side: 'receivable',
				kind: 'receipt',
				documentNumber: id('ar'),
				documentId: id('acc'),
				at: AT,
			}),
			put(PayrollRunModel, 'run', {
				month: '2099-02',
				status: 'paid',
				paidOn: DAY,
				rows: [
					{ employeeId: id('emp'), payslipNo: id('ps1'), locationId: HERE },
					{ employeeId: id('emp2'), payslipNo: id('ps2'), locationId: AWAY },
					{ employeeId: id('emp3'), payslipNo: null, locationId: HERE },
				],
			}),
			put(PayrollRunModel, 'run0', {
				month: '2099-03',
				status: 'draft',
				createdAt: AT,
				rows: [{ employeeId: id('emp'), payslipNo: null, locationId: HERE }],
			}),
		]);
		let count = 0;
		const register = (name: string, series: string, kind: string | null, holder = name, more: object = {}) =>
			put(IssuedNumberModel, `reg_${name}`, {
				number: id(name),
				series,
				scope: P,
				year: '2098-99',
				count: (count += 1),
				day: DAY,
				issuedAt: AT,
				holder: kind && { kind, id: id(holder) },
				...more,
			});
		await Promise.all([
			register('i1', 'taxInvoice', 'taxInvoice'),
			register('ccn', 'commercialCreditNote', 'creditNote'),
			register('prn', 'purchaseReturnNote', 'purchaseReturn'),
			register('sale', 'taxInvoice', 'fixedAsset'),
			// From before records were kept: no holder, and no day but the moment it was issued.
			register('old', 'taxInvoice', null, 'old', { day: null, issuedAt: '2099-03-09T20:00:00.000Z' }),
			register('tr', 'stockTransfer', 'stockTransfer'),
			// Records without a page of their own, each found by what the register names.
			register('dn', 'debitNote', 'debitNote'),
			register('rc', 'receipt', 'payment', 'pay'),
			register('ch1', 'deliveryChallan', 'parcelChallan'),
			register('ar', 'moneyReceipt', 'businessReceipt', 'acc'),
			register('dc', 'deliveryChallan', 'transfer', 'st'),
			// Its payment is gone, and a kind nobody has a page for.
			register('lost', 'receipt', 'payment'),
			register('odd', 'debitNote', 'disputeRecovery'),
			insertRaw(DocumentIssuerModel, { _id: `creditNote:${id('ccn')}`, issuer: {} }),
			insertRaw(DocumentIssuerModel, { _id: `taxInvoice:${id('i2')}`, issuer: {} }),
			put(EDocumentModel, 'e1', { kind: 'eInvoice', status: 'active', documentId: id('i1'), ackDate: AT }),
			put(EDocumentModel, 'e2', { kind: 'eInvoice', status: 'active', documentId: id('cn'), ackDate: AT }),
			put(EDocumentModel, 'w2', { kind: 'eWayBill', status: 'active', documentId: id('cn') }),
			put(EDocumentModel, 'e3', {
				kind: 'eInvoice',
				status: 'active',
				documentId: id('dn'),
				ackDate: '2099-03-08T05:00:00.000Z',
			}),
			put(EDocumentModel, 'e4', { kind: 'eInvoice', status: 'cancelled', documentId: id('rv'), ackDate: AT }),
		]);
	}, 120_000);
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	}, 120_000);

	it('reads the company’s from the register of numbers, its sent orders and its payslips', async () => {
		const company = { kind: 'company' } as const;
		const all = await papers.list(company, { skip: 0, limit: 500, without: [] });
		const mine = all.filter((paper) => paper.number.startsWith(P));
		// A transfer's own number is on no paper but its challan; a draft order is no paper yet.
		expect(numbers(mine).sort()).toEqual(
			[
				'ar',
				'ccn',
				'ch1',
				'dc',
				'dn',
				'i1',
				'lost',
				'odd',
				'old',
				'po',
				'prn',
				'ps1',
				'ps2',
				'rc',
				'sale',
			].sort(),
		);
		const named = Object.fromEntries(mine.map((paper) => [paper.number.replace(P, ''), paper]));
		expect(named['i1']).toMatchObject({
			key: `taxInvoice:${id('i1')}`,
			paper: 'taxInvoice',
			day: DAY,
		});
		// The page each number opens: its own, its order's, or the business's account.
		const pages = Object.entries(named).map(([name, { opens }]) => [name, opens && [opens.page, opens.id]]);
		expect(Object.fromEntries(pages)).toEqual({
			i1: ['taxInvoice', id('i1')],
			ccn: ['creditNote', id('ccn')],
			prn: ['purchaseReturn', id('prn')],
			sale: ['fixedAsset', id('sale')],
			dn: ['order', id('ord')],
			rc: ['order', id('ord')],
			ch1: ['order', id('ord')],
			ar: ['business', BUYER],
			dc: ['stockTransfer', id('st')],
			po: ['purchaseOrder', id('po')],
			ps1: ['payslip', `2099-02:${id('emp')}`],
			ps2: ['payslip', `2099-02:${id('emp2')}`],
			lost: null,
			odd: null,
			old: null,
		});
		// Kept under the credit note's name, listed as what it is.
		expect(named['ccn']).toMatchObject({ key: `creditNote:${id('ccn')}`, paper: 'commercialNote' });
		expect(named['ps1']).toMatchObject({ key: `payslip:2099-02:${id('emp')}`, paper: 'payslip', day: DAY });
		// 20:00 in London is the next day in India.
		expect(named['old']).toMatchObject({ key: null, record: null, day: DAY });
		for (const name of ['prn', 'sale', 'po']) expect(named[name]?.key).toBeNull();

		expect(await papers.carried(company, '2099-03-10')).toBe(true);
		expect(await papers.carried(company, '2099-03-11')).toBe(false);
		const { issued, since } = await papers.count(company, '2099-01-01');
		// The papers of other tests are the company's too: what is counted is what is listed.
		expect(since).toBe(all.filter(({ day }) => day >= '2099-01-01').length);
		expect(since).toBeGreaterThanOrEqual(15);
		expect(issued).toBe(all.length);
		expect(await papers.openCount(company)).toBeGreaterThanOrEqual(6);
	});

	it('reads a location’s: every paper that prints it, and those without one where it is the default', async () => {
		const here = ['i1', 'cn', 'ccn', 'dn', 'rv', 'si', 'pv', 'prn', 'dc', 'bi', 'ch1', 'rc', 'po', 'ps1'];
		const found = await all(places);
		expect(numbers(found).sort()).toEqual([...here].sort());
		const named = Object.fromEntries(found.map((paper) => [paper.number.replace(P, ''), paper]));
		// The challan is dated when the goods left; both of a transfer's papers go out with them.
		const transfer = (name: string) => ({ page: 'stockTransfer', id: id(name) });
		expect(named['dc']).toMatchObject({ key: null, paper: 'deliveryChallan', day: DAY, opens: transfer('st') });
		expect(named['bi']).toMatchObject({ key: null, paper: 'taxInvoice', day: DAY, opens: transfer('bt') });
		const order = { page: 'order', id: id('ord') };
		expect(named['ch1']).toMatchObject({ key: `deliveryChallan:${id('ch1')}`, opens: order });
		expect(named['rc']).toMatchObject({ key: `receipt:${id('pay')}`, opens: order });
		expect(named['cn']).toMatchObject({ paper: 'creditNote', opens: { page: 'creditNote', id: id('cn') } });
		expect(named['dn']).toMatchObject({ paper: 'debitNote', key: `debitNote:${id('dn')}`, opens: order });
		for (const [name, page] of Object.entries({ rv: 'refundVoucher', si: 'selfInvoice', pv: 'paymentVoucher' }))
			expect(named[name]?.opens).toEqual({ page, id: id(name) });
		expect(named['ccn']).toMatchObject({ paper: 'commercialNote', key: `creditNote:${id('ccn')}` });
		expect(numbers(await all({ ...places, unplaced: true }, [id('cn')]))).toEqual(
			expect.arrayContaining(['i3', 'i1']),
		);
		expect(numbers(await all(places, [id('i1')]))).not.toContain('i1');
		expect(await papers.count(places, DAY)).toEqual({ issued: 14, since: 14 });
		expect(await papers.count(places, null)).toEqual({ issued: 14, since: 0 });
		// The order to send, the order draft, the return draft, the credit note draft and the self-invoice draft.
		expect(await papers.openCount(places)).toBe(5);
		expect(await papers.openCount({ ...places, unplaced: true })).toBeGreaterThanOrEqual(5);
	});

	it('reads a business’s papers through its orders and its account, and a supplier’s from its own', async () => {
		const found = await all(party(BUYER));
		expect(numbers(found).sort()).toEqual(
			['ar', 'ccn', 'ch1', 'ch2', 'cn', 'dn', 'i1', 'i2', 'i3', 'rc', 'rv'].sort(),
		);
		expect(found.find((paper) => paper.number === id('i2'))).toMatchObject({
			opens: { page: 'taxInvoice', id: id('i2') },
		});
		expect(found.find((paper) => paper.number === id('ar'))).toMatchObject({
			key: `receipt:${id('acc')}`,
			opens: { page: 'business', id: BUYER },
		});
		expect(numbers(await all(party(MAKER))).sort()).toEqual(['po', 'prn', 'pv', 'si']);
		expect(await papers.carried(party(id('nobody')), null)).toBe(false);

		const bought = await papers.openWork(BUYER);
		expect(bought.sent).toEqual([]);
		expect(bought.work.map((row) => row.id.replace(P, '')).sort()).toEqual(['again', 'open']);
		const supplied = await papers.openWork(MAKER);
		expect(supplied.work).toEqual([
			{ id: id('po0'), kind: 'purchaseOrder', number: id('po0'), day: DAY, amountINR: 1200 },
			{ id: id('prn0'), kind: 'purchaseReturn', number: null, day: DAY, amountINR: 900 },
		]);
		// The step that saves the change reads the very same list.
		await new MongoTransactionManager().withTransaction(async (context) => {
			expect(await papers.openWork(MAKER, context)).toEqual(supplied);
			expect(await papers.openWork(BUYER, context)).toEqual(bought);
		});
		expect(supplied.sent).toMatchObject([{ id: id('po'), amountINR: 84_000 }]);
	});

	it('reads an employee’s payslips, and the months still being prepared', async () => {
		const employee = { kind: 'employee', id: id('emp') } as const;
		expect(numbers(await all(employee))).toEqual(['ps1']);
		expect(await papers.openCount(employee)).toBe(1);
	});

	it('tells the ones nobody has received from those printed, sent with goods or registered', async () => {
		const free = async (of: Parameters<MongoDetailPapers['list']>[0]) =>
			numbers(await papers.notHandedOut(of, 100)).sort();
		// Printed: the commercial note. Registered: the invoice, the credit note and the debit note.
		expect(await free(places)).toEqual(['ch1', 'ps1', 'pv', 'rc', 'rv', 'si']);
		expect(await papers.notHandedOut(places, 2)).toHaveLength(2);
		const keys = [`paymentVoucher:${id('pv')}`, `creditNote:${id('ccn')}`];
		const inStep = await new MongoTransactionManager().withTransaction((context) =>
			papers.notHandedOut(places, 2, { keys, context }),
		);
		expect(numbers(inStep)).toEqual(['pv']);
		// Put right by a slip, it still hasn't been printed.
		await papers.putRight([`paymentVoucher:${id('pv')}`]);
		expect(await free(places)).toContain('pv');
		// Of several collections the newest few, in the order they have outside a step.
		const some = ['ch1', 'rv', 'si'].map(id);
		const asked = (await papers.notHandedOut(places, 100)).filter(({ number }) => some.includes(number));
		const two = await new MongoTransactionManager().withTransaction((context) =>
			papers.notHandedOut(places, 2, { keys: asked.map(({ key }) => key as string), context }),
		);
		// A step only asks which papers they are, not what opens them.
		expect(two).toEqual(asked.slice(0, 2).map((paper) => ({ ...paper, opens: null })));
	});

	it('finds the e-invoices acknowledged since a moment that still stand without an e-way bill', async () => {
		const fresh = await papers.freshEInvoices(places, '2099-03-09T05:00:00.000Z');
		expect(fresh).toEqual([expect.objectContaining({ number: id('i1'), ackDate: AT })]);
		expect(await papers.freshEInvoices(places, '2099-03-11T05:00:00.000Z')).toEqual([]);
	});

	it('gives a step the open work in the same order, also drafts of one day without a number', async () => {
		const weaver = id('weaver');
		const draft = { createdAt: AT, supplierId: weaver, status: 'draft', totalINR: 100, orderedValueINR: 100 };
		await put(PurchaseReturnModel, 'r2', { ...draft, number: null });
		await put(PurchaseReturnModel, 'r1', { ...draft, number: null });
		// An order and a return may carry one number and one id.
		await put(PurchaseReturnModel, 'two', draft);
		await put(PurchaseOrderModel, 'two', draft);
		const ids = async (context?: TransactionContext) =>
			(await papers.openWork(weaver, context)).work.map((row) => row.id.replace(P, ''));
		expect(await ids()).toEqual(['two', 'two', 'r1', 'r2']);
		const inStep = await new MongoTransactionManager().withTransaction((context) => ids(context));
		expect(inStep).toEqual(['two', 'two', 'r1', 'r2']);
		expect(await papers.count(party(id('nobody')), null)).toEqual({ issued: 0, since: 0 });
	});
});

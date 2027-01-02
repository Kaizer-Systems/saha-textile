import type {
	ExpenseBill,
	PartyOpening,
	PaymentVoucher,
	PurchaseEntry,
	PurchaseReturn,
	SelfInvoice,
	SupplierPayment,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	BOOKS_AUDIT_PREFIXES,
	type AuditLike,
	type SupplierBooks,
	accountDues,
	ageingBuckets,
	auditCategories,
	billOwedAsAt,
	auditDetail,
	isBooksAudit,
	rowsStillDue,
	supplierRowsAsAt as supplierRowsWithPapers,
} from '../src/reports/books-reports';

/** Each row's day and amount; the paper it is of is asserted on its own below. */
const supplierRowsAsAt = (...args: Parameters<typeof supplierRowsWithPapers>) =>
	supplierRowsWithPapers(...args).map(({ dueOn, amountPaise }) => ({ dueOn, amountPaise }));

/** Outstanding with ageing (accounts brief U5) and the audit report's chips (U8). */

describe('what an account owes as at a day (V-12)', () => {
	it('settles the oldest dues first with everything taken off, and owes nothing when in credit', () => {
		expect(
			accountDues([
				{ dueOn: '2026-03-27', amountPaise: 8_480_000 },
				{ dueOn: '2025-06-07', amountPaise: 2_960_000 },
				{ dueOn: '2025-06-01', amountPaise: -2_000_000 },
				{ dueOn: '2025-06-10', amountPaise: -855_000 },
				{ dueOn: '2025-06-20', amountPaise: -105_000 },
				{ dueOn: '2025-12-20', amountPaise: 105_000 },
				{ dueOn: '2025-12-22', amountPaise: -105_000 },
			]),
		).toEqual([{ dueOn: '2026-03-27', duePaise: 8_480_000 }]);
		// Part of the oldest still owed; nothing taken off a later one.
		expect(
			accountDues([
				{ dueOn: '2026-02-01', amountPaise: 500 },
				{ dueOn: '2026-01-01', amountPaise: 1_000 },
				{ dueOn: '2026-01-15', amountPaise: -400 },
			]),
		).toEqual([
			{ dueOn: '2026-01-01', duePaise: 600 },
			{ dueOn: '2026-02-01', duePaise: 500 },
		]);
		expect(
			accountDues([
				{ dueOn: '2026-01-01', amountPaise: 1_000 },
				{ dueOn: '2026-01-02', amountPaise: -1_500 },
			]),
		).toEqual([]);
	});

	it('leaves on a bill what was not yet paid or credited by the day, counting reversals and money given back by then', () => {
		const bill = { totalPaise: 118_000 };
		const payments = [
			{ paidOn: '2026-11-12', amountPaise: 50_000, reversedOn: null },
			{ paidOn: '2026-11-05', amountPaise: 20_000, reversedOn: '2026-11-06' },
		];
		const notes = [
			{
				sentOn: '2026-11-15',
				totalPaise: 10_000,
				givenBack: [{ on: '2026-11-20', amountPaise: 2_000 }],
			},
			{ sentOn: null, totalPaise: 99_900, givenBack: [] },
		];
		expect(billOwedAsAt(bill, payments, notes, '2026-11-28')).toBe(60_000);
		expect(billOwedAsAt(bill, payments, notes, '2026-11-16')).toBe(58_000);
		expect(billOwedAsAt(bill, payments, notes, '2026-11-11')).toBe(118_000);
		expect(billOwedAsAt(bill, payments, notes, '2026-11-05')).toBe(98_000);
	});
});

describe('what a supplier was owed as at a day, every document the Suppliers ledger carried (V-12, review P5)', () => {
	const entry = (over: Partial<PurchaseEntry>) =>
		({
			id: 'pe_1',
			status: 'posted',
			goodsReceivedOn: '2026-03-10',
			dueOn: '2026-04-09',
			voidedAt: null,
			totals: { taxableINR: 1_000, cgstINR: 25, sgstINR: 25, igstINR: 0, totalINR: 1_050 },
			...over,
		}) as PurchaseEntry;
	const bill = (over: Partial<ExpenseBill>) =>
		({
			id: 'eb_1',
			number: 'EB/25-26/000001',
			status: 'posted',
			billDate: '2026-03-05',
			dueOn: '2026-03-20',
			totalINR: 11_800,
			cancelledAt: null,
			...over,
		}) as ExpenseBill;
	const selfInvoice = (over: Partial<SelfInvoice>) =>
		({
			id: 'si_1',
			number: 'SI/25-26/000001',
			status: 'issued',
			date: '2026-03-15',
			taxableINR: 2_000,
			taxINR: 360,
			cancelledAt: null,
			expenseBillId: null,
			...over,
		}) as SelfInvoice;
	const voucher = (over: Partial<PaymentVoucher> & Pick<PaymentVoucher, 'against'>) =>
		({ id: 'pv_1', date: '2026-03-25', amountINR: 1_000, tdsINR: 0, cancelledAt: null, ...over }) as PaymentVoucher;
	const books = (over: Partial<SupplierBooks>): SupplierBooks => ({
		entries: [],
		payments: [],
		returns: [],
		expenseBills: [],
		selfInvoices: [],
		vouchers: [],
		openings: [],
		accountRows: [],
		...over,
	});

	it('holds a purchase entry from the day its goods came until the day it was voided, less payments and debit notes', () => {
		const held = books({
			entries: [
				entry({}),
				// Billed before the 31st but received after it: not in the ledger that day.
				entry({ id: 'pe_2', goodsReceivedOn: '2026-04-02', dueOn: '2026-05-02' }),
				// Voided in April: owed on 31 March.
				entry({ id: 'pe_3', status: 'void', voidedAt: '2026-04-05T06:00:00.000Z', dueOn: '2026-03-01' }),
				// Voided in March, or voided with no time kept: never owed on the 31st.
				entry({ id: 'pe_4', status: 'void', voidedAt: '2026-03-20T06:00:00.000Z' }),
				entry({ id: 'pe_5', status: 'void', voidedAt: null }),
				entry({ id: 'pe_6', status: 'draft' }),
			],
			payments: [
				{ purchaseEntryId: 'pe_1', paidOn: '2026-03-20', amountINR: 400, tdsINR: 10, reversedAt: null },
				{
					purchaseEntryId: 'pe_1',
					paidOn: '2026-03-21',
					amountINR: 100,
					tdsINR: 0,
					reversedAt: '2026-03-22T05:00:00.000Z',
				},
			] as SupplierPayment[],
			returns: [
				{
					purchaseEntryId: 'pe_1',
					status: 'sent',
					sentAt: '2026-03-25T05:00:00.000Z',
					totalINR: 105,
					settlements: [
						{ how: 'refund', date: '2026-03-28', amountINR: 5 },
						{ how: 'credit_note', date: '2026-03-28', amountINR: 100 },
					],
				},
				{ purchaseEntryId: 'pe_1', status: 'draft', sentAt: null, totalINR: 999, settlements: [] },
			] as unknown as PurchaseReturn[],
		});
		expect(supplierRowsAsAt(held, '2026-03-31')).toEqual([
			{ dueOn: '2026-04-09', amountPaise: 105_000 - 41_000 - 10_500 + 500 },
			{ dueOn: '2026-03-01', amountPaise: 105_000 },
		]);
		expect(supplierRowsAsAt(held, '2026-04-30').map((r) => r.dueOn)).toEqual(['2026-04-09', '2026-05-02']);
	});

	it('takes a cancelled debit note off a bill only before the day it was cancelled (B7-ED5)', () => {
		const sent = { purchaseEntryId: 'pe_1', sentAt: '2026-03-25T05:00:00.000Z', totalINR: 105, settlements: [] };
		const held = books({
			entries: [entry({})],
			returns: [
				{ ...sent, status: 'cancelled', cancellation: { on: '2026-04-02' } },
				// Cancelled with no day kept (never so today): taken off nowhere.
				{ ...sent, status: 'cancelled', totalINR: 7 },
			] as unknown as PurchaseReturn[],
		});
		expect(supplierRowsAsAt(held, '2026-03-31')).toEqual([{ dueOn: '2026-04-09', amountPaise: 105_000 - 10_500 }]);
		expect(supplierRowsAsAt(held, '2026-04-02')).toEqual([{ dueOn: '2026-04-09', amountPaise: 105_000 }]);
	});

	it('holds an expense bill until it was cancelled, less its vouchers (TDS and the rate abroad), credit notes and advances set against it', () => {
		const held = books({
			expenseBills: [
				bill({
					creditNotes: [
						{ date: '2026-03-28', totalINR: 1_180 },
						{ date: '2026-04-03', totalINR: 590 },
					],
					setOffs: [{ date: '2026-03-06', amountINR: 500, journalVoucherId: 'jv_1' }],
				} as Partial<ExpenseBill>),
				// No due day kept (saved before it): due on its bill day.
				bill({ id: 'eb_2', dueOn: null, billDate: '2026-02-01', totalINR: 300 }),
				bill({ id: 'eb_3', cancelledAt: '2026-04-02T05:00:00.000Z', totalINR: 700 }),
				bill({ id: 'eb_4', cancelledAt: '2026-03-30T05:00:00.000Z' }),
				bill({ id: 'eb_5', number: null, status: 'draft' }),
				bill({ id: 'eb_6', billDate: '2026-04-01' }),
			],
			vouchers: [
				voucher({
					against: { kind: 'expenseBill', id: 'eb_1', number: 'x', detail: '' },
					amountINR: 2_000,
					tdsINR: 200,
				}),
				// Paid abroad: the bill is settled at its own rate (rupees paid plus the exchange difference).
				voucher({
					id: 'pv_2',
					against: { kind: 'expenseBill', id: 'eb_1', number: 'x', detail: '' },
					amountINR: 980,
					exchangeINR: 20,
				}),
				// Cancelled on 30 March: owed again by the 31st.
				voucher({
					id: 'pv_3',
					against: { kind: 'expenseBill', id: 'eb_1', number: 'x', detail: '' },
					cancelledAt: '2026-03-30T05:00:00.000Z',
				}),
				voucher({ id: 'pv_4', against: { kind: 'purchaseEntry', id: 'eb_1', number: 'x', detail: '' } }),
			],
		});
		expect(supplierRowsAsAt(held, '2026-03-31')).toEqual([
			{ dueOn: '2026-03-20', amountPaise: 1_180_000 - 220_000 - 100_000 - 118_000 - 50_000 },
			{ dueOn: '2026-02-01', amountPaise: 30_000 },
			{ dueOn: '2026-03-20', amountPaise: 70_000 },
		]);
		// Before the voucher was cancelled it settled the bill too.
		expect(supplierRowsAsAt(held, '2026-03-29')[0]).toEqual({
			dueOn: '2026-03-20',
			amountPaise: 1_180_000 - 220_000 - 100_000 - 100_000 - 118_000 - 50_000,
		});
	});

	it('holds a self-invoice at its taxable value until it was cancelled, less its vouchers; one made by a bill from abroad is the bill’s', () => {
		const held = books({
			selfInvoices: [
				selfInvoice({}),
				selfInvoice({ id: 'si_2', cancelledAt: '2026-04-10T05:00:00.000Z', taxableINR: 400 }),
				selfInvoice({ id: 'si_3', cancelledAt: '2026-03-20T05:00:00.000Z' }),
				selfInvoice({ id: 'si_4', expenseBillId: 'eb_9' }),
				selfInvoice({ id: 'si_5', number: null, status: 'draft', date: null }),
				selfInvoice({ id: 'si_6', date: null }),
			],
			vouchers: [
				voucher({
					against: { kind: 'selfInvoice', id: 'si_1', number: 'x', detail: '' },
					amountINR: 900,
					tdsINR: 100,
				}),
			],
		});
		expect(supplierRowsAsAt(held, '2026-03-31')).toEqual([
			{ dueOn: '2026-03-15', amountPaise: 100_000 },
			{ dueOn: '2026-03-15', amountPaise: 40_000 },
		]);
	});

	it('holds a bill from before the books from the day before they start, less its vouchers and set-offs of the day', () => {
		const opening = {
			id: 'open_1',
			side: 'payable',
			kind: 'bill',
			status: 'standing',
			date: '2026-02-10',
			dueOn: '2026-02-25',
			bookedOn: '2026-03-31',
			amountINR: 472,
			businessSetOffs: [{ date: '2026-04-20', amountINR: 100 }],
		} as unknown as PartyOpening;
		const held = books({
			openings: [
				opening,
				{ ...opening, id: 'open_2', dueOn: null, amountINR: 30, businessSetOffs: undefined },
				{ ...opening, id: 'open_3', status: 'undone' },
				{ ...opening, id: 'open_4', kind: 'advance' },
				{ ...opening, id: 'open_5', side: 'receivable' },
			] as PartyOpening[],
			vouchers: [
				{
					against: { kind: 'openingBill', id: 'open_1' },
					date: '2026-04-10',
					amountINR: 200,
					tdsINR: 0,
					status: 'paid',
				},
			] as unknown as PaymentVoucher[],
		});
		expect(supplierRowsAsAt(held, '2026-03-30')).toEqual([]);
		expect(supplierRowsAsAt(held, '2026-04-10')).toEqual([
			{ dueOn: '2026-02-25', amountPaise: 27_200 },
			{ dueOn: '2026-02-10', amountPaise: 3_000 },
		]);
		expect(supplierRowsAsAt(held, '2026-04-20')[0]).toEqual({ dueOn: '2026-02-25', amountPaise: 17_200 });
	});

	it('says which paper each row is of, and the day its goods or service were taken; a set-off on the account is none', () => {
		const held = books({
			entries: [entry({ number: 'PE/1', billNumber: 'NW/1' })],
			expenseBills: [bill({ billNumber: 'EL/9' })],
			selfInvoices: [selfInvoice({ supplierBillNumber: 'RENT/3' }), selfInvoice({ id: 'si_2' })],
			openings: [
				{
					id: 'open_1',
					side: 'payable',
					kind: 'bill',
					status: 'standing',
					number: 'OLD/7',
					date: '2026-02-10',
					dueOn: '2026-02-25',
					bookedOn: '2026-03-31',
					amountINR: 500,
				} as SupplierBooks['openings'][number],
			],
			accountRows: [{ at: '2026-03-01T06:30:00.000Z', amountINR: -1_600 }],
		});
		const rows = supplierRowsWithPapers(held, '2026-03-31');
		expect(rows.map(({ paper }) => paper)).toEqual([
			{
				kind: 'purchaseEntry',
				id: 'pe_1',
				number: 'PE/1',
				billNumber: 'NW/1',
				acceptedOn: '2026-03-10',
				totalINR: 1_050,
			},
			{
				kind: 'expenseBill',
				id: 'eb_1',
				number: 'EB/25-26/000001',
				billNumber: 'EL/9',
				acceptedOn: '2026-03-05',
				totalINR: 11_800,
			},
			{
				kind: 'selfInvoice',
				id: 'si_1',
				number: 'SI/25-26/000001',
				billNumber: 'RENT/3',
				acceptedOn: '2026-03-15',
				totalINR: 2_000,
			},
			{
				kind: 'selfInvoice',
				id: 'si_2',
				number: 'SI/25-26/000001',
				billNumber: '',
				acceptedOn: '2026-03-15',
				totalINR: 2_000,
			},
			{
				kind: 'openingBill',
				id: 'open_1',
				number: 'OLD/7',
				billNumber: 'OLD/7',
				acceptedOn: '2026-02-10',
				totalINR: 500,
			},
			undefined,
		]);
		// ₹1,600 set off on the account clears the oldest, ₹500 from before, and ₹1,100 of the self-invoices of 15 March.
		expect(rowsStillDue(rows).map(({ row, duePaise }) => [row.paper?.id, duePaise])).toEqual([
			['si_1', 90_000],
			['si_2', 200_000],
			['eb_1', 1_180_000],
			['pe_1', 105_000],
		]);
	});

	it('takes the business account’s set-offs and their reversals by their day, and they settle the oldest dues first', () => {
		const held = books({
			expenseBills: [
				bill({ billDate: '2026-01-05', dueOn: '2026-01-20', totalINR: 1_000 }),
				bill({ id: 'eb_2' }),
			],
			accountRows: [
				{ at: '2026-03-01T06:30:00.000Z', amountINR: -1_500 },
				{ at: '2026-03-10T06:30:00.000Z', amountINR: 200 },
				{ at: '2026-04-01T06:30:00.000Z', amountINR: -9_000 },
			],
		});
		const rows = supplierRowsAsAt(held, '2026-03-31');
		expect(rows).toEqual([
			{ dueOn: '2026-01-20', amountPaise: 100_000 },
			{ dueOn: '2026-03-20', amountPaise: 1_180_000 },
			{ dueOn: '2026-03-01', amountPaise: -150_000 },
			{ dueOn: '2026-03-10', amountPaise: 20_000 },
		]);
		// The set-off clears January's bill and the reversed part, then takes the rest off March's bill.
		expect(accountDues(rows)).toEqual([{ dueOn: '2026-03-20', duePaise: 1_180_000 - 30_000 }]);
	});
});

describe('outstanding by age', () => {
	it('sorts what is owed by days past its due day: not due, 1–30, 31–60, 61–90, over 90, each edge in its bucket', () => {
		const asAt = '2026-11-30';
		expect(
			ageingBuckets(
				[
					{ dueOn: '2026-12-15', duePaise: 1_000 },
					{ dueOn: '2026-11-30', duePaise: 500 },
					{ dueOn: '2026-11-29', duePaise: 200 },
					{ dueOn: '2026-10-31', duePaise: 300 },
					{ dueOn: '2026-10-30', duePaise: 400 },
					{ dueOn: '2026-10-01', duePaise: 100 },
					{ dueOn: '2026-09-30', duePaise: 700 },
					{ dueOn: '2026-09-01', duePaise: 50 },
					{ dueOn: '2026-08-31', duePaise: 900 },
				],
				asAt,
			),
		).toEqual({ notDue: 1_500, days1to30: 500, days31to60: 500, days61to90: 750, over90: 900, total: 4_150 });
	});

	it('counts days across a year’s end and a leap February', () => {
		expect(
			ageingBuckets(
				[
					{ dueOn: '2028-02-01', duePaise: 10 },
					{ dueOn: '2027-12-02', duePaise: 20 },
					{ dueOn: '2027-12-01', duePaise: 40 },
				],
				'2028-03-01',
			),
		).toEqual({ notDue: 0, days1to30: 10, days31to60: 0, days61to90: 20, over90: 40, total: 70 });
	});

	it('leaves out what is settled or paid ahead', () => {
		expect(
			ageingBuckets(
				[
					{ dueOn: '2026-01-01', duePaise: 0 },
					{ dueOn: '2026-01-01', duePaise: -5_000 },
				],
				'2026-11-30',
			),
		).toEqual({ notDue: 0, days1to30: 0, days31to60: 0, days61to90: 0, over90: 0, total: 0 });
	});
});

describe('which changes are the books’', () => {
	it('names the areas of the books', () => {
		expect(BOOKS_AUDIT_PREFIXES).toEqual([
			'accounts.',
			'accounts_template.',
			'bank.',
			'business.setoff',
			'cash.',
			'counter.',
			'creditNote.',
			'debitNote.',
			'document.lock.',
			'edocs.',
			'gst.',
			'order.courier_day_off',
			'order.delivered_on',
			'order.shipped_',
			'paymentVoucher.',
			'purchase.',
			'refundVoucher.',
			'returns.',
			'selfInvoice.',
			'settlement.',
			'stock.',
			'transfer.',
		]);
	});

	it('takes an action by the start of its name, never an area that only begins the same', () => {
		expect(isBooksAudit({ action: 'purchase.entry.void' })).toBe(true);
		expect(isBooksAudit({ action: 'document.lock.unlock' })).toBe(true);
		expect(isBooksAudit({ action: 'business.setoff_reversed' })).toBe(true);
		expect(isBooksAudit({ action: 'business.standing' })).toBe(false);
		// Of an order only the days its parcels left and came.
		expect(isBooksAudit({ action: 'order.shipped_before_invoice' })).toBe(true);
		expect(isBooksAudit({ action: 'order.cancel' })).toBe(false);
		expect(isBooksAudit({ action: 'purchases.export' })).toBe(false);
		expect(isBooksAudit({ action: 'accounts' })).toBe(false);
		expect(isBooksAudit({ action: 'document.print' })).toBe(false);
	});
});

describe('what one change of the books was', () => {
	const detail = (metadata: Record<string, unknown>, diffs: AuditLike['diffs'] = []) =>
		auditDetail({ diffs, metadata });

	it('says what was changed, from what to what, and why', () => {
		expect(
			detail({ reason: 'Typo', number: 'JV/1' }, [
				{ field: 'narration', before: 'Rent', after: 'Rent for May' },
				{ field: 'holder' },
			]),
		).toBe('narration: Rent → Rent for May; holder: — → — · Typo');
		expect(detail({ reason: 7, number: 'JV/1', date: '2026-05-05' })).toBe('');
	});

	it('names a parcel, its day, and the invoice made after it left with its GST', () => {
		expect(
			detail({
				parcel: 'ST-1/P1',
				date: '2026-05-05',
				invoices: 'INV/7 (2026-05-07)',
				taxINR: 95.2,
				keyedLate: 3,
			}),
		).toBe('ST-1/P1 · 2026-05-05 · INV/7 (2026-05-07) · GST ₹95.20');
		expect(detail({ parcel: 'ST-1/P1', deliveredOn: '2026-05-06', why: 'before_event' })).toBe(
			'ST-1/P1 · 2026-05-06',
		);
	});
});

describe('the audit report’s chips', () => {
	const entry = (action: string, over: Partial<AuditLike> = {}): AuditLike => ({
		actorUserId: 'adm_accountant',
		action,
		createdAt: '2026-11-24T05:00:00.000Z',
		diffs: [],
		metadata: {},
		...over,
	});
	/** The levels Settings › Date rules starts with. */
	const LEVELS = { delivery: 2, money: 7, stock: 7, supplierBills: 30, journals: 7 };
	const chips = (e: AuditLike) => auditCategories(e, new Set(['adm_owner']), LEVELS);

	it('calls a cancel, a void or a reversal cancelled', () => {
		expect(chips(entry('purchase.order.cancel'))).toEqual(['cancelled']);
		expect(chips(entry('purchase.entry.void'))).toEqual(['cancelled']);
		expect(chips(entry('stock.adjustment.reverse'))).toEqual(['cancelled']);
	});

	it('calls an unlock, or a period lock made looser, an unlock', () => {
		expect(chips(entry('document.lock.unlock'))).toEqual(['unlocks']);
		const lock = (before: unknown, after: unknown) =>
			chips(entry('accounts.period.lock', { diffs: [{ field: 'state', before, after }] }));
		expect(lock('locked', 'closed_for_staff')).toEqual(['unlocks']);
		expect(lock('closed_for_staff', 'open')).toEqual(['unlocks']);
		expect(lock('locked', 'open')).toEqual(['unlocks']);
		// An unknown state counts as open.
		expect(lock('closed_for_staff', 'reopened')).toEqual(['unlocks']);
		expect(lock('open', 'locked')).toEqual([]);
		expect(lock('closed_for_staff', 'closed_for_staff')).toEqual([]);
		expect(lock(undefined, 'open')).toEqual([]);
		expect(chips(entry('accounts.period.lock'))).toEqual([]);
		expect(
			chips(
				entry('accounts.period.lock', {
					diffs: [
						{ field: 'note', before: 'a', after: 'b' },
						{ field: 'state', before: 'locked', after: 'open' },
					],
				}),
			),
		).toEqual(['unlocks']);
		// Only the period lock's own action reads its states.
		expect(
			chips(entry('accounts.period.close', { diffs: [{ field: 'state', before: 'locked', after: 'open' }] })),
		).toEqual([]);
	});

	it('calls a take-over a take-over', () => {
		expect(chips(entry('accounts.voucher.take_over'))).toEqual(['takeovers']);
	});

	it('calls an update, an edit or a save an edit, only at the end of the action', () => {
		expect(chips(entry('purchase.entry.update'))).toEqual(['edits']);
		expect(chips(entry('accounts.voucher.edit'))).toEqual(['edits']);
		expect(chips(entry('bank.layout.save'))).toEqual(['edits']);
		expect(chips(entry('accounts_template.edit'))).toEqual(['edits']);
		expect(chips(entry('accounts.update_rules.post'))).toEqual([]);
		expect(chips(entry('accounts.voucher.saved'))).toEqual([]);
	});

	it('calls an entry backdated when it says so, or is dated before the day it was made', () => {
		expect(chips(entry('accounts.voucher.post', { metadata: { backdated: true } }))).toEqual(['backdated']);
		expect(chips(entry('accounts.voucher.post', { metadata: { date: '2026-11-20' } }))).toEqual(['backdated']);
		expect(chips(entry('accounts.voucher.post', { metadata: { date: '2026-11-24' } }))).toEqual([]);
		expect(chips(entry('accounts.voucher.post', { metadata: { date: '2026-11-25' } }))).toEqual([]);
		expect(chips(entry('accounts.voucher.post', { metadata: { backdated: 'true', date: 20_261_120 } }))).toEqual(
			[],
		);
	});

	it('calls a day with a level backdated only when it was keyed later than that, as the list of late entries does', () => {
		const late = (lateKind: string, keyedLate: number, action = 'accounts.voucher.post') =>
			chips(entry(action, { metadata: { date: '2026-11-01', keyedLate, lateKind } }));
		expect([late('money', 7), late('money', 8)]).toEqual([[], ['backdated']]);
		expect([late('supplierBills', 30), late('supplierBills', 31)]).toEqual([[], ['backdated']]);
		// A parcel that left before its invoice is one whatever the level.
		expect(late('delivery', 1, 'order.shipped_before_invoice')).toEqual(['backdated']);
		expect(late('delivery', 1, 'order.shipped_on')).toEqual([]);
	});

	it('calls anything a super admin did a super admin action, never an entry without a person', () => {
		expect(chips(entry('accounts.voucher.post', { actorUserId: 'adm_owner' }))).toEqual(['superAdmin']);
		expect(chips(entry('accounts.voucher.post', { actorUserId: null }))).toEqual([]);
		expect(
			auditCategories(entry('accounts.voucher.post', { actorUserId: 'adm_owner' }), new Set(), LEVELS),
		).toEqual([]);
	});

	it('puts an entry under every chip it fits, and under none when it fits none', () => {
		expect(
			chips(entry('purchase.entry.void', { actorUserId: 'adm_owner', metadata: { date: '2026-10-31' } })),
		).toEqual(['cancelled', 'backdated', 'superAdmin']);
		expect(chips(entry('accounts.unlock.take_over.save'))).toEqual(['unlocks', 'takeovers', 'edits']);
		expect(chips(entry('accounts.voucher.post'))).toEqual([]);
	});

	it('reads the day an entry was made in India, where the books keep their days', () => {
		// 20:00 UTC on 24 November is 01:30 on 25 November in India: a voucher dated the 24th is backdated.
		const lateNight = { createdAt: '2026-11-24T20:00:00.000Z', metadata: { date: '2026-11-24' } };
		expect(chips(entry('accounts.voucher.post', lateNight))).toEqual(['backdated']);
		// 18:00 UTC is 23:30 the same day in India: not backdated.
		expect(
			chips(
				entry('accounts.voucher.post', {
					createdAt: '2026-11-24T18:00:00.000Z',
					metadata: { date: '2026-11-24' },
				}),
			),
		).toEqual([]);
	});
});

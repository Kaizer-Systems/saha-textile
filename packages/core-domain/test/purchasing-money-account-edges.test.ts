import type { PurchaseEntry, PurchaseReturn, SupplierPayment } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { describeUnits, roundPaise, roundUnitCost } from '../src/purchasing/money';
import {
	entryOutstanding,
	payablePapers,
	returnsCredit,
	supplierOwedINR,
	supplierStatement,
} from '../src/purchasing/supplier-account';

describe('purchase money helpers: the remaining cases', () => {
	it('rounds negative paise and unit costs away from zero', () => {
		expect(roundPaise(-12.5)).toBe(-13);
		expect(roundPaise(12.5)).toBe(13);
		expect(roundUnitCost(-1.23456)).toBe(-1.2346);
		expect(roundUnitCost(1.23456)).toBe(1.2346);
	});

	it('describes pieces, metres, both, and nothing at all', () => {
		expect(describeUnits([])).toBe('0 pieces');
		expect(describeUnits([{ units: 1, soldBy: 'piece' }])).toBe('1 piece');
		expect(describeUnits([{ units: 25, soldBy: 'metre' }])).toBe('2.5 m');
		expect(
			describeUnits([
				{ units: 3, soldBy: 'piece' },
				{ units: 25, soldBy: 'metre' },
			]),
		).toBe('3 pieces and 2.5 m');
	});
});

const entry = (over: Partial<PurchaseEntry> = {}) =>
	({
		id: 'pe1',
		number: null,
		billNumber: 'B-7',
		billDate: '2026-11-01',
		status: 'posted',
		totals: { totalINR: 1000 },
		paidINR: 0,
		...over,
	}) as unknown as PurchaseEntry;
const ret = (over: Partial<PurchaseReturn> = {}) =>
	({
		id: 'pr1',
		number: null,
		status: 'sent',
		sentAt: '2026-11-03T10:00:00Z',
		totalINR: 200,
		purchaseEntryNumber: null,
		...over,
	}) as unknown as PurchaseReturn;
const payment = (over: Partial<SupplierPayment> = {}) =>
	({
		purchaseEntryId: 'pe1',
		paidOn: '2026-11-05',
		reference: null,
		mode: 'bank',
		amountINR: 300,
		...over,
	}) as unknown as SupplierPayment;

describe('supplier account: the remaining cases', () => {
	it('owes a bill without credits, and counts returns without settlements', () => {
		expect(entryOutstanding({ totals: { totalINR: 1000 }, paidINR: 250 } as never)).toBe(750);
		expect(returnsCredit([ret({ status: 'draft' }), ret()])).toBe(200);
		// B7-ED5: a cancelled return takes nothing off.
		expect(returnsCredit([ret({ status: 'cancelled' }), ret()])).toBe(200);
		expect(
			returnsCredit([
				ret({ settlements: [{ how: 'credit_note', amountINR: 200, date: '2026-11-04' }] } as never),
			]),
		).toBe(200);
	});

	it('lists void bills with and without a reason, and skips drafts', () => {
		const rows = supplierStatement({
			entries: [
				entry({ status: 'draft' } as never),
				entry({
					id: 'pe2',
					number: 'PE-2',
					status: 'void',
					voidedAt: '2026-11-02T09:00:00Z',
					voidReason: 'Duplicate',
				} as never),
				entry({ id: 'pe3', status: 'void', voidedAt: '2026-11-02T09:00:00Z' } as never),
				entry({ id: 'pe4', status: 'void' } as never),
			],
			payments: [],
			returns: [],
		});
		expect(rows.map((row) => [row.kind, row.documentNumber, row.details])).toEqual([
			['bill', 'PE-2', 'Bill B-7'],
			['bill', 'B-7', 'Bill B-7'],
			['bill', 'B-7', 'Bill B-7'],
			['credit_note', 'PE-2', 'Voided: Duplicate'],
			['credit_note', 'B-7', 'Voided:'],
		]);
	});

	it('lists a cancelled debit note on the day it was sent and gives its total back on the day of the undo (B7-ED5)', () => {
		const rows = supplierStatement({
			entries: [],
			payments: [],
			returns: [
				ret({
					number: 'DN/26-27/000001',
					status: 'cancelled',
					cancellation: { on: '2026-11-06', reason: 'The pickup never came.' },
				} as never),
				// Cancelled with no record kept (never so today): its debit note alone.
				ret({ id: 'pr2', status: 'cancelled' }),
				// No number kept (never so today): the rows carry none.
				ret({ id: 'pr3', status: 'cancelled', cancellation: { on: '2026-11-07', reason: 'Twice.' } } as never),
			],
		});
		expect(
			rows.map((row) => [
				row.date,
				row.kind,
				row.documentNumber,
				row.details,
				row.billINR,
				row.paidOrCreditedINR,
			]),
		).toEqual([
			['2026-11-03', 'debit_note', 'DN/26-27/000001', '', 0, 200],
			['2026-11-03', 'debit_note', '', '', 0, 200],
			['2026-11-03', 'debit_note', '', '', 0, 200],
			['2026-11-06', 'debit_note_cancelled', 'DN/26-27/000001', 'The pickup never came.', 200, 0],
			['2026-11-07', 'debit_note_cancelled', '', 'Twice.', 200, 0],
		]);
	});

	it('lists returns with every kind of settlement, numbered or not, and skips unsent ones', () => {
		const rows = supplierStatement({
			entries: [],
			payments: [],
			returns: [
				ret({ id: 'draft', status: 'draft' }),
				ret({ id: 'unsent', sentAt: null } as never),
				ret({
					number: 'DN-1',
					purchaseEntryNumber: 'PE-9',
					settlements: [
						{ how: 'refund', amountINR: 50, date: '2026-11-04', reference: 'UTR1' },
						{ how: 'written_off', amountINR: 10, date: '2026-11-04' },
						{ how: 'credit_note', amountINR: 100, date: '2026-11-04', reference: 'CN-7' },
						{ how: 'credit_note', amountINR: 20, date: '2026-11-04' },
						{ how: 'adjusted', amountINR: 20, date: '2026-11-04', reference: 'B-12' },
						{ how: 'adjusted', amountINR: 0, date: '2026-11-04' },
					],
				} as never),
				ret({ id: 'pr2' }),
			],
		});
		expect(rows.map((row) => [row.kind, row.documentNumber, row.details])).toEqual([
			['debit_note', 'DN-1', 'Against PE-9'],
			['debit_note', '', ''],
			['refund_received', 'DN-1', 'UTR1'],
			['claim_written_off', 'DN-1', ''],
			['credit_note', 'DN-1', 'Their credit note CN-7'],
			['credit_note', 'DN-1', 'Their credit note'],
			['credit_note', 'DN-1', 'Taken off a later bill B-12'],
			['credit_note', 'DN-1', 'Taken off a later bill'],
		]);
	});

	it('lists payments, and a reversed one twice, with or without a reference and reason', () => {
		const rows = supplierStatement({
			entries: [],
			returns: [],
			payments: [
				payment({ reference: 'UTR9', reversedAt: '2026-11-06T10:00:00Z', reverseReason: 'Bounced' } as never),
				payment({ reversedAt: '2026-11-07T10:00:00Z' } as never),
			],
		});
		expect(rows.map((row) => [row.kind, row.documentNumber, row.details])).toEqual([
			['payment', 'UTR9', 'bank'],
			['payment', '', 'bank'],
			['payment_reversed', 'UTR9', 'Bounced'],
			['payment_reversed', '', ''],
		]);
	});
});

describe('what a supplier is owed, one sum', () => {
	const books = {
		entries: [
			// ₹1,000 of goods, 250 paid: 750. A second one paid in full, then 200 of it sent back: they owe us 200.
			entry({ id: 'pe1', number: 'PE-1', status: 'posted', dueOn: '2026-12-01', paidINR: 250 } as never),
			entry({ id: 'pe2', status: 'posted', dueOn: '2026-12-01', paidINR: 1000, creditedINR: 200 } as never),
			entry({ id: 'pe3', status: 'draft' } as never),
		],
		expenseBills: [
			{ id: 'eb1', status: 'posted', billDate: '2026-11-04', dueOn: null, totalINR: 1_180, paidINR: 180 },
			{ id: 'eb2', status: 'posted', billDate: '2026-11-04', dueOn: '2026-12-04', totalINR: 590, paidINR: 590 },
			{ id: 'eb3', status: 'cancelled', billDate: '2026-11-04', totalINR: 10, paidINR: 0 },
		] as never,
		selfInvoices: [
			// Rent of ₹60,000 under reverse charge, 10,000 paid. Its 10,800 of GST is ours to pay, not theirs.
			{ id: 'si1', status: 'issued', date: '2026-11-21', taxableINR: 60_000, taxINR: 10_800, paidINR: 10_000 },
			{ id: 'si2', status: 'issued', date: '2026-11-21', taxableINR: 500, paidINR: 0, expenseBillId: 'eb1' },
			{ id: 'si3', status: 'draft', date: null, taxableINR: 700, paidINR: 0 },
			{ id: 'si4', status: 'issued', date: '2026-11-22', taxableINR: 5, paidINR: 5, supplierBillNumber: 'R/9' },
		] as never,
		openings: [],
	};

	it('counts each kind of paper once, at what is left on it, one overpaid as a minus', () => {
		const papers = payablePapers(books);
		expect(papers.map((paper) => [paper.kind, paper.id, paper.billNumber, paper.dueOn, paper.leftINR])).toEqual([
			['purchaseEntry', 'pe1', 'B-7', '2026-12-01', 750],
			['purchaseEntry', 'pe2', 'B-7', '2026-12-01', -200],
			['expenseBill', 'eb1', undefined, '2026-11-04', 1_000],
			['expenseBill', 'eb2', undefined, '2026-12-04', 0],
			['selfInvoice', 'si1', '', '2026-11-21', 50_000],
			['selfInvoice', 'si4', 'R/9', '2026-11-22', 0],
		]);
		// 750 − 200 + 1,000 + 50,000 = 51,550; a set-off of 250 kept only on their account leaves 51,300.
		expect([supplierOwedINR(papers), supplierOwedINR(papers, -250), supplierOwedINR([])]).toEqual([
			51_550, 51_300, 0,
		]);
		expect(supplierOwedINR([{ leftINR: 0.1 }, { leftINR: 0.2 }])).toBe(0.3);
	});

	it('shows a set-off kept only on their account, and its undoing, on the statement', () => {
		const row = { documentId: 'jv_1', documentNumber: 'JV/9', note: 'Agreed', at: '2026-11-10T20:00:00.000Z' };
		const rows = supplierStatement({
			entries: [],
			payments: [],
			returns: [],
			accountRows: [
				{ ...row, amountINR: -250 },
				{ ...row, amountINR: 250, documentNumber: null, note: null, at: '2026-11-12T06:00:00.000Z' },
			] as never,
		});
		// 1:30 at night on the 11th in India.
		expect(rows.map((r) => [r.date, r.kind, r.documentNumber, r.details, r.balanceINR])).toEqual([
			['2026-11-11', 'business_set_off', 'JV/9', 'Agreed', -250],
			['2026-11-12', 'business_set_off_undone', '', '', 0],
		]);
	});
});

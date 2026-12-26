import type { BookPart, PeriodLock } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	bookPartOf,
	gstFiledFor,
	lateDocumentPlan,
	lockChangeRefusal,
	periodStateOf,
	type FiledGstMonth,
} from '../src/ledger/ledger-rules';
import { VOUCHER_SOURCES } from '../src/ledger/voucher-sources';

/**
 * The truth table of the books' locks (audit A-15, A-05, A-14, A-21, A-22; owner's rules of 23 Dec 2026): which part of
 * the books each source belongs to, what a filed return shuts, where a late document's voucher and its input tax go,
 * and who may take a month out of `locked`.
 */

const ledger = (id: string, role: string) => ({ id, systemKey: null, roles: [role] });
const LEDGERS = new Map(
	[
		ledger('led_bank', 'none'),
		ledger('led_creditors', 'creditors_control'),
		ledger('led_expense', 'none'),
		ledger('led_in_c', 'input_cgst'),
		ledger('led_in_s', 'input_sgst'),
		ledger('led_out_i', 'output_igst'),
		ledger('led_sales', 'sales'),
		ledger('led_rcm', 'rcm_payable'),
		ledger('led_advances', 'customer_advances'),
	].map((row) => [row.id, row]),
);
const line = (ledgerId: string, gstRegistrationId: string | null = 'reg_wb') => ({ ledgerId, gstRegistrationId });
const BILL = [line('led_expense'), line('led_in_c'), line('led_in_s'), line('led_creditors')];
const RECEIPT = [line('led_bank'), line('led_advances')];
const INVOICE = [line('led_creditors'), line('led_sales'), line('led_out_i')];
const RCM_BILL = [line('led_expense'), line('led_in_c'), line('led_rcm'), line('led_creditors')];

const filed = (month: string, parts: BookPart[], gstRegistrationId = 'reg_wb'): FiledGstMonth => ({
	gstRegistrationId,
	month,
	parts,
});
const lock = (month: string, part: BookPart, state: PeriodLock['state'], reopenedOn: string | null = null) =>
	({ month, part, state, reason: '', by: null, at: null, reopenedOn }) satisfies PeriodLock;

describe('the part of the books a source belongs to (one table, no name patterns)', () => {
	it.each([
		['giftCard', 'money'],
		['giftCardLapse', 'money'],
		['orderPayment', 'money'],
		['businessReceipt', 'money'],
		['refundVoucher', 'money'],
		['creditNoteRefund', 'money'],
		['payroll', 'payroll'],
		['statutoryPayment', 'payroll'],
		['expenseBill', 'purchases'],
		['expenseBillCreditNote', 'purchases'],
		['selfInvoice', 'purchases'],
		['purchaseItcReversal', 'purchases'],
		['taxInvoice', 'sales'],
		['creditNote', 'sales'],
		['stockTransfer', 'stock'],
		['gstSetOff', 'journal'],
	] as const)('%s is %s whatever kind its voucher has', (source, part) => {
		expect(bookPartOf('document', [], source)).toBe(part);
		expect(bookPartOf('journal', ['bank'], source)).toBe(part);
	});

	it('a voucher typed by hand goes by its kind and its ledgers', () => {
		expect(bookPartOf('journal', ['bank'])).toBe('journal');
		expect(bookPartOf('receipt', ['bank', 'other'])).toBe('bank');
		expect(bookPartOf('payment', ['cash', 'other'])).toBe('cash');
		expect(bookPartOf('document', [], 'a source retired since')).toBe('journal');
	});

	it('every source says how it is undone', () => {
		for (const rule of Object.values(VOUCHER_SOURCES)) expect(['document', 'by_hand']).toContain(rule.undo);
	});

	it('NB-01: every document source says which way, and a plain book entry says none', () => {
		for (const [source, rule] of Object.entries(VOUCHER_SOURCES)) {
			if (rule.undo === 'document') expect(['undo', 'next_document', 'owed'], source).toContain(rule.way);
			else expect(rule.way, source).toBeUndefined();
		}
		// What is never undone, and what still waits for its undo.
		const of = (way: string) =>
			Object.entries(VOUCHER_SOURCES)
				.filter(([, rule]) => rule.way === way)
				.map(([source]) => source)
				.sort();
		expect(of('next_document')).toEqual([
			'creditNoteCancel',
			'creditNoteInputTaxCancel',
			'debitNote',
			'debitNoteInputTax',
			'payrollPay',
			'refundVoucher',
			'taxInvoice',
		]);
		expect(of('owed')).toEqual(['gstLapsedCredit']);
		// A-31: a receipt and an order payment change only through "Cheque bounced" and "Receipt entered wrongly".
		expect(
			[VOUCHER_SOURCES.orderPayment, VOUCHER_SOURCES.businessReceipt].map((rule) => [rule.undo, rule.way]),
		).toEqual([
			['document', 'undo'],
			['document', 'undo'],
		]);
	});
});

describe('what a filed return shuts: the vouchers that carry its GST lines', () => {
	const gstr1 = [filed('2026-04', ['sales'])];
	const both = [filed('2026-04', ['sales', 'purchases'])];
	it.each([
		['a receipt with no GST, GSTR-1 and 3B filed', RECEIPT, both, 'businessReceipt', false],
		['an expense bill with input tax, only GSTR-1 filed', BILL, gstr1, 'expenseBill', false],
		['an expense bill with input tax, 3B filed', BILL, both, 'expenseBill', true],
		['a payroll journal that carries input tax, 3B filed', BILL, both, 'payroll', true],
		['an invoice, GSTR-1 filed', INVOICE, gstr1, 'taxInvoice', true],
		['the set-off itself, 3B filed', BILL, both, 'gstSetOff', false],
		['a year’s closing entries on the sales ledger, GSTR-1 filed', INVOICE, gstr1, 'yearClose', false],
		['a bill of another registration', BILL.map((l) => line(l.ledgerId, 'reg_mh')), both, 'expenseBill', false],
		['a line with no stamp', BILL.map((l) => line(l.ledgerId, null)), both, 'expenseBill', false],
		// RR-06: a bank charge with GST is a bank entry, and its input tax is shut by the filed 3B all the same; so
		// an Edit, which posts the old version's reversal and the new version through this check, is refused there.
		['a bank line’s charge with input tax, 3B filed', [line('led_bank'), ...BILL], both, 'bankLine', true],
		['a hand journal with input tax, 3B filed', BILL, both, undefined, true],
		[
			'a bank line’s charge with input tax, only GSTR-1 filed',
			[line('led_bank'), ...BILL],
			gstr1,
			'bankLine',
			false,
		],
		['a bank line with no GST, 3B filed', RECEIPT, both, 'bankLine', false],
	] as const)('%s', (_name, lines, filings, source, shut) => {
		expect(gstFiledFor(lines, LEDGERS, '2026-04', filings, source)).toBe(shut);
	});
});

describe('the late-document rule', () => {
	const plan = (over: {
		lines?: readonly { ledgerId: string; gstRegistrationId: string | null }[];
		part?: BookPart;
		locks?: PeriodLock[];
		filedGst?: FiledGstMonth[];
		mayPostWhenClosed?: boolean;
		today?: string;
		sourceType?: string;
		alongside?: BookPart;
	}) =>
		lateDocumentPlan({
			day: '2026-04-25',
			today: over.today ?? '2026-06-10',
			part: over.part ?? 'purchases',
			lines: over.lines ?? BILL,
			ledgers: LEDGERS,
			locks: over.locks ?? [],
			filedGst: over.filedGst ?? [],
			mayPostWhenClosed: over.mayPostWhenClosed ?? false,
			sourceType: over.sourceType ?? 'expenseBill',
			alongside: over.alongside ?? null,
		});

	it('a voucher that must carry the same day as another one waits for a month that takes both', () => {
		const sale = { lines: INVOICE, part: 'sales', sourceType: 'taxInvoice', alongside: 'stock' } as const;
		expect(plan(sale)).toEqual({ postOn: '2026-04-25', moved: false, claimMonth: null });
		// April's stock is shut and its sales are open: the sale goes with the pieces found for it.
		const locks = [lock('2026-04', 'stock', 'locked'), lock('2026-05', 'stock', 'closed_for_staff')];
		expect(plan({ ...sale, locks })).toEqual({ postOn: '2026-06-01', moved: true, claimMonth: null });
		expect(plan({ ...sale, locks, mayPostWhenClosed: true })?.postOn).toBe('2026-05-01');
		// Without another voucher beside it, the stock's locks are none of a sale's business.
		expect(plan({ ...sale, alongside: undefined, locks })?.postOn).toBe('2026-04-25');
	});

	it('an open month with no return filed keeps the true day', () => {
		expect(plan({})).toEqual({ postOn: '2026-04-25', moved: false, claimMonth: null });
	});

	it('books open, 3B filed: the true day is kept and the input tax waits for the first unfiled return', () => {
		expect(plan({ filedGst: [filed('2026-04', ['sales', 'purchases'])] })).toEqual({
			postOn: '2026-04-25',
			moved: false,
			claimMonth: '2026-05',
		});
		// May is filed too: June claims it.
		expect(
			plan({ filedGst: [filed('2026-04', ['sales', 'purchases']), filed('2026-05', ['sales', 'purchases'])] }),
		).toEqual({ postOn: '2026-04-25', moved: false, claimMonth: '2026-06' });
	});

	it('the claim never lands in a month whose purchases are shut', () => {
		expect(
			plan({
				filedGst: [filed('2026-04', ['sales', 'purchases'])],
				locks: [lock('2026-05', 'purchases', 'locked')],
			}),
		).toEqual({ postOn: '2026-04-25', moved: false, claimMonth: '2026-06' });
	});

	it('output tax or reverse-charge tax in a filed month can’t wait on a ledger: the voucher moves', () => {
		expect(
			plan({ lines: INVOICE, part: 'sales', sourceType: 'taxInvoice', filedGst: [filed('2026-04', ['sales'])] }),
		).toEqual({ postOn: '2026-05-01', moved: true, claimMonth: null });
		expect(plan({ lines: RCM_BILL, filedGst: [filed('2026-04', ['sales', 'purchases'])] })).toEqual({
			postOn: '2026-05-01',
			moved: true,
			claimMonth: null,
		});
	});

	it('a locked books month sends the whole voucher to the first open day', () => {
		expect(plan({ locks: [lock('2026-04', 'purchases', 'locked')] })).toEqual({
			postOn: '2026-05-01',
			moved: true,
			claimMonth: null,
		});
		expect(
			plan({ locks: [lock('2026-04', 'purchases', 'locked'), lock('2026-05', 'purchases', 'locked')] }),
		).toEqual({ postOn: '2026-06-01', moved: true, claimMonth: null });
	});

	it('money with no GST in a filed month keeps its bank day; its own month lock still moves it', () => {
		const money = { lines: RECEIPT, part: 'money' as const, sourceType: 'orderPayment' };
		expect(plan({ ...money, filedGst: [filed('2026-04', ['sales', 'purchases'])] })).toEqual({
			postOn: '2026-04-25',
			moved: false,
			claimMonth: null,
		});
		expect(plan({ ...money, locks: [lock('2026-04', 'money', 'locked')] })).toEqual({
			postOn: '2026-05-01',
			moved: true,
			claimMonth: null,
		});
		// Locking sales no longer shuts money.
		expect(plan({ ...money, locks: [lock('2026-04', 'sales', 'locked')] })?.moved).toBe(false);
	});

	it('each to its own first open month: a filed return never carries the goods of a locked month with their tax', () => {
		// Goods of 25 April; April's books locked, May's open but its GSTR-3B filed, keyed on 10 June.
		const locks = [lock('2026-04', 'purchases', 'locked')];
		const april = filed('2026-04', ['sales', 'purchases']);
		const may = filed('2026-05', ['sales', 'purchases']);
		expect(plan({ locks, filedGst: [april, may] })).toEqual({
			postOn: '2026-05-01',
			moved: true,
			claimMonth: '2026-06',
		});
		// May locked too: both go to June, in one voucher.
		expect(plan({ locks: [...locks, lock('2026-05', 'purchases', 'locked')], filedGst: [april, may] })).toEqual({
			postOn: '2026-06-01',
			moved: true,
			claimMonth: null,
		});
		// Another registration's return holds nothing back.
		expect(plan({ locks, filedGst: [filed('2026-05', ['sales', 'purchases'], 'reg_mh')] })).toEqual({
			postOn: '2026-05-01',
			moved: true,
			claimMonth: null,
		});
		// Reverse-charge tax can't wait on a ledger: the whole of it goes to the month whose return is not filed.
		expect(plan({ lines: RCM_BILL, locks, filedGst: [april, may] })).toEqual({
			postOn: '2026-06-01',
			moved: true,
			claimMonth: null,
		});
	});

	it('with no month left whose return can take the input tax, there is no plan', () => {
		const parts: BookPart[] = ['sales', 'purchases'];
		const filedGst = [filed('2026-04', parts), filed('2026-05', parts), filed('2026-06', parts)];
		expect(plan({ filedGst })).toBeNull();
		expect(plan({ filedGst, locks: [lock('2026-04', 'purchases', 'locked')] })).toBeNull();
	});

	it('an entry dated ahead of today keeps its day', () => {
		expect(plan({ today: '2026-03-20' })).toEqual({ postOn: '2026-04-25', moved: false, claimMonth: null });
	});

	it('closed for staff takes a document from someone who may post there, and moves anyone else’s', () => {
		const locks = [lock('2026-04', 'purchases', 'closed_for_staff')];
		expect(plan({ locks, mayPostWhenClosed: true })).toEqual({
			postOn: '2026-04-25',
			moved: false,
			claimMonth: null,
		});
		expect(plan({ locks })).toEqual({ postOn: '2026-05-01', moved: true, claimMonth: null });
	});

	it('with no month up to today’s to go to, there is no plan (the posting is refused)', () => {
		expect(plan({ today: '2026-04-30', locks: [lock('2026-04', 'purchases', 'locked')] })).toBeNull();
	});
});

describe('month locks: who may take a month out of locked, and when it locks itself again', () => {
	const ask = (over: Partial<Parameters<typeof lockChangeRefusal>[0]>) =>
		lockChangeRefusal({
			from: 'locked',
			to: 'closed_for_staff',
			part: 'purchases',
			month: '2026-04',
			administrator: false,
			filedGst: [],
			...over,
		});

	it.each([
		['a lock holder stepping locked down to closed for staff', {}, 'reopen_super_admin_only'],
		['a lock holder opening a locked month', { to: 'open' as const }, 'reopen_super_admin_only'],
		[
			'a lock holder opening a closed month',
			{ from: 'closed_for_staff' as const, to: 'open' as const },
			'reopen_super_admin_only',
		],
		['the Administrator stepping it down', { administrator: true }, null],
		['a lock holder locking an open month', { from: 'open' as const, to: 'locked' as const }, null],
		['a lock holder closing an open month for staff', { from: 'open' as const }, null],
		[
			'the Administrator reopening a GST-filed month',
			{ administrator: true, to: 'open' as const, filedGst: [filed('2026-04', ['sales', 'purchases'])] },
			'reopen_gst_filed',
		],
		[
			'the Administrator reopening the stock part of a GST-filed month',
			{ administrator: true, part: 'stock' as const, filedGst: [filed('2026-04', ['sales', 'purchases'])] },
			null,
		],
		// C-10: a month of a closed year loosens only once the year is reopened; of a finalised year, never.
		[
			'the Administrator stepping down a month of a closed year',
			{ administrator: true, year: 'closed' as const },
			'year_closed_reopen_year_first',
		],
		[
			'the Administrator opening a month of a finalised year',
			{ administrator: true, to: 'open' as const, year: 'finalised' as const },
			'year_finalised',
		],
		[
			'the Administrator stepping down a month of a reopened year',
			{ administrator: true, year: 'open' as const },
			null,
		],
		[
			'a lock holder stepping down a month of a reopened year',
			{ year: 'open' as const },
			'reopen_super_admin_only',
		],
		[
			'locking a month of a closed year again',
			{ from: 'open' as const, to: 'locked' as const, year: 'closed' as const },
			null,
		],
		[
			'a finalised year, GST filed too: the year is named first',
			{ administrator: true, year: 'finalised' as const, filedGst: [filed('2026-04', ['sales', 'purchases'])] },
			'year_finalised',
		],
	])('%s', (_name, over, refusal) => {
		expect(ask(over)).toBe(refusal);
	});

	it('a reopened month holds its state through the day it was reopened and is locked again from the next day', () => {
		const locks = [lock('2026-04', 'purchases', 'open', '2026-06-10')];
		expect(periodStateOf(locks, '2026-04', 'purchases', '2026-06-10')).toBe('open');
		expect(periodStateOf(locks, '2026-04', 'purchases', '2026-06-11')).toBe('locked');
		expect(
			periodStateOf([lock('2026-04', 'purchases', 'closed_for_staff')], '2026-04', 'purchases', '2030-01-01'),
		).toBe('closed_for_staff');
		expect(periodStateOf([], '2026-04', 'purchases', '2026-06-11')).toBe('open');
	});
});

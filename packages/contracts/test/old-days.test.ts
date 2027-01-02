import { describe, expect, it } from 'vitest';

import {
	ExpenseBill,
	ExpenseBillWrite,
	GstReturnFiling,
	GstReturnFilingWrite,
	JournalVoucher,
	JournalVoucherWrite,
	OldDayKind,
	OldDaySignOffWrite,
	SavedDate,
	TdsChallan,
	TdsChallanWrite,
} from '../src/index';

/**
 * A day there isn't, saved before it was refused, is read as it was saved, so its entry can be opened and undone
 * ("Days to put right"); no write takes one.
 */

const AT = '2026-12-01T06:00:00.000Z';
const line = { ledgerId: 'led_1', locationId: 'loc_1', debitPaise: 100, creditPaise: 0 };
const lines = [line, { ...line, debitPaise: 0, creditPaise: 100 }];
const voucher = { kind: 'journal', date: '2026-06-31', lines };
const bill = {
	supplierId: 'sup_1',
	billNumber: 'R-1',
	billDate: '2026-09-31',
	locationId: 'loc_1',
	lines: [{ expenseLedgerId: 'led_rent', what: 'Rent', sac: '', taxableINR: 500, gstRatePct: 18 }],
};
const money = {
	interState: false,
	taxableINR: 500,
	cgstINR: 45,
	sgstINR: 45,
	igstINR: 0,
	blockedTaxINR: 0,
	totalINR: 590,
};
const challan = {
	month: '2026-13',
	code: '393',
	amountINR: 800,
	paidOn: '2026-06-31',
	cin: '0510308 07072026 00019',
	paidFromLedgerId: 'led_bank',
};
const filing = {
	gstRegistrationId: 'gst_1',
	returnType: 'GSTR-3B',
	month: '2026-06',
	arn: 'AA1906260000001',
	filedOn: '2026-06-31',
	acknowledgement: null,
};

describe('a day saved before the date rules', () => {
	it('is read as it was saved, by its shape alone', () => {
		for (const day of ['2026-06-31', '2026-02-30', '2026-06-30']) expect(SavedDate.parse(day)).toBe(day);
		for (const day of ['', '31 June 2026', '2026-6-31', '2026-06-31T00:00:00Z'])
			expect(SavedDate.safeParse(day).success).toBe(false);
	});

	it('is read on a voucher, an expense bill, a challan and a return marked filed', () => {
		const kept = { id: 'x', createdAt: AT };
		expect(
			JournalVoucher.parse({ ...voucher, ...kept, number: 'JV/1', idempotencyKey: 'key-1234', totalPaise: 100 })
				.date,
		).toBe('2026-06-31');
		expect(
			ExpenseBill.parse({ ...bill, ...money, ...kept, status: 'posted', updatedAt: AT, version: 0 }).billDate,
		).toBe('2026-09-31');
		const paid = TdsChallan.parse({ ...challan, ...kept, voucherId: 'jv_1', createdBy: null });
		expect([paid.month, paid.paidOn]).toEqual(['2026-13', '2026-06-31']);
		expect(GstReturnFiling.parse({ ...filing, gstin: '19ABCDE1234F1Z5', at: AT }).filedOn).toBe('2026-06-31');
	});

	it('is taken by none of their writes, which take the same with a real day', () => {
		const key = { idempotencyKey: 'key-1234' };
		const writes: [{ safeParse: (value: unknown) => { success: boolean } }, object, object][] = [
			[JournalVoucherWrite, { ...voucher, ...key }, { date: '2026-06-30' }],
			[ExpenseBillWrite, bill, { billDate: '2026-09-30' }],
			[TdsChallanWrite, challan, { month: '2026-06', paidOn: '2026-07-07' }],
			[GstReturnFilingWrite, filing, { filedOn: '2026-07-18' }],
		];
		for (const [write, wrong, right] of writes) {
			expect(write.safeParse(wrong).success).toBe(false);
			expect(write.safeParse({ ...wrong, ...right }).success).toBe(true);
		}
		expect(TdsChallanWrite.safeParse({ ...challan, paidOn: '2026-07-07' }).success).toBe(false);
	});
});

describe('signing an entry off', () => {
	it('takes a reason as long as its box, cut of its spaces, and no shorter than three letters', () => {
		expect(OldDaySignOffWrite.parse({ id: 'purchase:pe_1', reason: '  As filed  ' }).reason).toBe('As filed');
		expect(OldDaySignOffWrite.safeParse({ id: 'purchase:pe_1', reason: 'x'.repeat(500) }).success).toBe(true);
		for (const reason of ['', ' ok ', 'x'.repeat(501)])
			expect(OldDaySignOffWrite.safeParse({ id: 'purchase:pe_1', reason }).success).toBe(false);
	});

	it('knows an entry of the books by its voucher’s kind, and the four papers judged by their own day', () => {
		expect(OldDayKind.options).toEqual(expect.arrayContaining(['journal', 'document', 'opening']));
		expect(OldDayKind.options.slice(-4)).toEqual(['purchase', 'expense', 'tdsChallan', 'gstFiling']);
	});
});

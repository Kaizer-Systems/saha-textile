import type { ExpenseBill, FeeInvoice, PaymentVoucher, PettyExpense } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { feeInvoiceBill, feeInvoiceUnpaid, pettyBill } from '../src/gst/provider-bills';

/** The supplier's documents beside purchase entries and expense bills that claim input tax (review R2-02, R4-14). */

type Line = FeeInvoice['lines'][number];
const line = (how: Line['how'], taxableINR: number, gstINR: number): Line => ({
	what: 'Charges',
	taxableINR,
	gstINR,
	how,
	bankLedgerId: how === 'debitedFromBank' ? 'led_bank' : null,
});
const invoice = (lines: Line[], over: Partial<FeeInvoice> = {}): FeeInvoice => ({
	id: 'fee_1',
	methodRowId: 'row_ccavenue',
	month: '2026-05',
	number: 'CC/05/118',
	date: '2026-05-31',
	lines,
	provider: 'CCAvenue',
	supplierId: 'sup_cc',
	supplierName: 'Infibeam Avenues Limited',
	supplierGstin: '27aaaci1234a1z5',
	interState: true,
	status: 'matched',
	booked: { chargesPaise: 0, gstPaise: 0, payouts: 0 },
	adjustmentVoucherId: null,
	bankVoucherId: null,
	expenseBillId: null,
	createdAt: '2026-06-02T06:00:00.000Z',
	createdBy: null,
	matchedAt: '2026-06-02T06:00:00.000Z',
	...over,
});
/** The bill a fee invoice makes for its charges still to be paid. */
const owedBill = (taxableINR: number, igstINR: number, over: Partial<ExpenseBill> = {}) =>
	({
		id: 'eb_1',
		number: 'EB/26-27/000009',
		status: 'posted',
		supplierGstin: '27AAACI1234A1Z5',
		supplierName: 'Infibeam Avenues Limited',
		billNumber: 'CC/05/118',
		billDate: '2026-05-31',
		interState: true,
		taxableINR,
		cgstINR: 0,
		sgstINR: 0,
		igstINR,
		blockedTaxINR: 0,
		totalINR: taxableINR + igstINR,
		creditedINR: 0,
		...over,
	}) as ExpenseBill;

describe('a provider’s fee invoice as the bill GSTR-2B lists', () => {
	// [what, the invoice, its own expense bill, taxable, IGST, CGST, SGST]; no figures: no bill.
	const kept = line('keptFromPayouts', 2_000, 360);
	const debited = line('debitedFromBank', 500, 90);
	const owed = line('toBePaid', 1_000, 180);
	it.each<[string, FeeInvoice, ExpenseBill | null, [number, number, number, number] | null]>([
		['kept from payouts, another State', invoice([kept]), null, [2_000_00, 360_00, 0, 0]],
		['kept from payouts, our State', invoice([kept], { interState: false }), null, [2_000_00, 0, 180_00, 180_00]],
		[
			'an odd paisa goes to CGST, as the books post it',
			invoice([line('keptFromPayouts', 10, 1.81)], { interState: false }),
			null,
			[10_00, 0, 91, 90],
		],
		['kept and debited are one invoice', invoice([kept, debited]), null, [2_500_00, 450_00, 0, 0]],
		['with a part still to pay, once', invoice([kept, owed]), owedBill(1_000, 180), [3_000_00, 540_00, 0, 0]],
		['all of it still to pay', invoice([owed]), owedBill(1_000, 180), [1_000_00, 180_00, 0, 0]],
		[
			'its bill cancelled: what was kept alone',
			invoice([kept, owed]),
			owedBill(1_000, 180, { status: 'cancelled' }),
			[2_000_00, 360_00, 0, 0],
		],
		[
			'all of it still to pay and none of its tax credit (s.17(5))',
			invoice([owed]),
			owedBill(1_000, 0, { blockedTaxINR: 180 }),
			[1_000_00, 0, 0, 0],
		],
		['typed but not matched', invoice([kept], { status: 'saved' }), null, null],
		['a provider with no GSTIN', invoice([kept], { supplierGstin: null }), null, null],
		['no GST on it', invoice([line('keptFromPayouts', 2_000, 0)]), null, null],
	])('%s', (_what, one, bill, figures) => {
		const read = feeInvoiceBill(one, bill);
		expect(read && [read.taxable, read.igst, read.cgst, read.sgst]).toEqual(figures);
		if (read)
			expect(read).toMatchObject({
				entryId: 'fee_1',
				supplierGstin: '27AAACI1234A1Z5',
				billNumber: 'CC/05/118',
				billDate: '2026-05-31',
				entryNumber: bill?.status === 'posted' ? 'EB/26-27/000009' : '',
			});
	});

	it('names the part of its own bill’s tax that is never credit, and none when there is none', () => {
		const part = owedBill(1_000, 90, { blockedTaxINR: 90 });
		expect(feeInvoiceBill(invoice([kept, owed]), part)).toMatchObject({
			...{ igst: 450_00, cgst: 0, sgst: 0 },
			blocked: { igst: 90_00, cgst: 0, sgst: 0 },
		});
		expect(feeInvoiceBill(invoice([kept, owed]), owedBill(1_000, 180))).not.toHaveProperty('blocked');
	});

	it('for rule 37 is paid on its day for what was kept, and as its bill is for the rest', () => {
		const paid = [{ id: 'pv_1', status: 'paid', date: '2026-07-04', amountINR: 1_180, tdsINR: 0 }];
		const read = feeInvoiceUnpaid(
			invoice([kept, owed]),
			owedBill(1_000, 180),
			paid as PaymentVoucher[],
			'2026-11-27',
		);
		expect(read.entryId).toBe('fee_1');
		expect(read.totalPaise).toBe(3_540_00);
		expect(read.payments.map(({ paidOn, paise }) => [paidOn, paise])).toEqual([
			['2026-05-31', 2_360_00],
			['2026-07-04', 1_180_00],
		]);
	});
});

describe('a bill paid from petty cash as the bill GSTR-2B lists', () => {
	const gst: NonNullable<PettyExpense['gst']> = {
		supplierGstin: '19AAKFR1234M1Z2',
		supplierName: 'Rang Printers',
		billNumber: 'RP/77',
		billDate: '2026-05-10',
		ratePercent: 18,
		taxablePaise: 1_000_00,
		cgstPaise: 90_00,
		sgstPaise: 90_00,
		igstPaise: 0,
		showsOurGstin: true,
		credit: 'claim',
	};
	it.each<[string, PettyExpense['gst'], number | null]>([
		['claimed', gst, 180_00],
		['its tax stayed in the expense, on a bill that names us', { ...gst, credit: 'blocked' }, 0],
		[
			'its tax stayed in the expense: no GSTIN of ours on it',
			{ ...gst, credit: 'blocked', showsOurGstin: false },
			null,
		],
		['a bill at 0%', { ...gst, cgstPaise: 0, sgstPaise: 0 }, null],
		['no GST bill', null, null],
	])('%s', (_what, bill, tax) => {
		const read = pettyBill({ id: 'pc_1', number: 'PC/26-27/000412', date: '2026-05-10', gst: bill });
		expect(read && read.igst + read.cgst + read.sgst).toBe(tax);
		if (read) expect(read).toMatchObject({ entryId: 'pc_1', billNumber: 'RP/77', billDate: '2026-05-10' });
	});
});

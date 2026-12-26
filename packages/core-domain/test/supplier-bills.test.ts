import type { ExpenseBill, PurchaseEntry, PurchaseReturn, StockTransfer } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { noteNumberKey } from '../src/gst/gstr2b-rules';
import { branchInvoiceBill, expenseBill, purchaseBill, supplierNotePairs } from '../src/gst/supplier-bills';

/** How our own papers read as bills of GSTR-2B: a purchase entry, an expense bill and a branch invoice (paise). */

const GSTIN = '19aaacs1234a1z5';
const totals = { taxableINR: 1_000, cgstINR: 25, sgstINR: 25, igstINR: 0 };
const entry = {
	id: 'pe_1',
	number: 'PE/1',
	itcClaimable: true,
	supplierGstin: GSTIN,
	supplierName: 'Loom House',
	billNumber: 'B-1',
	billDate: '2026-11-01',
	totals,
} as unknown as PurchaseEntry;
const bill = {
	id: 'eb_1',
	number: 'EB/1',
	supplierGstin: GSTIN,
	supplierName: 'Loom House',
	billNumber: 'S-1',
	billDate: '2026-11-02',
	interState: false,
	reverseCharge: false,
	...totals,
	blockedTaxINR: 0,
} as unknown as ExpenseBill;

describe('a purchase entry as a bill of GSTR-2B', () => {
	it('is one when it claims credit from a supplier with a GSTIN and carries tax', () => {
		expect(purchaseBill(entry)).toMatchObject({
			entryNumber: 'PE/1',
			supplierGstin: GSTIN.toUpperCase(),
			taxable: 100_000,
			cgst: 2_500,
			sgst: 2_500,
			igst: 0,
		});
		expect(purchaseBill({ ...entry, number: null })?.entryNumber).toBe('');
		expect(purchaseBill({ ...entry, itcClaimable: false })).toBeNull();
		expect(purchaseBill({ ...entry, supplierGstin: null })).toBeNull();
		expect(purchaseBill({ ...entry, totals: { ...entry.totals, cgstINR: 0, sgstINR: 0 } })).toBeNull();
	});
});

describe('an expense bill as a bill of GSTR-2B', () => {
	it('carries its claimable tax, and under reverse charge the blocked part too, split by State', () => {
		expect(expenseBill(bill)).toMatchObject({ cgst: 2_500, sgst: 2_500, igst: 0 });
		expect(expenseBill(bill)).not.toHaveProperty('reverseCharge');
		const charged = { ...bill, number: null, reverseCharge: true, blockedTaxINR: 0.05 };
		expect(expenseBill(charged)).toMatchObject({ entryNumber: '', cgst: 2_503, sgst: 2_502, reverseCharge: true });
		const abroad = { ...charged, interState: true, cgstINR: 0, sgstINR: 0, igstINR: 50 };
		expect(expenseBill(abroad)).toMatchObject({ cgst: 0, sgst: 0, igst: 5_005 });
	});

	it('is none without a GSTIN or any tax', () => {
		expect(expenseBill({ ...bill, supplierGstin: null })).toBeNull();
		expect(expenseBill({ ...bill, cgstINR: 0, sgstINR: 0 })).toBeNull();
	});
});

describe('a branch invoice as a bill of GSTR-2B', () => {
	const transfer = {
		id: 'tr_1',
		number: 'ST/1',
		valueINR: 1_000,
		shortValueINR: 250,
		timeline: [{ status: 'received_short', at: '2026-11-05T20:00:00.000Z' }],
		branchInvoice: {
			fromGstin: GSTIN,
			number: 'BI/1',
			date: '2026-11-03',
			taxableINR: 1_000,
			igstINR: 50,
			cgstINR: 0,
			sgstINR: 0,
		},
	} as unknown as StockTransfer & { branchInvoice: NonNullable<StockTransfer['branchInvoice']> };

	it('claims the tax on what arrived, once it arrived', () => {
		expect(branchInvoiceBill(transfer, 'Our Company')).toMatchObject({
			// Received at 1:30 in the morning in India: the next day.
			receivedOn: '2026-11-06',
			bill: { supplierName: 'Our Company', igst: 3_750, cgst: 0, taxable: 100_000 },
		});
		expect(branchInvoiceBill({ ...transfer, valueINR: 0, shortValueINR: 0 }, 'Our Company')?.bill.igst).toBe(0);
		expect(branchInvoiceBill({ ...transfer, timeline: [] }, 'Our Company')).toBeNull();
	});
});

describe('the bill a supplier’s note is on', () => {
	it('is found by our note it settled, or by the credit notes on an expense bill', () => {
		const settled = (over: Record<string, unknown>) =>
			({
				purchaseEntryId: 'pe_1',
				number: 'DN/1',
				settlements: [
					{ how: 'credit_note', reference: 'CN-1' },
					{ how: 'credit_note', reference: null },
					{ how: 'refund', reference: 'X' },
				],
				...over,
			}) as unknown as PurchaseReturn;
		const pairs = supplierNotePairs(
			[{ ...entry, number: null }, { ...entry, id: 'pe_2', supplierGstin: null } as PurchaseEntry],
			[settled({}), settled({ purchaseEntryId: 'pe_2' }), settled({ purchaseEntryId: 'gone' })],
			[
				{ ...bill, creditNotes: [{ number: 'CN-2' }] } as unknown as ExpenseBill,
				{ ...bill, id: 'eb_2', number: null, creditNotes: [{ number: 'CN-3' }] } as unknown as ExpenseBill,
				bill,
				{ ...bill, supplierGstin: null, creditNotes: [{ number: 'CN-4' }] } as unknown as ExpenseBill,
			],
		);
		expect([...pairs]).toEqual([
			[noteNumberKey(GSTIN, 'CN-1'), { billNumber: 'B-1', entryId: 'pe_1', entryNumber: '', ourNote: 'DN/1' }],
			[noteNumberKey(GSTIN, 'CN-2'), { billNumber: 'S-1', entryId: 'eb_1', entryNumber: 'EB/1', ourNote: null }],
			[noteNumberKey(GSTIN, 'CN-3'), { billNumber: 'S-1', entryId: 'eb_2', entryNumber: '', ourNote: null }],
		]);
	});
});

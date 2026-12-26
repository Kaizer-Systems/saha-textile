import type { PurchaseReturn, PurchaseReturnReason } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { keptOutWriteOffPosting, type BillTotals, type MoneyRow } from '../src/ledger/money-postings';
import {
	canWriteOffKeptOut,
	claimedBesides,
	keepsCheckedLines,
	leavesPiecesFree,
	RETURN_REASON_AS_LOSS,
	statusBeforeWriteOff,
} from '../src/purchasing/kept-out-rules';

const role = (row: MoneyRow): string => ('role' in row.ledger ? row.ledger.role : row.ledger.id);
const said = (rows: readonly MoneyRow[]): string[] =>
	rows.map((row) => `${role(row)} ${row.debitPaise ? `Dr ${row.debitPaise}` : `Cr ${row.creditPaise}`}`);
const balance = (rows: readonly MoneyRow[]): number =>
	rows.reduce((sum, row) => sum + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);

const totals = (over: Partial<BillTotals>): BillTotals => ({
	taxableINR: 0,
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 0,
	totalINR: 0,
	...over,
});
const LOCAL = totals({ taxableINR: 200, cgstINR: 5, sgstINR: 5, totalINR: 210 });
const OTHER_STATE = totals({ taxableINR: 200, igstINR: 10, totalINR: 210 });

describe('what the goods check kept out, written off', () => {
	it.each([
		{
			name: 'a bill of the same State: the cost, and CGST and SGST taken back',
			bill: LOCAL,
			claimable: true,
			reason: 'damaged_on_arrival',
			stock: ['stock_loss Dr 20000', 'stock_in_hand Cr 20000'],
			tax: ['stock_loss Dr 1000', 'input_cgst Cr 500', 'input_sgst Cr 500'],
		},
		{
			name: 'a bill of another State: IGST goes back as IGST',
			bill: OTHER_STATE,
			claimable: true,
			reason: 'short_supplied',
			stock: ['stock_loss Dr 20000', 'stock_in_hand Cr 20000'],
			tax: ['stock_loss Dr 1000', 'input_igst Cr 1000'],
		},
		{
			name: 'no input tax claimed: the tax is in the cost, and nothing goes back',
			bill: LOCAL,
			claimable: false,
			reason: 'wrong_item',
			stock: ['stock_loss Dr 21000', 'stock_in_hand Cr 21000'],
			tax: [],
		},
		{
			name: 'a bill with no GST',
			bill: totals({ taxableINR: 99.99, totalINR: 99.99 }),
			claimable: true,
			reason: 'other',
			stock: ['stock_loss Dr 9999', 'stock_in_hand Cr 9999'],
			tax: [],
		},
		{
			name: 'odd paise: each head as the bill had it, and the bill’s rounding left where it is',
			bill: totals({ taxableINR: 33.33, cgstINR: 0.83, sgstINR: 0.84, totalINR: 35 }),
			claimable: true,
			reason: 'damaged_on_arrival',
			stock: ['stock_loss Dr 3333', 'stock_in_hand Cr 3333'],
			tax: ['stock_loss Dr 167', 'input_cgst Cr 83', 'input_sgst Cr 84'],
		},
		{ name: 'nothing', bill: totals({}), claimable: true, reason: 'other', stock: [], tax: [] },
	] satisfies {
		name: string;
		bill: BillTotals;
		claimable: boolean;
		reason: PurchaseReturnReason;
		stock: string[];
		tax: string[];
	}[])('$name', ({ bill, claimable, reason, stock, tax }) => {
		const posting = keptOutWriteOffPosting(bill, claimable, reason);
		expect(said(posting.stock)).toEqual(stock);
		expect(said(posting.tax)).toEqual(tax);
		expect(balance(posting.stock)).toBe(0);
		expect(balance(posting.tax)).toBe(0);
		expect(posting.valueINR * 100).toBeCloseTo(posting.stock[0]?.debitPaise ?? 0, 6);
		expect(posting.inputTaxINR * 100).toBeCloseTo(posting.tax[0]?.debitPaise ?? 0, 6);
	});

	it('takes the input tax back for every reason a return can carry', () => {
		for (const reason of Object.keys(RETURN_REASON_AS_LOSS) as PurchaseReturnReason[])
			expect(keptOutWriteOffPosting(LOCAL, true, reason).inputTaxINR).toBe(10);
	});

	it('asks the law’s list of losses, and takes nothing back for a reason that list does not know', () => {
		// A reason a later version of the admin could send: its pieces are written off, its tax is left as claimed.
		const posting = keptOutWriteOffPosting(LOCAL, true, 'lent_out' as PurchaseReturnReason);
		expect(said(posting.stock)).toEqual(['stock_loss Dr 20000', 'stock_in_hand Cr 20000']);
		expect([posting.inputTaxINR, posting.tax]).toEqual([0, []]);
	});
});

const writeOff: NonNullable<PurchaseReturn['writeOff']> = {
	id: 'prw_1',
	on: '2026-12-24',
	reason: 'They refused',
	at: '2026-12-24T06:00:00.000Z',
	by: null,
	byName: '',
	valueINR: 200,
	inputTaxINR: 10,
	voucherNumbers: [],
};

describe('which returns can be written off', () => {
	it.each([
		{ origin: 'goods_check', status: 'draft', writeOff: null, can: true },
		{ origin: 'goods_check', status: 'cancelled', writeOff: null, can: true },
		{ origin: 'goods_check', status: 'cancelled', writeOff, can: false },
		{ origin: 'goods_check', status: 'sent', writeOff: null, can: false },
		{ origin: 'goods_check', status: 'settled', writeOff: null, can: false },
		{ origin: 'manual', status: 'draft', writeOff: null, can: false },
		{ origin: 'held', status: 'cancelled', writeOff: null, can: false },
	] as const)('$origin, $status: $can', ({ can, ...doc }) => {
		expect(canWriteOffKeptOut(doc)).toBe(can);
	});

	it('counts a cancelled return’s pieces as free, and written off ones as gone', () => {
		expect(leavesPiecesFree({ status: 'cancelled' })).toBe(true);
		expect(leavesPiecesFree({ status: 'cancelled', writeOff })).toBe(false);
		expect(leavesPiecesFree({ status: 'sent' })).toBe(false);
	});

	it('gives back the status it had', () => {
		expect(statusBeforeWriteOff({ cancellation: null })).toBe('draft');
		expect(
			statusBeforeWriteOff({
				cancellation: {
					how: 'never_left',
					on: '2026-12-24',
					locationId: null,
					courier: '',
					reason: 'Not collected',
					at: '2026-12-24T06:00:00.000Z',
					by: null,
					byName: '',
					voucherId: null,
					voucherNumber: null,
				},
			}),
		).toBe('cancelled');
	});
});

const line = (entryLineId: string, quantity: number): PurchaseReturn['lines'][number] => ({
	lineId: `prl_${entryLineId}`,
	entryLineId,
	productId: 'prod_1',
	variantId: `var_${entryLineId}`,
	sku: `SKU-${entryLineId}`,
	title: 'Saree',
	optionsLabel: '',
	soldBy: 'piece',
	imageUrl: null,
	quantity,
	unitCostINR: 100,
	gstRatePct: 5,
	taxableINR: 100 * quantity,
	taxINR: 5 * quantity,
	totalINR: 105 * quantity,
});

describe('the lines the check made', () => {
	it('stay as they are, in any order', () => {
		const doc = { lines: [line('a', 2), line('b', 1)] };
		expect(keepsCheckedLines(doc, [line('b', 1), line('a', 2)])).toBe(true);
		expect(keepsCheckedLines(doc, [line('a', 1), line('b', 1)])).toBe(false);
		expect(keepsCheckedLines(doc, [line('a', 2)])).toBe(false);
		expect(keepsCheckedLines(doc, [line('a', 2), line('c', 1)])).toBe(false);
	});

	it('are a loss only while no other claim covers the same missing pieces', () => {
		const claim = { id: 'pr_1', kind: 'short_supply' as const, lines: [line('a', 2)] };
		const entryLines = [{ lineId: 'a', missing: 2 }];
		const other = { ...claim, id: 'pr_2', status: 'sent' as const, lines: [line('a', 1)] };
		expect(claimedBesides(claim, [], entryLines)).toBeNull();
		expect(claimedBesides(claim, [{ ...claim, status: 'cancelled' }], entryLines)).toBeNull();
		expect(claimedBesides(claim, [other], entryLines)).toBe('SKU-a');
		expect(claimedBesides(claim, [{ ...other, status: 'cancelled' }], entryLines)).toBeNull();
		expect(claimedBesides(claim, [{ ...other, status: 'cancelled', writeOff }], entryLines)).toBe('SKU-a');
		expect(claimedBesides({ ...claim, kind: 'return_goods' }, [other], entryLines)).toBeNull();
	});
});

import { describe, expect, it } from 'vitest';

import {
	advanceHeld,
	advancePaymentPosting,
	advanceSetOffPosting,
	billLeft,
	creditNoteLines,
	paidBeforeBillPosting,
	prepaidUsePosting,
	supplierCreditNotePosting,
} from '../src/ledger/expense-bills';
import { tdsDeductedPosting } from '../src/ledger/money-postings';
import {
	feeAdjustmentPosting,
	feeBankPosting,
	machineRowExpected,
	machineWayOf,
	settlementRows,
} from '../src/settlements/settlement-rules';

import type { ExpenseBillLine, MoneyLanding } from '@saha-textile/contracts';

/** Brief 26 revision 10 (approved 30 Nov): bills of every kind and providers' fee invoices, H3–H9. */

const line = (over: Partial<ExpenseBillLine> = {}): ExpenseBillLine => ({
	expenseLedgerId: 'led_sms',
	what: 'SMS credits',
	sac: '',
	taxableINR: 10_000,
	gstRatePct: 18,
	credit: 'claim',
	blockedClause: '',
	...over,
});

describe('H3: paying before the bill', () => {
	it('posts an advance to Advances to suppliers, a set-off against it, and a prepaid recharge used up', () => {
		expect(advancePaymentPosting(20_000, 'led_adv', { id: 'led_hdfc' })).toEqual([
			{ ledger: { id: 'led_adv' }, debitPaise: 2_000_000 },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 2_000_000 },
		]);
		expect(advanceSetOffPosting(16_520, 'led_adv')).toEqual([
			{ ledger: { role: 'creditors_control' }, debitPaise: 1_652_000 },
			{ ledger: { id: 'led_adv' }, creditPaise: 1_652_000 },
		]);
		expect(prepaidUsePosting(3_250, 'led_prepaid', 'led_sms')).toEqual([
			{ ledger: { id: 'led_sms' }, debitPaise: 325_000 },
			{ ledger: { id: 'led_prepaid' }, creditPaise: 325_000 },
		]);
	});

	it('books a bill paid before its day as an advance, set against the bill later, the TDS with it', () => {
		const bank = { id: 'led_hdfc' };
		// ₹20,000 on 28 March for a bill of 3 April: an advance until then.
		expect(paidBeforeBillPosting({ amountINR: 20_000, tdsINR: 0 }, 'led_adv', bank)).toEqual({
			paid: [
				{ ledger: { id: 'led_adv' }, debitPaise: 2_000_000 },
				{ ledger: bank, creditPaise: 2_000_000 },
			],
			against: [
				{ ledger: { role: 'creditors_control' }, debitPaise: 2_000_000 },
				{ ledger: { id: 'led_adv' }, creditPaise: 2_000_000 },
			],
		});
		// ₹18,000 paid and ₹2,000 kept as TDS take ₹20,000 off the bill.
		expect(paidBeforeBillPosting({ amountINR: 18_000, tdsINR: 2_000 }, 'led_adv', { role: 'cash' })).toEqual({
			paid: [
				{ ledger: { id: 'led_adv' }, debitPaise: 2_000_000 },
				{ ledger: { role: 'cash' }, creditPaise: 1_800_000 },
				{ ledger: { role: 'tds_payable' }, creditPaise: 200_000 },
			],
			against: [
				{ ledger: { role: 'creditors_control' }, debitPaise: 2_000_000 },
				{ ledger: { id: 'led_adv' }, creditPaise: 2_000_000 },
			],
		});
	});

	it('keeps the exchange difference of a bill from abroad for the day the bill is owed', () => {
		const against = (amountINR: number) =>
			paidBeforeBillPosting({ amountINR, tdsINR: 0, settledINR: 4_041.6 }, 'led_adv', { id: 'led_card' }).against;
		// US$ 48 owed at ₹84.20 is ₹4,041.60; the card took ₹4,034.40, or ₹4,050.
		expect(against(4_034.4)).toEqual([
			{ ledger: { role: 'creditors_control' }, debitPaise: 404_160 },
			{ ledger: { id: 'led_adv' }, creditPaise: 403_440 },
			{ ledger: { role: 'exchange_difference' }, creditPaise: 720 },
		]);
		expect(against(4_050)).toEqual([
			{ ledger: { role: 'creditors_control' }, debitPaise: 404_160 },
			{ ledger: { id: 'led_adv' }, creditPaise: 405_000 },
			{ ledger: { role: 'exchange_difference' }, debitPaise: 840 },
		]);
	});

	it('holds what advances paid in less what bills were set against, never below nothing', () => {
		const advances = [{ amountINR: 20_000 }, { amountINR: 5_000, status: 'cancelled' }, { amountINR: 1_000.5 }];
		expect(advanceHeld(advances, [{ amountINR: 16_520 }])).toBe(4_480.5);
		expect(advanceHeld(advances, [{ amountINR: 30_000 }])).toBe(0);
		expect(advanceHeld([], [])).toBe(0);
	});
});

describe('H4: a supplier’s credit note on an expense bill', () => {
	const lines = [line(), line({ what: 'Sender ID', taxableINR: 500, credit: 'blocked', blockedClause: 'b' })];

	it('owes the total less what was paid and credited', () => {
		expect(billLeft({ totalINR: 11_800, paidINR: 1_000, creditedINR: 1_180 })).toBe(9_620);
		expect(billLeft({ totalINR: 11_800, paidINR: 11_800 })).toBe(0);
		expect(billLeft({ totalINR: 100, paidINR: 0, creditedINR: 118 })).toBe(-18);
	});

	it('takes off named lines, never more than is left of a line', () => {
		expect(creditNoteLines(lines, [], [{ line: 0, taxableINR: 1_000 }])).toEqual([line({ taxableINR: 1_000 })]);
		expect(creditNoteLines(lines, [], [{ line: 5, taxableINR: 1 }])).toBe('expense_bill_note_line_unknown');
		expect(
			creditNoteLines(lines, [{ lines: [{ line: 1, taxableINR: 400 }] }], [{ line: 1, taxableINR: 100.01 }]),
		).toBe('expense_bill_note_over_line');
		expect(
			creditNoteLines(
				lines,
				[],
				[
					{ line: 0, taxableINR: 6_000 },
					{ line: 0, taxableINR: 4_000.01 },
				],
			),
		).toBe('expense_bill_note_over_line');
		expect(
			creditNoteLines(lines, [{ lines: [{ line: 1, taxableINR: 400 }] }], [{ line: 1, taxableINR: 100 }]),
		).toEqual([line({ what: 'Sender ID', taxableINR: 100, credit: 'blocked', blockedClause: 'b' })]);
	});

	it('posts the bill’s own posting for those lines the other way round', () => {
		const rows = supplierCreditNotePosting({
			lines: [line({ taxableINR: 1_000 })],
			locationId: 'loc_g',
			billNumber: 'EB/26-27/000041',
			interState: true,
		});
		expect(rows.map((r) => [r.ledger, r.debitPaise ?? 0, r.creditPaise ?? 0])).toEqual([
			[{ id: 'led_sms' }, 0, 100_000],
			[{ role: 'input_igst' }, 0, 18_000],
			[{ role: 'creditors_control' }, 118_000, 0],
		]);
	});
});

describe('H7: TDS a customer deducts', () => {
	it('debits TDS receivable and credits the customer that much more', () => {
		expect(tdsDeductedPosting(50, 'led_tdsr')).toEqual([
			{ ledger: { id: 'led_tdsr' }, debitPaise: 5_000 },
			{ ledger: { role: 'debtors_control' }, creditPaise: 5_000 },
		]);
	});
});

describe('H9 (R10-D6, R10-D7): a provider’s charges by its State and its card types', () => {
	const payout = { grossPaise: 100_000, chargesPaise: 1_000, gstPaise: 181, keptBackPaise: 0, netPaise: 98_819 };
	const landing = {} as MoneyLanding;
	const sum = (rows: ReturnType<typeof settlementRows>, role: string) =>
		rows.filter((r) => 'role' in r.ledger && r.ledger.role === role).reduce((s, r) => s + (r.debitPaise ?? 0), 0);

	it('books a card machine’s GST as IGST from another State, to the row’s own ledger', () => {
		const out = settlementRows('card_machine', payout, { id: 'bank' }, landing, [], {
			interState: true,
			ledger: { id: 'led_mdr' },
		});
		expect(sum(out, 'input_igst')).toBe(181);
		expect(sum(out, 'input_cgst')).toBe(0);
		expect(out.find((r) => 'id' in r.ledger && r.ledger.id === 'led_mdr')?.debitPaise).toBe(1_000);
	});

	it('books a gateway’s GST as CGST and SGST from our State, and keeps today’s split when nothing is set', () => {
		const inState = settlementRows(
			'gateway',
			payout,
			{ id: 'bank' },
			landing,
			[{ ledger: { id: 'clr' }, paise: 100_000 }],
			{
				interState: false,
			},
		);
		expect([sum(inState, 'input_cgst'), sum(inState, 'input_sgst'), sum(inState, 'input_igst')]).toEqual([
			91, 90, 0,
		]);
		expect(inState.find((r) => 'role' in r.ledger && r.ledger.role === 'gateway_charges')?.debitPaise).toBe(1_000);
		const card = settlementRows('card_machine', payout, { id: 'bank' }, landing);
		expect([sum(card, 'input_cgst'), sum(card, 'input_sgst')]).toEqual([91, 90]);
		const courier = settlementRows('cod', payout, { id: 'bank' }, landing, [
			{ ledger: { id: 'clr' }, paise: 100_000 },
		]);
		expect(sum(courier, 'input_igst')).toBe(181);
	});

	it('reads the card type as a way of paying in Payment methods, with no fee of its own (owner, 16 Dec 2026)', () => {
		expect(machineWayOf(null)).toBe('debitCard');
		expect(machineWayOf('')).toBe('debitCard');
		// A RuPay debit card is a debit card like any other: no built-in "no MDR".
		expect(machineWayOf('RuPay Debit')).toBe('debitCard');
		expect(machineWayOf('UPI')).toBe('upi');
		expect(machineWayOf('BHIM UPI QR')).toBe('upi');
		expect(machineWayOf('RuPay credit')).toBe('creditCard');
		expect(machineWayOf('Visa International')).toBe('internationalCard');
		expect(machineWayOf('Foreign card')).toBe('internationalCard');
		expect(machineWayOf('Intl Mastercard')).toBe('internationalCard');
		expect(machineWayOf('Visa Debit')).toBe('debitCard');
	});

	it('expects a row’s charges and GST only at the rate typed for its way; nothing typed, nothing expected', () => {
		expect(machineRowExpected(100_000, { percent: 0.4, flatINR: 1, gstPercent: 18 }, null)).toBe(590);
		// No agreed GST rate: the law's rate for the fee's service on the row's day (SAC 997158), else none.
		expect(machineRowExpected(100_000, { percent: 0.4, flatINR: 1, gstPercent: null }, 18)).toBe(590);
		expect(machineRowExpected(100_000, { percent: 0.4, flatINR: 1, gstPercent: null }, null)).toBe(500);
		// A rate of nothing typed for UPI expects nothing taken off; no rate at all, no expectation.
		expect(machineRowExpected(100_000, { percent: 0, flatINR: 0, gstPercent: null }, 18)).toBe(0);
		expect(machineRowExpected(100_000, null, 18)).toBeNull();
	});
});

describe('H8: a provider’s monthly fee invoice', () => {
	it('posts a difference from the payouts against the clearing, each side by its sign', () => {
		expect(feeAdjustmentPosting(360, 65, true, { role: 'bank_charges' }, { id: 'clr' })).toEqual([
			{ ledger: { role: 'bank_charges' }, debitPaise: 360 },
			{ ledger: { role: 'input_igst' }, debitPaise: 65 },
			{ ledger: { id: 'clr' }, creditPaise: 425 },
		]);
		expect(feeAdjustmentPosting(-100, -18, false, { role: 'bank_charges' }, { id: 'clr' })).toEqual([
			{ ledger: { role: 'bank_charges' }, creditPaise: 100 },
			{ ledger: { role: 'input_cgst' }, creditPaise: 9 },
			{ ledger: { role: 'input_sgst' }, creditPaise: 9 },
			{ ledger: { id: 'clr' }, debitPaise: 118 },
		]);
		expect(feeAdjustmentPosting(10, -10, true, { role: 'bank_charges' }, { id: 'clr' })).toEqual([
			{ ledger: { role: 'bank_charges' }, debitPaise: 10 },
			{ ledger: { role: 'input_igst' }, creditPaise: 10 },
		]);
	});

	it('posts charges debited from the bank: the charges and their tax, the bank credited', () => {
		expect(feeBankPosting(100_000, 18_000, false, { id: 'led_rent' }, { id: 'bank' })).toEqual([
			{ ledger: { id: 'led_rent' }, debitPaise: 100_000 },
			{ ledger: { role: 'input_cgst' }, debitPaise: 9_000 },
			{ ledger: { role: 'input_sgst' }, debitPaise: 9_000 },
			{ ledger: { id: 'bank' }, creditPaise: 118_000 },
		]);
		expect(feeBankPosting(0, 0, true, { id: 'led_rent' }, { id: 'bank' })).toEqual([]);
	});
});

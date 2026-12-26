import { describe, expect, it } from 'vitest';

import {
	bankLanding,
	bankMoved,
	billTotals,
	purchaseEntryPosting,
	purchaseReturnPosting,
	receiptLanding,
	receiptPosting,
	reversed,
	supplierPaymentFrom,
	supplierRefundPosting,
	upiLanding,
} from '../src/ledger/money-postings';

import type { MoneyLanding } from '@saha-textile/contracts';

/** Receipts and purchases in the books (Postings and Convert brief P1, P2). */

const none: MoneyLanding = {
	receivedByGateway: null,
	receivedByUpi: null,
	receivedByBank: null,
	cashOnDelivery: null,
	paidByBank: null,
	paidInCash: null,
	updatedAt: null,
	updatedBy: null,
};
const set: MoneyLanding = {
	...none,
	receivedByGateway: 'led_gw',
	receivedByUpi: 'led_hdfc',
	receivedByBank: 'led_hdfc',
	cashOnDelivery: 'led_cod',
	paidByBank: 'led_hdfc',
	paidInCash: 'led_petty',
};

describe('where money lands (P2)', () => {
	it('uses the role’s own ledger unless one is chosen; bank transfers need a bank account', () => {
		expect(['gateway', 'upi', 'cashOnDelivery'].map((m) => receiptLanding(m as never, none))).toEqual([
			{ role: 'gateway_clearing' },
			{ role: 'upi_card_clearing' },
			{ role: 'cod_receivable' },
		]);
		expect(
			['gateway', 'upi', 'cashOnDelivery', 'bankTransfer'].map((m) => receiptLanding(m as never, set)),
		).toEqual([{ id: 'led_gw' }, { id: 'led_hdfc' }, { id: 'led_cod' }, { id: 'led_hdfc' }]);
		expect(() => receiptLanding('bankTransfer', none)).toThrow('money_lands_not_set:received_by_bank');
		expect([receiptLanding('onAccount', set), receiptLanding('setOff', set)]).toEqual([null, null]);
		// Order to Invoice brief, picture 4: held money is already in Customer advances, set or not.
		expect([receiptLanding('heldMoney', set), receiptLanding('heldMoney', none)]).toEqual([
			{ role: 'customer_advances' },
			{ role: 'customer_advances' },
		]);
		expect([
			supplierPaymentFrom('cash', none),
			supplierPaymentFrom('cash', set),
			supplierPaymentFrom('upi', set),
		]).toEqual([{ role: 'cash' }, { id: 'led_petty' }, { id: 'led_hdfc' }]);
		expect(() => supplierPaymentFrom('bank_transfer', none)).toThrow('money_lands_not_set:paid_by_bank');
	});
});

describe('the bank money moved through', () => {
	const chart = (...banks: { id: string; groupId?: string; active?: boolean }[]) =>
		({
			groups: [
				{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
				{ id: 'g_od', systemKey: 'bank_od', parentId: null },
				{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
			],
			ledgers: banks.map((bank) => ({ groupId: 'g_bank', active: true, ...bank })),
		}) as never;

	it('is the one named, or the only one; never a guess between two, nor cash, nor one switched off', () => {
		const books = chart(
			{ id: 'hdfc' },
			{ id: 'sbi_od', groupId: 'g_od' },
			{ id: 'closed', active: false },
			{ id: 'cash', groupId: 'g_cash' },
		);
		expect([bankMoved(books, 'hdfc'), bankMoved(books, 'sbi_od')]).toEqual([{ id: 'hdfc' }, { id: 'sbi_od' }]);
		for (const id of ['cash', 'closed', 'gone'])
			expect(bankMoved(books, id)).toEqual({ problem: 'payment_needs_a_bank_ledger' });
		expect(bankMoved(books, null)).toEqual({ problem: 'payment_choose_bank_ledger' });
		expect(bankMoved(chart({ id: 'hdfc' }), undefined)).toEqual({ id: 'hdfc' });
		expect(bankMoved(chart(), null)).toEqual({ problem: 'payment_needs_a_bank_ledger' });
	});
});

describe('postings (P1)', () => {
	it('posts a receipt to the advance for the part given and to the customer’s debt for the rest', () => {
		expect(receiptPosting(2_600, { role: 'gateway_clearing' }, 2_600)).toEqual([
			{ ledger: { role: 'gateway_clearing' }, debitPaise: 260_000 },
			{ ledger: { role: 'customer_advances' }, creditPaise: 260_000 },
		]);
		expect(receiptPosting(48_000, { id: 'led_hdfc' }, 0)).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 4_800_000 },
			{ ledger: { role: 'debtors_control' }, creditPaise: 4_800_000 },
		]);
		expect(receiptPosting(100, { id: 'led_hdfc' }, 30).slice(1)).toEqual([
			{ ledger: { role: 'customer_advances' }, creditPaise: 3_000 },
			{ ledger: { role: 'debtors_control' }, creditPaise: 7_000 },
		]);
		expect(receiptPosting(100, { id: 'led_hdfc' }, 500)[1]).toEqual({
			ledger: { role: 'customer_advances' },
			creditPaise: 10_000,
		});
		expect(receiptPosting(100, { id: 'led_hdfc' }, -5)).toHaveLength(2);
	});

	it('posts a bill as stock and input tax against the supplier, rounding either way, and a return the other way', () => {
		const bill = { taxableINR: 46_095.24, cgstINR: 1_152.38, sgstINR: 1_152.38, igstINR: 0, totalINR: 48_400 };
		expect(purchaseEntryPosting(bill)).toEqual([
			{ ledger: { role: 'stock_in_hand' }, debitPaise: 4_609_524 },
			{ ledger: { role: 'input_cgst' }, debitPaise: 115_238 },
			{ ledger: { role: 'input_sgst' }, debitPaise: 115_238 },
			{ ledger: { role: 'creditors_control' }, creditPaise: 4_840_000 },
		]);
		const up = purchaseEntryPosting({ taxableINR: 99.6, cgstINR: 0, sgstINR: 0, igstINR: 0, totalINR: 100 });
		expect(up[1]).toEqual({ ledger: { role: 'rounding_off' }, debitPaise: 40 });
		const down = purchaseEntryPosting({
			taxableINR: 95.24,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 4.76 + 0.2,
			totalINR: 100,
		});
		expect(down.slice(1, 3)).toEqual([
			{ ledger: { role: 'input_igst' }, debitPaise: 496 },
			{ ledger: { role: 'rounding_off' }, creditPaise: 20 },
		]);
		expect(purchaseReturnPosting(bill)[0]).toEqual({ ledger: { role: 'stock_in_hand' }, creditPaise: 4_609_524 });
		expect(reversed([{ ledger: { role: 'x' }, creditPaise: 5 }])).toEqual([
			{ ledger: { role: 'x' }, debitPaise: 5 },
		]);
	});

	it('takes a supplier’s refund into where it landed, against their account', () => {
		expect(supplierRefundPosting(500, { id: 'led_hdfc' })).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 50_000 },
			{ ledger: { role: 'creditors_control' }, creditPaise: 50_000 },
		]);
	});

	it('takes money into the bank account set, and refuses without one', () => {
		expect(bankLanding(set)).toEqual({ id: 'led_hdfc' });
		expect(() => bankLanding(none)).toThrow('money_lands_not_set:received_by_bank');
		expect([upiLanding(set), upiLanding(none)]).toEqual([{ id: 'led_hdfc' }, { role: 'upi_card_clearing' }]);
	});

	it('puts input tax that can’t be claimed into the stock cost', () => {
		const bill = { taxableINR: 1_000, cgstINR: 25, sgstINR: 25, igstINR: 0, totalINR: 1_050 };
		expect(billTotals(bill, true)).toBe(bill);
		expect(billTotals(bill, false)).toEqual({
			taxableINR: 1_050,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 0,
			totalINR: 1_050,
		});
	});
});

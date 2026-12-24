import { describe, expect, it } from 'vitest';

import {
	expenseBillPosting,
	expenseBillTotals,
	foreignPaymentPosting,
	inRupees,
	voucherSettledINR,
} from '../src/ledger/expense-bills';

/**
 * Brief 26 revision 10, H2: DigitalOcean's US$ 48.00 bill at ₹ 84.20, an import of services: IGST 18% under reverse
 * charge (₹ 727.49) is ours to pay and claim; the supplier is owed ₹ 4,041.60.
 */

const droplets = {
	expenseLedgerId: 'led_software',
	what: 'Droplets, November',
	sac: '998315',
	taxableINR: 0,
	gstRatePct: 18,
	credit: 'claim' as const,
	blockedClause: '',
	foreignAmount: 48,
};

describe('a bill from a supplier outside India', () => {
	it('turns each line into rupees at the bill’s rate, to the paisa', () => {
		expect(inRupees([droplets], 84.2)[0]?.taxableINR).toBe(4_041.6);
		expect(inRupees([{ ...droplets, foreignAmount: 0.333 }], 84.2)[0]?.taxableINR).toBe(28.04);
		expect(inRupees([{ ...droplets, foreignAmount: null }], 84.2)[0]?.taxableINR).toBe(0);
	});

	it('owes the supplier the taxable value only; the IGST is ours under reverse charge', () => {
		const lines = inRupees([droplets], 84.2);
		expect(expenseBillTotals(lines, true, true)).toEqual({
			taxableINR: 4_041.6,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 727.49,
			blockedTaxINR: 0,
			totalINR: 4_041.6,
		});
	});

	it('posts the expense, input tax and tax payable under reverse charge, and the supplier for the value', () => {
		const lines = inRupees([droplets], 84.2);
		const posting = expenseBillPosting({
			lines,
			locationId: 'loc_hq',
			billNumber: 'INV-2026-11-88214',
			interState: true,
			reverseCharge: true,
		});
		expect(posting.map((row) => [row.ledger, row.debitPaise ?? -(row.creditPaise ?? 0)])).toEqual([
			[{ id: 'led_software' }, 404_160],
			[{ role: 'input_gst_rcm' }, 72_749],
			[{ role: 'rcm_payable' }, -72_749],
			[{ role: 'creditors_control' }, -404_160],
		]);
	});

	it('puts blocked tax into the cost but still pays it, and posts no tax at a 0% rate', () => {
		const blocked = inRupees([{ ...droplets, credit: 'blocked' as const, blockedClause: 'b' }], 84.2);
		const posting = expenseBillPosting({
			lines: blocked,
			locationId: 'loc_hq',
			billNumber: 'B',
			interState: true,
			reverseCharge: true,
		});
		expect(posting.map((row) => [row.ledger, row.debitPaise ?? -(row.creditPaise ?? 0)])).toEqual([
			[{ id: 'led_software' }, 476_909],
			[{ role: 'rcm_payable' }, -72_749],
			[{ role: 'creditors_control' }, -404_160],
		]);
		const free = expenseBillPosting({
			lines: inRupees([{ ...droplets, gstRatePct: 0 }], 84.2),
			locationId: 'loc_hq',
			billNumber: 'B',
			interState: true,
			reverseCharge: true,
		});
		expect(free.map((row) => row.ledger)).toEqual([{ id: 'led_software' }, { role: 'creditors_control' }]);
	});
});

describe('paying a bill from abroad in its currency', () => {
	const bank = { id: 'led_hdfc' };
	const net = (rows: ReturnType<typeof foreignPaymentPosting>) =>
		rows.reduce((sum, row) => sum + (row.debitPaise ?? 0) - (row.creditPaise ?? 0), 0);

	it('settles US$ 48 at the bill’s ₹ 84.20 and books the bank’s ₹ 84.05 as a ₹ 7.20 exchange gain', () => {
		const rows = foreignPaymentPosting(4_041.6, 4_034.4, bank);
		expect(rows).toEqual([
			{ ledger: { role: 'creditors_control' }, debitPaise: 404_160 },
			{ ledger: bank, creditPaise: 403_440 },
			{ ledger: { role: 'exchange_difference' }, creditPaise: 720 },
		]);
		expect(net(rows)).toBe(0);
	});

	it('books a dearer rate as a loss, and nothing when the rates agree', () => {
		const dearer = foreignPaymentPosting(4_041.6, 4_050, bank);
		expect(dearer.at(-1)).toEqual({ ledger: { role: 'exchange_difference' }, debitPaise: 840 });
		expect(net(dearer)).toBe(0);
		expect(foreignPaymentPosting(4_041.6, 4_041.6, bank)).toHaveLength(2);
	});

	// R5-09: what paying took off the bill is what cancelling gives back, whatever the bank took. Settled at ₹8,000.
	it.each([
		['the bank took more', { amountINR: 8_300, exchangeINR: -300, tdsINR: 0 }, 8_000],
		['the bank took less', { amountINR: 7_900, exchangeINR: 100, tdsINR: 0 }, 8_000],
		['the bank took the same', { amountINR: 8_000, exchangeINR: 0, tdsINR: 0 }, 8_000],
		['a bill in rupees, with TDS', { amountINR: 13_600, exchangeINR: 0, tdsINR: 1_000 }, 14_600],
		['a voucher that keeps no difference', { amountINR: 0.1, exchangeINR: undefined, tdsINR: 0.2 }, 0.3],
	])('settles the bill by the money that left, the difference and the TDS: %s', (_how, voucher, settled) => {
		expect(voucherSettledINR(voucher)).toBe(settled);
	});
});

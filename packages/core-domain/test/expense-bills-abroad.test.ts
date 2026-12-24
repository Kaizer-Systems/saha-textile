import { describe, expect, it } from 'vitest';

import {
	expenseBillPosting,
	expenseBillTotals,
	foreignPaymentPosting,
	importRateLines,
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

/*
 * R5-32: hand-worked. ₹10,000 of software at 18% and ₹10,000 of books at 5% are ₹1,800 and ₹500 of IGST, never 18% on all
 * (₹3,600). To the paisa: ₹333.33 at 18% is ₹59.9994 → ₹60.00; twice is ₹120.00, on ₹666.66.
 */
describe('the lines an import’s self-invoice states, one for each code and rate', () => {
	const of = (sac: string, gstRatePct: number, taxableINR: number) => ({ sac, gstRatePct, taxableINR });
	it.each([
		['one service', [of('998315', 18, 4_041.6)], [['998315', 18, 4_041.6, 727.49]]],
		[
			'two rates',
			[of('998315', 18, 10_000), of('998431', 5, 10_000)],
			[
				['998315', 18, 10_000, 1_800],
				['998431', 5, 10_000, 500],
			],
		],
		[
			'the same code and rate twice',
			[of('998315', 18, 333.33), of(' 998315', 18, 333.33)],
			[['998315', 18, 666.66, 120]],
		],
		[
			'one code at two rates, and a line with no tax',
			[of('998315', 18, 0.03), of('998315', 0, 500), of('', 18, 100)],
			[
				['998315', 18, 0.03, 0.01],
				['998315', 0, 500, 0],
				['', 18, 100, 18],
			],
		],
		['nothing', [], []],
	])('%s', (_what, lines, rows) => {
		const out = importRateLines(lines);
		expect(out.map((row) => [row.code, row.ratePercent, row.taxableINR, row.taxINR])).toEqual(rows);
		// They add up to the bill's own figures.
		const totals = expenseBillTotals(
			lines.map((line) => ({
				...line,
				expenseLedgerId: 'led',
				what: 'Service',
				credit: 'claim' as const,
				blockedClause: '',
			})),
			true,
			true,
		);
		const sum = (pick: 'taxableINR' | 'taxINR') => Math.round(out.reduce((s, row) => s + row[pick] * 100, 0));
		expect(sum('taxableINR')).toBe(Math.round(totals.taxableINR * 100));
		expect(sum('taxINR')).toBe(Math.round(totals.igstINR * 100));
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

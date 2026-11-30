import { describe, expect, it } from 'vitest';

import { expenseBillPosting, expenseBillTotals, inRupees } from '../src/ledger/expense-bills';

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

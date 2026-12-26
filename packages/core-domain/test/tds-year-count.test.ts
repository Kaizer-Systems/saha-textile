import { describe, expect, it } from 'vitest';

import { beforeGst, earlierUntaxed } from '../src/ledger/tds';

/** Audit A-69: what a payment counts for against a section's limits, and what is said when the year's limit is crossed. */

describe('a payment against a section’s limits (money arithmetic)', () => {
	it('counts its share of the paper before GST, to the paisa, and money with no paper whole', () => {
		// [paid, taxable, total, counts for]
		const table: [number, number, number, number][] = [
			[33_040, 28_000, 33_040, 28_000],
			[16_520, 28_000, 33_040, 14_000],
			[100, 28_000, 33_040, 84.75],
			// No GST on the bill, a bill rounded down below its value, and a bill of nothing.
			[5_000, 5_000, 5_000, 5_000],
			[4_999, 5_000.4, 4_999, 4_999],
			[50, 0, 0, 50],
		];
		for (const [paid, taxableINR, totalINR, counts] of table)
			expect(beforeGst(paid, { taxableINR, totalINR }), `${paid} of ${totalINR}`).toBe(counts);
		expect(beforeGst(25_000, null)).toBe(25_000);
	});

	it('names the year’s earlier payments without TDS only when this one crosses the yearly limit', () => {
		const yearly = { limits: [{ per: 'year' as const, limitINR: 100_000 }], onExcess: false };
		const quote = { applies: true, ratePercent: 2 };
		const four = { baseINR: 28_000, paidThisYearINR: 84_000, taxedThisYearINR: 0 };
		// The audit's own case: four bills of ₹28,000 to one contractor, ₹560 taken where ₹2,240 is due on the whole.
		expect(earlierUntaxed(yearly, quote, four)).toEqual({
			amountINR: 84_000,
			wholeINR: 112_000,
			wholeTdsINR: 2_240,
		});
		expect(earlierUntaxed(yearly, quote, { ...four, taxedThisYearINR: 28_000 })?.amountINR).toBe(56_000);
		expect(earlierUntaxed(yearly, quote, { ...four, taxedThisYearINR: 90_000 })).toBeNull();
		expect(earlierUntaxed(yearly, quote, { ...four, paidThisYearINR: 72_000 })).toBeNull();
		expect(earlierUntaxed(yearly, { ...quote, applies: false }, four)).toBeNull();
		// Only the part above the limit is taxed, or the section is deducted once a year: nothing to catch up.
		expect(earlierUntaxed({ ...yearly, onExcess: true }, quote, four)).toBeNull();
		expect(earlierUntaxed({ ...yearly, deductAt: 'year_or_tenancy_end' }, quote, four)).toBeNull();
		expect(earlierUntaxed({ limits: [{ per: 'payment', limitINR: 1 }], onExcess: false }, quote, four)).toBeNull();
	});
});

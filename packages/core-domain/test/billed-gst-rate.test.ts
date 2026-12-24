import { describe, expect, it } from 'vitest';

import { billedGstRate, expenseBillTotals } from '../src/ledger/expense-bills';

/**
 * Money arithmetic (audit C-01, re-check NA-09): the GST rate a provider's charge was billed at is found among the
 * rates in force, as the one at which a bill line's own arithmetic gives the GST billed. It is never the two amounts
 * divided: that gave 17.99% or 18.03% on small charges, which no bill can carry.
 */
describe('the rate a charge was billed at', () => {
	const inForce = [0, 5, 18, 40];
	const cases: Array<{
		name: string;
		taxable: number;
		gst: number;
		interState: boolean;
		rate: number | null;
	}> = [
		{ name: 'an ordinary charge at 18%', taxable: 10_000, gst: 1_800, interState: true, rate: 18 },
		// 1.00 / 5.55 = 18.018%: divided, it is no rate; 18% of 5.55 is 0.999, one rupee to the paisa.
		{ name: 'a small charge whose tax divides to 18.02%', taxable: 5.55, gst: 1, interState: true, rate: 18 },
		// 0.05 / 0.28 = 17.86%; 18% of 0.28 is 0.0504, five paise.
		{ name: 'a charge of 28 paise', taxable: 0.28, gst: 0.05, interState: true, rate: 18 },
		{ name: 'a charge at 5%', taxable: 1_234.56, gst: 61.73, interState: true, rate: 5 },
		{ name: 'a charge with no GST', taxable: 500, gst: 0, interState: true, rate: 0 },
		// 18% of 100.50 is 18.09; two halves of 9.045 each rounded up make 18.10 on an in-State invoice.
		{ name: 'an in-State bill whose halves round apart', taxable: 100.5, gst: 18.1, interState: false, rate: 18 },
		{
			name: 'the same paisa on an inter-State bill fits no rate',
			taxable: 100.5,
			gst: 18.1,
			interState: true,
			rate: null,
		},
		{ name: 'a tax that is no rate of the charge', taxable: 1_000, gst: 150, interState: true, rate: null },
		{
			name: 'a rate that ended before the invoice day (12% not in force)',
			taxable: 1_000,
			gst: 120,
			interState: true,
			rate: null,
		},
	];
	it.each(cases)('$name', ({ taxable, gst, interState, rate }) => {
		expect(billedGstRate(taxable, gst, inForce, interState)).toBe(rate);
	});

	it('gives a bill whose tax is the GST billed, to the paisa, at the rate found', () => {
		for (const { taxable, gst, interState } of cases.filter((row) => row.rate !== null && row.interState)) {
			const rate = billedGstRate(taxable, gst, inForce, interState) as number;
			const totals = expenseBillTotals(
				[
					{
						taxableINR: taxable,
						gstRatePct: rate,
						credit: 'claim',
						expenseLedgerId: 'l',
						what: 'x',
						sac: '',
						blockedClause: '',
					},
				],
				interState,
			);
			expect(totals.igstINR).toBe(gst);
			expect(totals.totalINR).toBeCloseTo(taxable + gst, 2);
		}
	});

	it('prefers an exact fit over a one-paisa fit, and the lower rate when a charge of a few paise fits several', () => {
		// 2 paise: 0%, 5% and 18% all give no tax to the paisa.
		expect(billedGstRate(0.02, 0, [18, 5, 0], true)).toBe(0);
		// In-State, 18% fits exactly (18.09) and nothing else within a paisa.
		expect(billedGstRate(100.5, 18.09, inForce, false)).toBe(18);
	});
});

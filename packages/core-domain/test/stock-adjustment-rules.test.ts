import { describe, expect, it } from 'vitest';

import {
	ITC_REVERSAL_REASONS,
	adjustmentInputTaxINR,
	lostInputTaxINR,
	rateCameInAt,
	reversesInputTax,
	stockAdjustmentPosting,
} from '../src/invoicing/stock-adjustment-rules';
import { HSN_RATES } from '../src/templates/law-packs';

/** RS-HSN-RATES as shipped (owner lock 12 Dec 2026: rates are data), and the day of the document taking tax back. */
const RATES = HSN_RATES.entries;
const DAY = '2026-01-15';

/** Numbered stock adjustments (accounts brief D5, E1, E3, D9). */

describe('stock adjustments in the books', () => {
	it('takes back input tax only for a removal written off, for a loss reason', () => {
		expect(reversesInputTax('remove', 'writtenOff', 'damage')).toBe(true);
		expect(reversesInputTax('remove', undefined, 'lost_missing')).toBe(true);
		expect(reversesInputTax('remove', 'keptDamaged', 'damage')).toBe(false);
		expect(reversesInputTax('remove', 'writtenOff', 'supplier_shortage')).toBe(false);
		expect(reversesInputTax('remove', 'writtenOff', null)).toBe(false);
		expect(reversesInputTax('add', null, 'other')).toBe(false);
		expect(ITC_REVERSAL_REASONS).toContain('internal_use_sample');
	});

	it('works the input tax out on the cost (E1: ₹620 at 5% is ₹31.00)', () => {
		expect(adjustmentInputTaxINR(620, 5)).toBe(31);
		expect(adjustmentInputTaxINR(333.33, 12)).toBe(40);
		expect(adjustmentInputTaxINR(0, 5)).toBe(0);
	});

	it('moves the value out of stock into stock loss, or back for an addition', () => {
		expect(stockAdjustmentPosting('remove', 620)).toEqual([
			{ role: 'stock_loss', debitPaise: 62_000 },
			{ role: 'stock_in_hand', creditPaise: 62_000 },
		]);
		expect(stockAdjustmentPosting('add', 310)).toEqual([
			{ role: 'stock_in_hand', debitPaise: 31_000 },
			{ role: 'stock_loss', creditPaise: 31_000 },
		]);
		expect(stockAdjustmentPosting('remove', 0)).toEqual([]);
	});
});

describe('the input tax a loss takes back, at the rate the pieces came in at (audit R-04)', () => {
	it('uses the rate kept on the layer, else the HSN’s rate at the cost on the day the pieces came in', () => {
		expect(rateCameInAt('6211', { quantity: 1, unitCostINR: 1_100, inputTaxRatePct: 12 }, RATES, DAY)).toBe(12);
		expect(rateCameInAt('6211', { quantity: 1, unitCostINR: 1_100, inputTaxRatePct: 0 }, RATES, DAY)).toBe(0);
		// ₹1,100 at 12:30 am on 22 Sep 2025 (IST) is in the new band, 5%; on 21 Sep the old one, 12%.
		expect(
			rateCameInAt(
				'6211',
				{ quantity: 1, unitCostINR: 1_100, receivedAt: '2025-09-21T19:00:00.000Z' },
				RATES,
				DAY,
			),
		).toBe(5);
		expect(
			rateCameInAt(
				'6211',
				{ quantity: 1, unitCostINR: 1_100, receivedAt: '2025-09-21T06:00:00.000Z' },
				RATES,
				DAY,
			),
		).toBe(12);
		// No day and no kept rate: the band on the document's own day.
		expect(
			rateCameInAt(
				'6211',
				{ quantity: 1, unitCostINR: 2_600, inputTaxRatePct: null, receivedAt: null },
				RATES,
				DAY,
			),
		).toBe(18);
		expect(
			rateCameInAt(
				'6211',
				{ quantity: 1, unitCostINR: 2_600, inputTaxRatePct: null, receivedAt: null },
				RATES,
				'2025-06-01',
			),
		).toBe(12);
		expect(rateCameInAt('9503', { quantity: 1, unitCostINR: 10 }, RATES, DAY)).toBeNull();
	});

	it('adds each layer’s tax at its own rate, counting nothing where no rate is found', () => {
		expect(
			lostInputTaxINR(
				'6211',
				[
					{ quantity: 2, unitCostINR: 1_100, inputTaxRatePct: 12 },
					{ quantity: 1, unitCostINR: 1_100, receivedAt: '2025-10-01T06:30:00.000Z' },
				],
				RATES,
				DAY,
			),
		).toBe(264 + 55);
		expect(lostInputTaxINR('9503', [{ quantity: 3, unitCostINR: 10 }], RATES, DAY)).toBe(0);
		expect(lostInputTaxINR('6211', [], RATES, DAY)).toBe(0);
	});
});

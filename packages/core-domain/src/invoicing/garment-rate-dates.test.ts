import { describe, expect, it } from 'vitest';

import { branchInvoice } from '../locations/transfer-rules';
import { billRateFor, eitherRateArguable } from '../purchasing/purchase-entry-math';
import { HSN_RATES } from '../templates/law-packs';
import { hsnRateOn } from '../templates/law-values';

import { buildInvoiceLines } from './tax-invoice-rules';

/** RS-HSN-RATES as shipped: the bands every reader takes from data (owner lock 12 Dec 2026). */
const rates = HSN_RATES.entries;

/**
 * Audit F-08: a garment's GST rate follows the day of supply, by RS-HSN-RATES' dated entries. Until 21 Sep 2025, 5% up
 * to ₹1,000 a piece and 12% above (Notification 1/2017-CT(Rate)); from 22 Sep 2025, 5% up to ₹2,500 and 18% above
 * (Notification 9/2025).
 */
describe('garment rates by date (audit F-08)', () => {
	it('uses the old bands before 22 Sep 2025 and the new ones from that day', () => {
		expect([
			hsnRateOn(rates, '620442', 1_000, '2025-09-21'),
			hsnRateOn(rates, '620442', 1_001, '2025-09-21'),
			hsnRateOn(rates, '620442', 2_400, '2025-06-01'),
			hsnRateOn(rates, '620442', 2_400, '2025-09-22'),
			hsnRateOn(rates, '620442', 2_600, '2025-09-22'),
			hsnRateOn(rates, '540752', 9_000, '2025-06-01'),
		]).toEqual([5, 12, 12, 5, 18, 5]);
	});

	it('takes tax out of an invoice line at the rate of its day of supply', () => {
		const line = {
			lineId: 'l1',
			sku: 'KUR-1',
			title: 'Kurta',
			hsn: '620442',
			quantity: 3,
			unit: 'PCS' as const,
			lineTotalINR: 4_200,
		};
		const august = buildInvoiceLines([line], { interState: false, shippingINR: 0, on: '2025-08-01', rates });
		const october = buildInvoiceLines([line], { interState: false, shippingINR: 0, on: '2025-10-01', rates });
		expect(august.lines[0]).toMatchObject({ ratePercent: 12, taxableINR: 3_750 });
		expect(october.lines[0]).toMatchObject({ ratePercent: 5, taxableINR: 4_000 });
	});

	it('reads a supplier’s bill at the rates of its date, the arguable band included', () => {
		expect(billRateFor('620442', 1_100, false, 12, '2025-06-01', rates)).toBe(12);
		expect(billRateFor('620442', 1_100, false, 12, '2025-10-01', rates)).toBe(5);
		// ₹1,100 with GST in: at 5% it is ₹1,047.62 (above ₹1,000, so 12%); at 12% it is ₹982.14 (so 5%).
		expect(eitherRateArguable('620442', 1_100, true, 5, '2025-06-01', rates)).toBe(true);
		expect(billRateFor('620442', 1_100, true, 5, '2025-06-01', rates)).toBe(5);
		expect(eitherRateArguable('620442', 1_100, true, 5, '2025-10-01', rates)).toBe(false);
	});

	it('taxes a branch invoice at the rates of its day', () => {
		const lines = [{ sku: 'KUR-1', hsn: '620442', quantity: 2, valueINR: 2_400 }];
		expect(branchInvoice(lines, false, '2025-06-01', rates).lines[0]?.ratePercent).toBe(12);
		expect(branchInvoice(lines, false, '2025-10-01', rates).lines[0]?.ratePercent).toBe(5);
	});

	it('follows the rule data, not code: a changed band in the entries changes the rate (owner lock 12 Dec 2026)', () => {
		const moved = rates.map((entry) =>
			entry.code === '62' && entry.hsnRate && entry.from >= '2025-09-22'
				? {
						...entry,
						hsnRate: {
							...entry.hsnRate,
							aboveINR: entry.hsnRate.aboveINR === null ? null : 3_000,
							upToINR: entry.hsnRate.upToINR === null ? null : 3_000,
						},
					}
				: entry,
		);
		expect(hsnRateOn(rates, '620442', 2_600, '2025-10-01')).toBe(18);
		expect(hsnRateOn(moved, '620442', 2_600, '2025-10-01')).toBe(5);
		const line = {
			lineId: 'l',
			sku: 'K',
			title: 'K',
			hsn: '620442',
			quantity: 1,
			unit: 'PCS' as const,
			lineTotalINR: 2_600,
		};
		expect(
			buildInvoiceLines([line], { interState: false, shippingINR: 0, on: '2025-10-01', rates: moved }).lines[0]
				?.ratePercent,
		).toBe(5);
		expect(
			buildInvoiceLines([line], { interState: false, shippingINR: 0, on: '2025-10-01', rates: [] }).problems,
		).toEqual([{ lineId: 'l', problem: 'hsn_rate_missing' }]);
	});
});

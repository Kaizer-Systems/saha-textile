import { describe, expect, it } from 'vitest';

import { billRateFor, computePurchaseEntry, EITHER_RATE_NOTE, eitherRateArguable, linesNeedingReason } from '../src';
import { HSN_RATES } from '../src/templates/law-packs';

/** Bills dated after the 22 Sep 2025 bands, read against RS-HSN-RATES as shipped (owner lock: rates are data). */
const ON = '2026-01-15';
const RATES = HSN_RATES.entries;

/** Brief 26 B12: a supplier's bill whose HSN or GST rate differs from our product's needs a reason. */

const line = (over: Record<string, unknown>) => ({
	lineId: 'l1',
	soldBy: 'piece' as const,
	quantity: 1,
	unitPriceINR: 1000,
	freeOnBill: false,
	gstRatePct: 5,
	sellingPriceINR: 2000,
	lastPriceINR: null,
	hsnOnBill: null,
	productHsn: null,
	disabled: false,
	notOrdered: false,
	...over,
});

describe('a bill that differs from our product (B12)', () => {
	it('warns when the bill charges another GST rate than our product carries, and not without a known rate or tax', () => {
		const warnings = computePurchaseEntry({
			taxType: 'intra_state',
			pricesIncludeGst: false,
			freightINR: 0,
			freightGstRatePct: 0,
			roundOffINR: 0,
			printedTotalINR: null,
			itcClaimable: true,
			priceChangeWarnPct: 10,
			marginFloorPct: 0,
			lines: [
				line({ lineId: 'dupatta', gstRatePct: 12, productRatePct: 5 }),
				line({ lineId: 'saree', gstRatePct: 5, productRatePct: 5 }),
				line({ lineId: 'unknown', gstRatePct: 12, productRatePct: null }),
				line({ lineId: 'untaxed', gstRatePct: 0, productRatePct: 5 }),
				line({ lineId: 'older', gstRatePct: 12 }),
			] as never,
		}).warnings.filter((w) => w.code === 'rate_mismatch');
		expect(warnings.map((w) => [w.lineId, w.values])).toEqual([['dupatta', { rateOnBill: 12, productRatePct: 5 }]]);
	});

	it('needs a reason on each line whose HSN or rate differs, until one is given', () => {
		const lines = [
			{
				lineId: 'hsn',
				hsnOnBill: '6214',
				productHsn: '6217',
				gstRatePct: 5,
				productRatePct: 5,
				differReason: null,
			},
			{
				lineId: 'rate',
				hsnOnBill: null,
				productHsn: '6214',
				gstRatePct: 12,
				productRatePct: 5,
				differReason: '  ',
			},
			{
				lineId: 'told',
				hsnOnBill: '6214',
				productHsn: '6217',
				gstRatePct: 12,
				productRatePct: 5,
				differReason: 'Supplier’s old code',
			},
			{ lineId: 'same', hsnOnBill: '6214', productHsn: '6214', gstRatePct: 5, productRatePct: 5 },
			{ lineId: 'blank', hsnOnBill: null, productHsn: null, gstRatePct: 5 },
		];
		expect(linesNeedingReason(lines)).toEqual(['hsn', 'rate']);
	});
});

describe('the rate a supplier’s bill should carry (brief 26 B12)', () => {
	it('follows our product’s HSN at the bill’s price for a piece before GST', () => {
		// Silk is 5% at any price; a garment is 5% up to 2,500 a piece and 18% above; no HSN, no rate.
		expect(billRateFor('5007', 9_000, false, 5, ON, RATES)).toBe(5);
		expect(billRateFor('6211', 2_000, false, 5, ON, RATES)).toBe(5);
		expect(billRateFor('6211', 3_000, false, 5, ON, RATES)).toBe(18);
		expect(billRateFor(null, 2_000, false, 5, ON, RATES)).toBeNull();
		// 2,400 with 18% in is 2,033.90 before GST, and with 5% in 2,285.71: 5% is due either way, so 18% differs.
		expect(billRateFor('6211', 2_400, true, 18, ON, RATES)).toBe(5);
		expect(billRateFor('6211', 3_150, true, 5, ON, RATES)).toBe(18);
	});

	it('accepts either rate on a garment priced with GST in between 2,625 and 2,950, where neither agrees with itself (CA B8.11)', () => {
		// 2,700 with 5% in is 2,571.43 (so 18%); with 18% in, 2,288.14 (so 5%): whichever was charged stands.
		expect(billRateFor('6211', 2_700, true, 18, ON, RATES)).toBe(18);
		expect(billRateFor('6211', 2_700, true, 5, ON, RATES)).toBe(5);
		expect(eitherRateArguable('6211', 2_700, true, 5, ON, RATES)).toBe(true);
		// The band's ends: 2,625 is 2,500 at 5% (agrees); 2,950 is 2,500 at 18%, so 5%, while at 5% it is 2,809.52 (18%).
		expect(eitherRateArguable('6211', 2_625, true, 5, ON, RATES)).toBe(false);
		expect(eitherRateArguable('6211', 2_950, true, 18, ON, RATES)).toBe(true);
		expect(eitherRateArguable('6211', 2_951, true, 18, ON, RATES)).toBe(false);
		// Not without GST in the price, not for a rate the garment can't take, not without a rate at all.
		expect(eitherRateArguable('6211', 2_700, false, 18, ON, RATES)).toBe(false);
		expect(eitherRateArguable('6211', 2_700, true, 12, ON, RATES)).toBe(false);
		expect(eitherRateArguable(null, 2_700, true, 18, ON, RATES)).toBe(false);
		expect(EITHER_RATE_NOTE).toContain('B8.11');
	});
});

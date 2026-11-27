import { describe, expect, it } from 'vitest';

import { computePurchaseEntry, linesNeedingReason } from '../src';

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

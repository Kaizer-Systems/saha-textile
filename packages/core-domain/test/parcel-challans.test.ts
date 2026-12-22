import type { TaxInvoiceLine } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { parcelChallanPlan, type ChallanInvoice } from '../src/orders/parcel-challans';
import { splitTax } from '../src/invoicing/tax-invoice-rules';

const line = (lineId: string, quantity: number, totalINR: number, rate = 5, interState = false): TaxInvoiceLine => ({
	lineId,
	sku: `SKU-${lineId}`,
	title: `Saree ${lineId}`,
	hsn: '520852',
	quantity,
	unit: 'PCS',
	unitPriceINR: totalINR / quantity,
	ratePercent: rate,
	...splitTax(totalINR, rate, interState),
});

/** An invoice's totals from its lines and a delivery charge, as the invoice rules add them. */
const invoiceOf = (lines: TaxInvoiceLine[], shippingINR = 0, interState = false): ChallanInvoice => {
	const shipping = shippingINR
		? splitTax(shippingINR, Math.max(...lines.map((l) => l.ratePercent)), interState)
		: null;
	const sum = (pick: 'taxableINR' | 'cgstINR' | 'sgstINR' | 'igstINR') =>
		Math.round([...lines, ...(shipping ? [shipping] : [])].reduce((s, l) => s + l[pick] * 100, 0)) / 100;
	return {
		lines,
		shippingINR,
		taxableINR: sum('taxableINR'),
		cgstINR: sum('cgstINR'),
		sgstINR: sum('sgstINR'),
		igstINR: sum('igstINR'),
	};
};

const paise = (n: number) => Math.round(n * 100);

describe('parcelChallanPlan (picture 23)', () => {
	const invoice = invoiceOf([line('red', 1, 2500), line('maroon', 1, 2100)]);

	it('needs no challan when one parcel carries the whole invoice, or none of it', () => {
		expect(
			parcelChallanPlan(
				invoice,
				[],
				[
					{ lineId: 'red', quantity: 1 },
					{ lineId: 'maroon', quantity: 1 },
				],
			),
		).toBeNull();
		expect(parcelChallanPlan(invoice, [], [{ lineId: 'other', quantity: 1 }])).toBeNull();
	});

	it('gives each of two parcels its share, parcel 1 of 2 and 2 of 2', () => {
		const first = parcelChallanPlan(invoice, [], [{ lineId: 'red', quantity: 1 }]);
		expect(first).toMatchObject({
			parcelNo: 1,
			parcelsOf: 2,
			taxableINR: 2380.96,
			cgstINR: 59.52,
			sgstINR: 59.52,
			igstINR: 0,
			totalINR: 2500,
		});
		expect(first?.rows).toEqual([
			{
				kind: 'goods',
				lineId: 'red',
				sku: 'SKU-red',
				title: 'Saree red',
				hsn: '520852',
				quantity: 1,
				unit: 'PCS',
				ratePercent: 5,
				taxableINR: 2380.96,
				cgstINR: 59.52,
				sgstINR: 59.52,
				igstINR: 0,
				totalINR: 2500,
			},
		]);
		const second = parcelChallanPlan(
			invoice,
			[[{ lineId: 'red', quantity: 1 }]],
			[{ lineId: 'maroon', quantity: 1 }],
		);
		expect(second).toMatchObject({ parcelNo: 2, parcelsOf: 2, totalINR: 2100 });
	});

	it('shares one line by pieces so its challans add up to the line to the paisa', () => {
		const odd = invoiceOf([line('a', 3, 100.01)]);
		const p1 = parcelChallanPlan(odd, [], [{ lineId: 'a', quantity: 1 }]);
		const p2 = parcelChallanPlan(odd, [[{ lineId: 'a', quantity: 1 }]], [{ lineId: 'a', quantity: 1 }]);
		const p3 = parcelChallanPlan(
			odd,
			[[{ lineId: 'a', quantity: 1 }], [{ lineId: 'a', quantity: 1 }]],
			[{ lineId: 'a', quantity: 1 }],
		);
		expect([p1?.parcelNo, p1?.parcelsOf, p2?.parcelNo, p2?.parcelsOf, p3?.parcelNo, p3?.parcelsOf]).toEqual([
			1, 2, 2, 3, 3, 3,
		]);
		const plans = [p1, p2, p3].map((plan) => plan as NonNullable<typeof plan>);
		for (const figure of ['taxableINR', 'cgstINR', 'sgstINR', 'totalINR'] as const)
			expect(plans.reduce((sum, plan) => sum + paise(plan[figure]), 0)).toBe(paise(odd.lines[0]![figure]));
		// Each row adds up on its own too.
		for (const plan of plans)
			expect(paise(plan.taxableINR) + paise(plan.cgstINR) + paise(plan.sgstINR)).toBe(paise(plan.totalINR));
		expect(p1?.rows[0]?.quantity).toBe(1);
	});

	it('puts the invoice’s delivery charge on its first parcel only, so the challans add up to the invoice', () => {
		const withDelivery = invoiceOf([line('a', 2, 2000), line('b', 1, 999.99)], 120);
		const p1 = parcelChallanPlan(withDelivery, [], [{ lineId: 'a', quantity: 1 }]);
		const p2 = parcelChallanPlan(
			withDelivery,
			[[{ lineId: 'a', quantity: 1 }]],
			[
				{ lineId: 'a', quantity: 1 },
				{ lineId: 'b', quantity: 1 },
			],
		);
		expect(p1?.rows.map((row) => row.kind)).toEqual(['goods', 'delivery']);
		expect(p1?.rows[1]).toMatchObject({ lineId: '', title: 'Delivery charge', ratePercent: 5, totalINR: 120 });
		expect(p2?.rows.map((row) => row.kind)).toEqual(['goods', 'goods']);
		const exact = paise(withDelivery.taxableINR + withDelivery.cgstINR + withDelivery.sgstINR);
		expect(paise(p1?.totalINR ?? 0) + paise(p2?.totalINR ?? 0)).toBe(exact);
		expect(paise(p1?.taxableINR ?? 0) + paise(p2?.taxableINR ?? 0)).toBe(paise(withDelivery.taxableINR));
	});

	it('shares IGST to another State and counts only parcels that carried this invoice’s pieces', () => {
		const igst = invoiceOf([line('x', 2, 1000, 12, true)], 0, true);
		const plan = parcelChallanPlan(
			igst,
			[[{ lineId: 'other', quantity: 2 }], [{ lineId: 'x', quantity: 1 }]],
			[{ lineId: 'x', quantity: 1 }],
		);
		expect(plan).toMatchObject({ parcelNo: 2, parcelsOf: 2, cgstINR: 0, sgstINR: 0 });
		expect(paise(plan?.igstINR ?? 0) + paise(plan?.taxableINR ?? 0)).toBe(50000);
	});

	it('makes no challan for pieces already gone', () => {
		const one = invoiceOf([line('a', 1, 500), line('b', 1, 500)]);
		expect(parcelChallanPlan(one, [[{ lineId: 'a', quantity: 1 }]], [{ lineId: 'a', quantity: 1 }])).toBeNull();
	});
});

import type { TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { eInvoiceProblems } from '../src/edocs/edoc-rules';
import { DELIVERY_SAC, saleFromTaxInvoice } from '../src/invoicing/invoice-edoc';
import {
	buildInvoiceLines,
	documentQuantity,
	documentQuantityText,
	documentUnitPrice,
	invoicePosting,
	splitTax,
} from '../src/invoicing/tax-invoice-rules';
import { HSN_RATES } from '../src/templates/law-packs';

/** RS-HSN-RATES as shipped, read on a day after the 22 Sep 2025 bands (owner lock 12 Dec 2026: rates are data). */
const today = { on: '2026-01-15', rates: HSN_RATES.entries };

describe('tax invoices (accounts brief D1, D3; today’s rates until the CA confirms)', () => {
	it('rates each line by RS-HSN-RATES on its day: the chapter, the garment band, none for an HSN it lacks', () => {
		const rateOf = (hsn: string | null, lineTotalINR: number) =>
			buildInvoiceLines([{ lineId: 'a', sku: 'S', title: 'S', hsn, quantity: 1, unit: 'PCS', lineTotalINR }], {
				interState: false,
				shippingINR: 0,
				...today,
			});
		expect(rateOf('5007', 36_500).lines[0]?.ratePercent).toBe(5); // silk saree fabric
		expect(rateOf('62114200', 2_500).lines[0]?.ratePercent).toBe(5);
		expect(rateOf('62114200', 2_501).lines[0]?.ratePercent).toBe(18);
		expect(rateOf('7113', 500).problems).toEqual([{ lineId: 'a', problem: 'hsn_rate_missing' }]);
		expect(rateOf('50', 500).problems).toEqual([{ lineId: 'a', problem: 'hsn_rate_missing' }]);
	});

	it('takes tax out of tax-included prices, split CGST and SGST within the State', () => {
		const built = buildInvoiceLines(
			[
				{
					lineId: 'a',
					sku: 'KAT-1',
					title: 'Saree',
					hsn: '5007',
					quantity: 1,
					unit: 'PCS',
					lineTotalINR: 36_500,
				},
			],
			{ interState: false, shippingINR: 0, ...today },
		);
		expect(built.problems).toEqual([]);
		expect(built.lines[0]).toMatchObject({
			ratePercent: 5,
			taxableINR: 34_761.9,
			cgstINR: 869.05,
			sgstINR: 869.05,
		});
		expect(built.totals).toMatchObject({
			taxableINR: 34_761.9,
			cgstINR: 869.05,
			sgstINR: 869.05,
			igstINR: 0,
			totalINR: 36_500,
		});
	});

	it('keeps CGST and SGST the same figure when the tax has an odd paisa, the value taking the paisa (audit F-13)', () => {
		// ₹10.71 at 5%: ₹0.51 of tax. Each half is ₹0.255, so ₹0.26 each; the value is what is left.
		expect(splitTax(10.71, 5, false)).toEqual({
			taxableINR: 10.19,
			cgstINR: 0.26,
			sgstINR: 0.26,
			igstINR: 0,
			totalINR: 10.71,
		});
		// ₹1,499 at 5%: ₹35.69 each, and the three add up to the price.
		const piece = splitTax(1_499, 5, false);
		expect(piece).toMatchObject({ taxableINR: 1_427.62, cgstINR: 35.69, sgstINR: 35.69 });
		expect(Math.round((piece.taxableINR + piece.cgstINR + piece.sgstINR) * 100)).toBe(149_900);
		// To another State the tax stays one IGST figure.
		expect(splitTax(10.71, 5, true)).toEqual({
			taxableINR: 10.2,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 0.51,
			totalINR: 10.71,
		});
	});

	it('uses IGST to another State, taxes shipping at the highest rate, and rounds to the rupee', () => {
		const built = buildInvoiceLines(
			[
				{
					lineId: 'a',
					sku: 'KAT-1',
					title: 'Saree',
					hsn: '5007',
					quantity: 1,
					unit: 'PCS',
					lineTotalINR: 15_975,
				},
				{
					lineId: 'b',
					sku: 'KUR-1',
					title: 'Kurta',
					hsn: '6211',
					quantity: 1,
					unit: 'PCS',
					lineTotalINR: 3_000,
				},
			],
			{ interState: true, shippingINR: 99, ...today },
		);
		expect(built.lines.map((l) => l.ratePercent)).toEqual([5, 18]);
		expect(built.totals.cgstINR).toBe(0);
		expect(built.totals.totalINR).toBe(Math.round(built.totals.totalINR));
		expect(built.totals.totalINR).toBe(19_074);
	});

	it('refuses lines without an HSN or a known rate', () => {
		const built = buildInvoiceLines(
			[
				{ lineId: 'a', sku: 'X', title: 'X', hsn: null, quantity: 1, unit: 'PCS', lineTotalINR: 10 },
				{ lineId: 'b', sku: 'Y', title: 'Y', hsn: '7113', quantity: 1, unit: 'PCS', lineTotalINR: 10 },
			],
			{ interState: false, shippingINR: 0, ...today },
		);
		expect(built.problems).toEqual([
			{ lineId: 'a', problem: 'hsn_missing' },
			{ lineId: 'b', problem: 'hsn_rate_missing' },
		]);
	});

	it('posts a balanced entry: debtor or advance against sales, output tax and rounding; cost against stock', () => {
		const built = buildInvoiceLines(
			[{ lineId: 'a', sku: 'KAT-1', title: 'Saree', hsn: '5007', quantity: 1, unit: 'PCS', lineTotalINR: 999.4 }],
			{ interState: false, shippingINR: 0, ...today },
		);
		const rows = invoicePosting({ totals: built.totals, advanceINR: 5_000, costINR: 600 });
		const debit = rows.reduce((s, r) => s + (r.debitPaise ?? 0), 0);
		const credit = rows.reduce((s, r) => s + (r.creditPaise ?? 0), 0);
		expect(debit).toBe(credit);
		expect(rows[0]).toMatchObject({ role: 'customer_advances', debitPaise: 99_900 });
		expect(rows.find((r) => r.role === 'cost_of_goods_sold')?.debitPaise).toBe(60_000);
		const part = invoicePosting({ totals: built.totals, advanceINR: 500, costINR: 0 });
		expect(part.slice(0, 2)).toEqual([
			{ role: 'customer_advances', debitPaise: 50_000 },
			{ role: 'debtors_control', debitPaise: 49_900 },
		]);
	});

	it('writes no row of ₹0: goods a discount paid in full move only their cost, and nothing without one', () => {
		const sold = (shippingINR: number) =>
			buildInvoiceLines(
				[{ lineId: 'a', sku: 'KAT-1', title: 'Saree', hsn: '5007', quantity: 1, unit: 'PCS', lineTotalINR: 0 }],
				{ interState: false, shippingINR, ...today },
			).totals;
		const cost = [
			{ role: 'cost_of_goods_sold', debitPaise: 60_000 },
			{ role: 'stock_in_hand', creditPaise: 60_000 },
		];
		expect(sold(0).totalINR).toBe(0);
		expect(invoicePosting({ totals: sold(0), advanceINR: 0, costINR: 600 })).toEqual(cost);
		expect(invoicePosting({ totals: sold(0), advanceINR: 0, costINR: 0 })).toEqual([]);
		// The delivery paid in money is a sale as ever: ₹100 with its 5% inside.
		expect(invoicePosting({ totals: sold(100), advanceINR: 100, costINR: 600 })).toEqual([
			{ role: 'customer_advances', debitPaise: 10_000 },
			{ role: 'sales', creditPaise: 9_524 },
			{ role: 'output_cgst', creditPaise: 238 },
			{ role: 'output_sgst', creditPaise: 238 },
			...cost,
		]);
	});
});

describe('a tax invoice as an e-invoice (D1 + addendum 2)', () => {
	const party = (gstin: string | null, stateCode: string) => ({
		gstin,
		legalName: 'Party',
		line1: 'Street',
		city: 'Town',
		pin: '700124',
		stateCode,
	});
	it('sends the same lines and totals, delivery as one service line, and passes the IRP checks', () => {
		const built = buildInvoiceLines(
			[{ lineId: 'a', sku: 'S1', title: 'Saree', hsn: '5007', quantity: 2, unit: 'PCS', lineTotalINR: 21_000 }],
			{ interState: true, shippingINR: 210, ...today },
		);
		const invoice: TaxInvoice = {
			billOfSupply: false,
			extraDeliveryINR: 0,
			id: 'ti_1',
			number: 'TI/26-27/000001',
			date: '2026-11-23',
			gstRegistrationId: 'reg',
			gstin: '19DBYPS6736R1ZZ',
			locationId: 'loc',
			orderId: 'ord',
			orderNumber: 'ST-1',
			seller: { name: 'K.R. Marketing', gstin: '19DBYPS6736R1ZZ', address: 'Barasat', stateCode: '19' },
			buyer: { name: 'Rang Mahal', gstin: '27AAKFR1234M1Z2', address: 'Mumbai', stateCode: '27' },
			placeOfSupply: '27',
			interState: true,
			lines: built.lines,
			...built.totals,
			createdAt: '2026-11-23T10:00:00.000Z',
			shipmentId: 'shp_1',
			shippingINR: built.totals.shippingINR,
			ratesPendingCa: true,
			status: 'issued',
			cancellation: null,
			voucherId: null,
			createdBy: null,
		};
		const sale = saleFromTaxInvoice(invoice, {
			seller: party('19DBYPS6736R1ZZ', '19'),
			buyer: party('27AAKFR1234M1Z2', '27'),
		});
		expect(sale.lines).toHaveLength(2);
		expect(sale.lines[1]).toMatchObject({ hsn: DELIVERY_SAC, isService: true, gstRatePercent: 5, totalINR: 210 });
		expect(sale.lines.reduce((s, l) => s + Math.round(l.taxableINR * 100), 0)).toBe(
			Math.round(invoice.taxableINR * 100),
		);
		expect(sale.lines.reduce((s, l) => s + Math.round(l.igstINR * 100), 0)).toBe(Math.round(invoice.igstINR * 100));
		expect(
			eInvoiceProblems(sale, {
				lawApplies: true,
				enabledFrom: '2026-04-01',
				reportWithinDays: null,
				todayIst: '2026-11-23',
			}),
		).toEqual([]);
	});
});

describe('tax invoice edge cases (D1)', () => {
	const line = (over: Partial<Parameters<typeof buildInvoiceLines>[0][number]> = {}) => ({
		lineId: 'a',
		sku: 'S1',
		title: 'Saree',
		hsn: '5007' as string | null,
		quantity: 1,
		unit: 'PCS' as const,
		lineTotalINR: 1_050,
		...over,
	});

	it('refuses an empty parcel, and prices a line of no pieces at nothing a piece', () => {
		expect(buildInvoiceLines([], { interState: false, shippingINR: 0, ...today }).problems).toEqual([
			{ lineId: '', problem: 'no_lines' },
		]);
		const built = buildInvoiceLines([line({ quantity: 0 })], { interState: false, shippingINR: 0, ...today });
		expect(built.lines[0]?.unitPriceINR).toBe(0);
	});

	it('posts CGST and SGST in the seller’s State to a debtor, rounding either way, with no cost line when cost is unknown', () => {
		const within = buildInvoiceLines([line({ lineTotalINR: 1_050.4 })], {
			interState: false,
			shippingINR: 0,
			...today,
		});
		const down = invoicePosting({ totals: within.totals, advanceINR: 0, costINR: 0 });
		expect(down.map((r) => r.role)).toEqual([
			'debtors_control',
			'sales',
			'output_cgst',
			'output_sgst',
			'rounding_off',
		]);
		expect(down.find((r) => r.role === 'rounding_off')).toEqual({ role: 'rounding_off', debitPaise: 40 });
		const up = buildInvoiceLines([line({ lineTotalINR: 1_050.6 })], {
			interState: false,
			shippingINR: 0,
			...today,
		});
		expect(invoicePosting({ totals: up.totals, advanceINR: 0, costINR: 0 }).at(-1)).toEqual({
			role: 'rounding_off',
			creditPaise: 40,
		});
	});
});

describe('e-invoice edge cases (D1 + addendum 2)', () => {
	const party = (stateCode: string) => ({
		gstin: null,
		legalName: 'P',
		line1: 'S',
		city: 'T',
		pin: '700124',
		stateCode,
	});
	const invoiceOf = (over: Partial<TaxInvoice>): TaxInvoice => ({
		billOfSupply: false,
		extraDeliveryINR: 0,
		id: 'ti_1',
		number: 'TI/26-27/000001',
		date: '2026-11-23',
		gstRegistrationId: 'reg',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc',
		orderId: 'ord',
		orderNumber: 'ST-1',
		shipmentId: null,
		seller: { name: 'S', gstin: '19DBYPS6736R1ZZ', address: '', stateCode: '19' },
		buyer: { name: 'B', gstin: null, address: '', stateCode: '96' },
		placeOfSupply: '96',
		interState: true,
		lines: [
			{
				lineId: 'a',
				sku: 'S1',
				title: 'Cloth',
				hsn: '5208',
				// 2.5 m, kept in tenths of a metre as every metre quantity is.
				quantity: 25,
				unit: 'MTR',
				unitPriceINR: 42,
				ratePercent: 5,
				taxableINR: 1_000,
				cgstINR: 0,
				sgstINR: 0,
				igstINR: 50,
				totalINR: 1_050,
			},
		],
		shippingINR: 0,
		taxableINR: 1_000,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 50,
		roundOffINR: 0,
		totalINR: 1_050,
		ratesPendingCa: true,
		status: 'issued',
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: '2026-11-23T10:00:00.000Z',
		...over,
	});

	it('sends metres as metres, an export as an export, and no delivery line without a charge', () => {
		// The export carries IGST (no LUT), so it goes as an export with payment; one without IGST goes under a LUT.
		const sale = saleFromTaxInvoice(invoiceOf({}), { seller: party('19'), buyer: party('96') });
		expect(sale.supplyType).toBe('EXPWP');
		const underLut = saleFromTaxInvoice(invoiceOf({ igstINR: 0 }), { seller: party('19'), buyer: party('96') });
		expect(underLut.supplyType).toBe('EXPWOP');
		expect(sale.lines).toHaveLength(1);
		expect(sale.lines[0]).toMatchObject({ qty: 2.5, unit: 'm', unitPriceINR: 400 });
	});

	it('gives a line of no pieces no unit price', () => {
		const zero = invoiceOf({});
		const sale = saleFromTaxInvoice(
			{ ...zero, placeOfSupply: '27', lines: zero.lines.map((l) => ({ ...l, quantity: 0, unit: 'PCS' })) },
			{ seller: party('19'), buyer: party('27') },
		);
		expect(sale.supplyType).toBe('B2B');
		expect(sale.lines[0]).toMatchObject({ unit: 'pc', unitPriceINR: 0 });
	});
});

describe('fabric sold by the metre on documents', () => {
	it('shows metres and the rate per metre, reading the GST band on the price per metre', () => {
		const built = buildInvoiceLines(
			[{ lineId: 'f', sku: 'MUL', title: 'Mulmul', hsn: '5208', quantity: 25, unit: 'MTR', lineTotalINR: 1_050 }],
			{ interState: false, shippingINR: 0, ...today },
		);
		const line = built.lines[0]!;
		expect([line.quantity, line.unit, line.unitPriceINR, line.ratePercent]).toEqual([25, 'MTR', 42, 5]);
		expect([documentQuantity(line), documentUnitPrice(line), documentQuantityText(line)]).toEqual([
			2.5,
			420,
			'2.5 m',
		]);
		expect(documentUnitPrice({ quantity: 0, unit: 'MTR', unitPriceINR: 0, totalINR: 0 })).toBe(0);
		expect(documentQuantityText({ quantity: 3, unit: 'PCS' })).toBe('3 pc');
		expect([
			documentQuantity({ quantity: 3, unit: 'PCS' }),
			documentUnitPrice({ quantity: 3, unit: 'PCS', unitPriceINR: 500, totalINR: 1_500 }),
		]).toEqual([3, 500]);
		// A garment by the metre over ₹2,500 a metre is in the 18% band, though a tenth costs less.
		const garment = buildInvoiceLines(
			[{ lineId: 'g', sku: 'G', title: 'Made-up', hsn: '6302', quantity: 10, unit: 'MTR', lineTotalINR: 3_000 }],
			{ interState: false, shippingINR: 0, ...today },
		);
		expect(garment.lines[0]!.ratePercent).toBe(18);
	});
});

import { describe, expect, it } from 'vitest';

import { gstr1 } from '../src/gst/gstr1-rules';
import { exportDetails, exportEndorsement, invoiceCurrency, lutInForce } from '../src/invoicing/export-invoice';
import { buildInvoiceLines } from '../src/invoicing/tax-invoice-rules';
import { foreignReceiptPosting } from '../src/ledger/foreign-receipt';
import { exportOn, isExport, remittanceFigures, rupeesCredited } from '../src/shipping/export';
import { GST_LAW, HSN_RATES } from '../src/templates/law-packs';

import type { TaxInvoice } from '@saha-textile/contracts';

/** RS-HSN-RATES as shipped, read on a day after the 22 Sep 2025 bands (owner lock 12 Dec 2026: rates are data). */
const today = { on: '2026-01-15', rates: HSN_RATES.entries };

/**
 * Money from abroad and export details (locations and money brief §5–6, decision 7, approved 7 Dec 2026): all of it
 * only while export is on, so every rule here leaves today's export-off path as it was.
 */

const LUT = { arn: 'AD190326001234X', validTill: '2027-03-31' };

describe('export on or off', () => {
	it('is on only for standard export', () => {
		expect(exportOn('standardExport')).toBe(true);
		expect(exportOn('exportOffIndianInvoice')).toBe(false);
		expect(exportOn('indiaOnly')).toBe(false);
	});

	it('an export is goods going abroad while export is on', () => {
		expect(isExport('standardExport', 'IN', 'us')).toBe(true);
		expect(isExport('standardExport', 'IN', 'IN')).toBe(false);
		expect(isExport('standardExport', 'IN', null)).toBe(false);
		expect(isExport('exportOffIndianInvoice', 'IN', 'US')).toBe(false);
	});
});

describe('money from abroad in the books', () => {
	const usd = { amountSent: 1200, bankRate: 84.6125, foreignCharges: 15, ourChargesINR: 590 };

	it('works out the rupees credited as the bank does (the brief’s two examples)', () => {
		expect(rupeesCredited(usd)).toBe(99675.81);
		expect(rupeesCredited({ amountSent: 1100, bankRate: 91.25, foreignCharges: 12, ourChargesINR: 590 })).toBe(
			98690,
		);
		expect(remittanceFigures(usd)).toEqual({
			grossPaise: 10153500,
			foreignChargesPaise: 126919,
			ourChargesPaise: 59000,
			creditedPaise: 9967581,
		});
	});

	it('debits the bank with the rupees credited, the charges with their GST, and puts the gap to exchange', () => {
		// Invoice value $1,200 at ₹84.23 = ₹1,01,076, already invoiced: the customer's debt.
		const rows = foreignReceiptPosting({
			figures: remittanceFigures(usd),
			countsForINR: 101076,
			toAdvanceINR: 0,
			landed: { id: 'led_hdfc' },
		});
		expect(rows).toEqual([
			{ ledger: { id: 'led_hdfc' }, debitPaise: 9967581 },
			{ ledger: { role: 'bank_charges' }, debitPaise: 126919 + 50000 },
			{ ledger: { role: 'input_cgst' }, debitPaise: 4500 },
			{ ledger: { role: 'input_sgst' }, debitPaise: 4500 },
			{ ledger: { role: 'debtors_control' }, creditPaise: 10107600 },
			{ ledger: { role: 'exchange_difference' }, creditPaise: 45900 },
		]);
		const debit = rows.reduce((s, r) => s + (r.debitPaise ?? 0), 0);
		const credit = rows.reduce((s, r) => s + (r.creditPaise ?? 0), 0);
		expect(debit).toBe(credit);
	});

	it('a loss on the rate is a debit; an advance before the invoice; no charges, no charge rows', () => {
		const rows = foreignReceiptPosting({
			figures: remittanceFigures({ amountSent: 100, bankRate: 80, foreignCharges: 0, ourChargesINR: 0 }),
			countsForINR: 8500,
			toAdvanceINR: 8500,
			landed: { role: 'bank' },
		});
		expect(rows).toEqual([
			{ ledger: { role: 'bank' }, debitPaise: 800000 },
			{ ledger: { role: 'customer_advances' }, creditPaise: 850000 },
			{ ledger: { role: 'exchange_difference' }, debitPaise: 50000 },
		]);
	});

	it('no gap, no exchange row; part on the advance, the rest on the debt', () => {
		const rows = foreignReceiptPosting({
			figures: remittanceFigures({ amountSent: 100, bankRate: 80, foreignCharges: 0, ourChargesINR: 0 }),
			countsForINR: 8000,
			toAdvanceINR: 3000,
			landed: { role: 'bank' },
		});
		expect(rows).toEqual([
			{ ledger: { role: 'bank' }, debitPaise: 800000 },
			{ ledger: { role: 'customer_advances' }, creditPaise: 300000 },
			{ ledger: { role: 'debtors_control' }, creditPaise: 500000 },
		]);
	});
});

describe('export invoices', () => {
	it('goes out under the LUT in force that day, else paying IGST', () => {
		expect(lutInForce(LUT, '2027-03-31')).toEqual(LUT);
		expect(lutInForce(LUT, '2027-04-01')).toBeNull();
		expect(lutInForce(null, '2026-12-05')).toBeNull();
		expect(exportDetails({ lut: LUT, day: '2026-12-05', currency: 'USD', currencyRecord: null })).toEqual({
			basis: 'lut',
			lut: LUT,
			currency: 'USD',
			rateINR: null,
		});
		expect(exportDetails({ lut: undefined, day: '2026-12-05', currency: 'INR' }).basis).toBe('igst');
	});

	it('shows the order’s currency with rupees per unit; rupees carry no rate', () => {
		expect(invoiceCurrency('USD', { code: 'USD', rateFromINR: 1 / 84.23 })).toEqual({
			currency: 'USD',
			rateINR: 84.23,
		});
		expect(invoiceCurrency('USD', { code: 'USD', rateFromINR: 0.01074, inrPerUnit: 93.11 }).rateINR).toBe(93.11);
		expect(invoiceCurrency('USD', { code: 'USD', rateFromINR: 0.01074, inrPerUnit: null }).rateINR).toBe(93.1099);
		expect(invoiceCurrency('INR', { code: 'INR', rateFromINR: 1 })).toEqual({ currency: 'INR', rateINR: null });
		expect(invoiceCurrency('EUR', undefined)).toEqual({ currency: 'EUR', rateINR: null });
	});

	it('prints the endorsement Rule 46 asks for', () => {
		expect(exportEndorsement({ basis: 'lut', lut: LUT })).toBe(
			'Supply meant for export under LUT without payment of IGST (LUT ARN AD190326001234X).',
		);
		expect(exportEndorsement({ basis: 'lut', lut: null })).toBe(
			'Supply meant for export under LUT without payment of IGST.',
		);
		expect(exportEndorsement({ basis: 'igst', lut: null })).toBe('Supply meant for export with payment of IGST.');
	});

	it('under a LUT each line keeps its rate and charges no tax, delivery too', () => {
		const line = {
			lineId: 'l1',
			sku: 'S1',
			title: 'Saree',
			hsn: '50072010',
			quantity: 1,
			unit: 'PCS' as const,
			lineTotalINR: 10500,
		};
		const zero = buildInvoiceLines([line], { interState: true, shippingINR: 1050, zeroRated: true, ...today });
		expect(zero.lines[0]).toMatchObject({ ratePercent: 5, taxableINR: 10500, igstINR: 0 });
		expect(zero.totals).toMatchObject({ taxableINR: 11550, igstINR: 0, totalINR: 11550 });
		const paying = buildInvoiceLines([line], { interState: true, shippingINR: 0, ...today });
		expect(paying.lines[0]).toMatchObject({ ratePercent: 5, taxableINR: 10000, igstINR: 500 });
	});
});

describe('GSTR-1 table 6A with the shipping bill', () => {
	const exportInvoice = (id: string, igst: number): TaxInvoice => ({
		id,
		number: `TI/26-27/${id}`,
		date: '2026-12-05',
		gstRegistrationId: 'gst_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc',
		orderId: 'ord',
		orderNumber: 'ST-1',
		shipmentId: 'shp_1',
		seller: { name: 'Saha Textile', gstin: '19DBYPS6736R1ZZ', address: '', stateCode: '19' },
		buyer: { name: 'Buyer abroad', gstin: null, address: 'Main St', stateCode: '96' },
		placeOfSupply: '96',
		interState: true,
		lines: [
			{
				lineId: 'l1',
				sku: 'S1',
				title: 'Saree',
				hsn: '50072010',
				quantity: 1,
				unit: 'PCS',
				unitPriceINR: 10000 + igst,
				ratePercent: 5,
				taxableINR: 10000,
				cgstINR: 0,
				sgstINR: 0,
				igstINR: igst,
				totalINR: 10000 + igst,
			},
		],
		shippingINR: 0,
		extraDeliveryINR: 0,
		taxableINR: 10000,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: igst,
		roundOffINR: 0,
		totalINR: 10000 + igst,
		ratesPendingCa: true,
		billOfSupply: false,
		status: 'issued',
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: '2026-12-05T06:00:00.000Z',
	});
	const input = {
		gstin: '19DBYPS6736R1ZZ',
		month: '2026-12',
		invoices: [exportInvoice('000001', 0), exportInvoice('000002', 500)],
		creditNotes: [],
		debitNotes: [],
		originals: new Map(),
		hsnDigits: 6 as const,
		law: GST_LAW.entries,
		issued: [],
		documentRows: [],
	};

	it('reports the port and shipping bill for each export that has them', () => {
		const portal = gstr1({
			...input,
			shippingBills: new Map([
				['000001', { shippingBillNumber: '5512309', shippingBillDate: '2026-12-05', portCode: 'INCCU4' }],
			]),
		}).portal;
		const wopay = portal.exp.find((e) => e.exp_typ === 'WOPAY')?.inv[0];
		expect(wopay).toMatchObject({
			inum: 'TI/26-27/000001',
			sbpcode: 'INCCU4',
			sbnum: '5512309',
			sbdt: '05-12-2026',
		});
		expect(Object.keys(wopay ?? {})).toEqual(['inum', 'idt', 'val', 'sbpcode', 'sbnum', 'sbdt', 'itms']);
		const wpay = portal.exp.find((e) => e.exp_typ === 'WPAY')?.inv[0];
		expect(Object.keys(wpay ?? {})).toEqual(['inum', 'idt', 'val', 'itms']);
	});

	it('without shipping bills the file is exactly as before', () => {
		expect(JSON.stringify(gstr1(input))).toBe(JSON.stringify(gstr1({ ...input, shippingBills: new Map() })));
	});
});

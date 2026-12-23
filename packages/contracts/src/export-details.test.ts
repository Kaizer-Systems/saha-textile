import { describe, expect, it } from 'vitest';

import { GstLut, GstRegistrationWrite } from './company';
import { AdminOrderDetail, ShippedWrite } from './order-admin';
import { ForeignRemittance, ForeignRemittanceWrite, ManualPaymentWrite, ShipmentExport } from './order-payment';
import { InvoiceExport, TaxInvoice } from './tax-invoice';

const remittance = {
	currency: 'usd',
	amountSent: 1200,
	bankRate: 84.6125,
	foreignCharges: 15,
	ourChargesINR: 590,
	firaNumber: ' FIRA0098817726 ',
	firaDate: '2026-12-04',
};

describe('money from abroad (decision 7)', () => {
	it('reads the bank figures, the currency in capitals', () => {
		expect(ForeignRemittanceWrite.parse(remittance)).toEqual({
			...remittance,
			currency: 'USD',
			firaNumber: 'FIRA0098817726',
		});
	});

	it('charges default to nothing', () => {
		const { foreignCharges: _f, ourChargesINR: _o, ...bare } = remittance;
		expect(ForeignRemittanceWrite.parse(bare)).toMatchObject({ foreignCharges: 0, ourChargesINR: 0 });
	});

	it('refuses rupees, an unknown code and charges that take everything', () => {
		const codes = (value: unknown) =>
			ForeignRemittanceWrite.safeParse(value).error?.issues.map((issue) => issue.message) ?? [];
		expect(codes({ ...remittance, currency: 'INR' })).toEqual(['abroad_currency_rupees']);
		expect(codes({ ...remittance, currency: 'US$' })).toContain('abroad_currency_unknown');
		expect(codes({ ...remittance, foreignCharges: 1200 })).toEqual(['abroad_charges_too_high']);
	});

	it('rides on Record payment and is kept on the payment', () => {
		const write = ManualPaymentWrite.parse({
			method: 'bankTransfer',
			amountINR: 101076,
			reference: 'UTR HDFCR52026120400123',
			receivedOn: '2026-12-04',
			revision: 3,
			abroad: remittance,
		});
		expect(write.abroad?.currency).toBe('USD');
		expect(
			ForeignRemittance.parse({ ...remittance, currency: 'USD', rupeesCreditedINR: 99675.81 }).rupeesCreditedINR,
		).toBe(99675.81);
	});
});

describe('export details (decision 7)', () => {
	it('a parcel keeps its shipping bill and port, the port in capitals', () => {
		expect(
			ShipmentExport.parse({
				shippingBillNumber: ' 5512309 ',
				shippingBillDate: '2026-12-05',
				portCode: 'inccu4',
			}),
		).toEqual({ shippingBillNumber: '5512309', shippingBillDate: '2026-12-05', portCode: 'INCCU4' });
		expect(
			ShipmentExport.safeParse({ shippingBillNumber: '1', shippingBillDate: '2026-12-05', portCode: 'CCU' }).error
				?.issues[0]?.message,
		).toBe('export_port_code_shape');
	});

	it('Shipped takes it, and leaves it out when not sent', () => {
		const base = { courierName: 'DHL Express', trackingNumber: '4417 0981 22', shippedOn: '2026-12-05' };
		expect(ShippedWrite.parse(base).export).toBeUndefined();
		expect(
			ShippedWrite.parse({
				...base,
				export: { shippingBillNumber: '5512309', shippingBillDate: '2026-12-05', portCode: 'INCCU4' },
			}).export?.portCode,
		).toBe('INCCU4');
	});

	it('a LUT is an ARN and the day it runs to', () => {
		expect(GstLut.parse({ arn: 'ad190326001234x', validTill: '2027-03-31' })).toEqual({
			arn: 'AD190326001234X',
			validTill: '2027-03-31',
		});
		expect(GstLut.safeParse({ arn: 'AB19', validTill: '2027-03-31' }).error?.issues[0]?.message).toBe(
			'lut_arn_shape',
		);
		const write = {
			gstin: '19DBYPS6736R1ZZ',
			terms: {
				from: '2026-04-01',
				kind: 'regular',
				scheme: 'monthly',
				lastYearTurnoverINR: 0,
			},
		};
		expect('lut' in GstRegistrationWrite.parse(write)).toBe(false);
		expect(GstRegistrationWrite.parse({ ...write, lut: null }).lut).toBeNull();
	});

	it('an export invoice says how it went out; other invoices carry nothing', () => {
		const exported = InvoiceExport.parse({
			basis: 'lut',
			lut: { arn: 'AD190326001234X', validTill: '2027-03-31' },
			currency: 'USD',
			rateINR: 84.23,
		});
		expect(exported.basis).toBe('lut');
		expect(TaxInvoice.shape.export.safeParse(undefined).success).toBe(true);
		expect(AdminOrderDetail.shape.exportOn.safeParse(undefined).success).toBe(true);
	});
});

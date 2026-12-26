import { NotFoundException } from '@nestjs/common';
import { Order, ParcelChallan, Shipment, type TaxInvoice } from '@saha-textile/contracts';
import { ourBlocks, splitTax } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { ParcelChallansService } from '../src/admin-orders/parcel-challans.service';
import { deliveryChallanData } from '../src/documents/delivery-challan-print';
import { documentHtml } from '../src/documents/document-html';
import { OrderDocumentsController } from '../src/documents/order-documents.controller';

/** Order to Invoice brief, pictures 17 and 23 (approved 2026-12-22): a delivery challan with each parcel. */

const AT = new Date('2026-12-22T06:00:00.000Z');
const address = {
	fullName: 'Kaberi Dutta',
	line1: '9 Salt Lake Sector I',
	city: 'Kolkata',
	gstStateCode: '19',
	postalCode: '700064',
	country: 'IN',
};
const piece = (lineId: string, quantity: number, total: number) => ({
	lineId,
	productId: `p_${lineId}`,
	title: { en: `Saree ${lineId}` },
	sku: `SAR-${lineId}`,
	quantity,
	unitPriceINR: total / quantity,
	unitPricePaid: total / quantity,
	lineTotalINR: total,
	lineTotalPaid: total,
});
const order = (delivery: object | null = address) =>
	Order.parse({
		id: 'ord_1',
		orderNumber: 'ST-2612-531483',
		currency: 'INR',
		lines: [piece('red', 1, 2500), piece('maroon', 1, 2100)],
		subtotalINR: 4600,
		subtotalPaid: 4600,
		totalINR: 4600,
		totalPaid: 4600,
		status: 'packed',
		paymentStatus: 'paid',
		channel: 'shop',
		buyer: { kind: 'person', customerId: 'cus_1', name: 'Kaberi Dutta' },
		...(delivery ? { addresses: { billing: delivery, delivery } } : {}),
		createdAt: '2026-12-21T05:00:00.000Z',
	});
const invoiceLine = (lineId: string, total: number) => ({
	lineId,
	sku: `SAR-${lineId}`,
	title: `Saree ${lineId}`,
	hsn: '520852',
	quantity: 1,
	unit: 'PCS' as const,
	unitPriceINR: total,
	ratePercent: 5,
	...splitTax(total, 5, false),
});
const invoice = (id = 'ti_5', status: 'issued' | 'cancelled' = 'issued'): TaxInvoice =>
	({
		id,
		number: 'TI/26-27/000005',
		date: '2026-12-22',
		gstRegistrationId: 'gst_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc_barasat',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-531483',
		shipmentId: null,
		seller: { name: 'Saha Textile', gstin: '19DBYPS6736R1ZZ', address: '14 Jessore Road', stateCode: '19' },
		buyer: { name: 'Kaberi Dutta', gstin: null, address: '9 Salt Lake Sector I, Kolkata', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		lines: [invoiceLine('red', 2500), invoiceLine('maroon', 2100)],
		shippingINR: 0,
		extraDeliveryINR: 0,
		taxableINR: 4380.96,
		cgstINR: 109.52,
		sgstINR: 109.52,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 4600,
		ratesPendingCa: false,
		billOfSupply: false,
		status,
		cancellation: null,
		voucherId: null,
		createdBy: null,
		createdAt: '2026-12-22T05:00:00.000Z',
	}) as TaxInvoice;
const parcel = (id: string, lineId: string) =>
	Shipment.parse({
		id,
		orderId: 'ord_1',
		number: `ST-2612-531483/${id.toUpperCase()}`,
		lineIds: [lineId],
		pieces: [{ lineId, quantity: 1 }],
		mode: 'manual',
		courierName: 'Delhivery',
		trackingNumber: 'DLV4471903',
		shippedOn: '2026-12-22',
		createdBy: 'adm_1',
		createdAt: AT.toISOString(),
	});

function service(listed: TaxInvoice[], months: { reportedIn?: string; taxIn?: string } = {}) {
	const issued: unknown[][] = [];
	const monthsFor = vi.fn(async (..._asked: unknown[]) => months);
	let n = 0;
	const made = new ParcelChallansService(
		{ listForOrder: async () => listed } as never,
		{
			issue: async (...args: unknown[]) => (issued.push(args), `DC/26-27/00000${(n += 1)}`),
		} as never,
		{ monthsFor } as never,
	);
	return { made, issued, monthsFor };
}

describe('ParcelChallansService', () => {
	it('issues parcel 1 of 2 from the invoice’s GSTIN, with its share and the courier', async () => {
		const { made, issued } = service([invoice('ti_0', 'cancelled'), invoice()]);
		const challans = await made.issue(
			{ order: order(), shipment: parcel('p1', 'red'), earlier: [], invoice: null, at: AT },
			{ tx: 1 } as never,
		);
		expect(issued).toEqual([
			[
				'deliveryChallan',
				{
					date: '2026-12-22',
					gstRegistrationId: 'gst_wb',
					holder: { kind: 'parcelChallan', id: challans[0]?.id },
					by: null,
				},
				{ tx: 1 },
			],
		]);
		expect(challans).toHaveLength(1);
		expect(ParcelChallan.parse(challans[0])).toMatchObject({
			number: 'DC/26-27/000001',
			date: '2026-12-22',
			invoiceId: 'ti_5',
			invoiceNumber: 'TI/26-27/000005',
			invoiceDate: '2026-12-22',
			locationId: 'loc_barasat',
			gstRegistrationId: 'gst_wb',
			parcelNo: 1,
			parcelsOf: 2,
			courierName: 'Delhivery',
			trackingNumber: 'DLV4471903',
			sentTo: ['Kaberi Dutta', '9 Salt Lake Sector I, Kolkata, 700064', 'West Bengal (19)'],
			taxableINR: 2380.96,
			cgstINR: 59.52,
			sgstINR: 59.52,
			totalINR: 2500,
		});
		expect(challans[0]?.id).toMatch(/^dc_/);
	});

	it('says which GSTR-1 lists it when its parcel is keyed after its month’s was closed', async () => {
		const { made, issued, monthsFor } = service([invoice()], { reportedIn: '2027-01', taxIn: '2027-01' });
		const context = { tx: 1 } as never;
		const challans = await made.issue(
			{ order: order(), shipment: parcel('p1', 'red'), earlier: [], invoice: null, at: AT },
			context,
		);
		// Asked in the parcel's own transaction, for the challan's own day under the invoice's GSTIN.
		expect(monthsFor.mock.calls).toEqual([['gst_wb', '2026-12-22', context]]);
		expect(issued[0]?.[1]).toEqual({
			date: '2026-12-22',
			gstRegistrationId: 'gst_wb',
			holder: { kind: 'parcelChallan', id: challans[0]?.id },
			by: null,
			reportedIn: '2027-01',
		});
		// The challan keeps the day the goods left: only the register says where it is reported.
		expect(challans[0]?.date).toBe('2026-12-22');
	});

	it('is never dated before the invoice whose pieces it carries (rule 55(5))', async () => {
		const { made, issued } = service([invoice()]);
		const challans = await made.issue(
			{
				order: order(),
				shipment: parcel('p1', 'red'),
				earlier: [],
				invoice: null,
				at: new Date('2026-12-20T06:00:00.000Z'),
				by: 'adm_1',
			},
			{} as never,
		);
		expect(challans[0]?.date).toBe('2026-12-22');
		expect(issued[0]?.[1]).toMatchObject({ date: '2026-12-22', by: 'adm_1' });
	});

	it('reads the invoice this dispatch made even before a read shows it, once', async () => {
		const fresh = service([]);
		const second = await fresh.made.issue(
			{
				order: order(),
				shipment: parcel('p2', 'maroon'),
				earlier: [parcel('p1', 'red')],
				invoice: invoice(),
				at: AT,
			},
			{} as never,
		);
		expect(second.map((c) => [c.parcelNo, c.parcelsOf, c.totalINR])).toEqual([[2, 2, 2100]]);
		const listed = service([invoice()]);
		const once = await listed.made.issue(
			{ order: order(), shipment: parcel('p1', 'red'), earlier: [], invoice: invoice(), at: AT },
			{} as never,
		);
		expect(once).toHaveLength(1);
	});

	it('issues none when one parcel carries the whole invoice', async () => {
		const { made, issued } = service([invoice()]);
		const whole = Shipment.parse({
			...parcel('p1', 'red'),
			lineIds: ['red', 'maroon'],
			pieces: [
				{ lineId: 'red', quantity: 1 },
				{ lineId: 'maroon', quantity: 1 },
			],
		});
		expect(
			await made.issue({ order: order(), shipment: whole, earlier: [], invoice: null, at: AT }, {} as never),
		).toEqual([]);
		expect(issued).toEqual([]);
	});

	it('sends it to the delivery address abroad, or to the invoice’s buyer when the order has none', async () => {
		const abroad = { ...address, gstStateCode: undefined, state: 'England', country: 'GB' };
		const far = await service([invoice()]).made.issue(
			{ order: order(abroad), shipment: parcel('p1', 'red'), earlier: [], invoice: null, at: AT },
			{} as never,
		);
		expect(far[0]?.sentTo).toEqual(['Kaberi Dutta', '9 Salt Lake Sector I, Kolkata, 700064', 'England, GB']);
		const none = await service([invoice()]).made.issue(
			{ order: order(null), shipment: parcel('p1', 'red'), earlier: [], invoice: null, at: AT },
			{} as never,
		);
		expect(none[0]?.sentTo).toEqual(['Kaberi Dutta', '9 Salt Lake Sector I, Kolkata', 'West Bengal (19)']);
		const export96 = { ...invoice(), buyer: { ...invoice().buyer, stateCode: '96' } } as TaxInvoice;
		const out = await service([export96]).made.issue(
			{ order: order(null), shipment: parcel('p1', 'red'), earlier: [], invoice: null, at: AT },
			{} as never,
		);
		expect(out[0]?.sentTo.at(-1)).toBe('Outside India (96)');
		const odd = { ...address, gstStateCode: '00' };
		const unknown = await service([invoice()]).made.issue(
			{ order: order(odd), shipment: parcel('p1', 'red'), earlier: [], invoice: null, at: AT },
			{} as never,
		);
		expect(unknown[0]?.sentTo.at(-1)).toBe('00 (00)');
	});
});

const challan = (patch: Partial<ParcelChallan> = {}): ParcelChallan =>
	ParcelChallan.parse({
		id: 'dc_1',
		number: 'DC/26-27/000001',
		date: '2026-12-22',
		invoiceId: 'ti_5',
		invoiceNumber: 'TI/26-27/000005',
		invoiceDate: '2026-12-22',
		locationId: 'loc_barasat',
		gstRegistrationId: 'gst_wb',
		parcelNo: 1,
		parcelsOf: 2,
		courierName: 'Delhivery',
		trackingNumber: 'DLV4471903',
		sentTo: ['Kaberi Dutta', '9 Salt Lake Sector I, Kolkata, 700064', 'West Bengal (19)'],
		interState: false,
		rows: [
			{
				lineId: 'red',
				sku: 'BNRS-RED-03',
				title: 'Red Banarasi Silk Saree',
				hsn: '520852',
				quantity: 1,
				ratePercent: 5,
				taxableINR: 2380.96,
				cgstINR: 59.52,
				sgstINR: 59.52,
				igstINR: 0,
				totalINR: 2500,
			},
		],
		taxableINR: 2380.96,
		cgstINR: 59.52,
		sgstINR: 59.52,
		igstINR: 0,
		totalINR: 2500,
		...patch,
	});
const seller = { name: 'Saha Textile', lines: ['K.R. Marketing', '14 Jessore Road, Barasat, 700124'] };

describe('the delivery challan’s print (picture 23)', () => {
	it('names the invoice, the parcel, the courier and this parcel’s share', () => {
		const data = deliveryChallanData({ createdAt: AT.toISOString() }, challan(), seller);
		expect(data).toMatchObject({
			doc: 'deliveryChallan',
			title: 'Delivery challan',
			number: 'DC/26-27/000001',
			date: '22 Dec 2026',
			issuedAt: AT.toISOString(),
			values: {
				challanNo: 'DC/26-27/000001',
				date: '22 Dec 2026',
				purpose: 'Part of tax invoice TI/26-27/000005 · parcel 1 of 2',
				transport: 'Delhivery · DLV4471903',
			},
			parties: { consignee: { heading: 'Sent to', lines: challan().sentTo } },
		});
		expect(data.rows?.[0]).toMatchObject({
			cells: { index: '1', item: 'Red Banarasi Silk Saree', hsn: '520852', qty: '1 pc', value: '₹2,500.00' },
			sku: 'BNRS-RED-03',
		});
		expect(data.totals?.['totals']).toEqual([
			{ label: 'Taxable value', value: '₹2,380.96' },
			{ label: 'CGST 2.5%', value: '₹59.52' },
			{ label: 'SGST 2.5%', value: '₹59.52' },
			{ label: 'This parcel’s share of the invoice', value: '₹2,500.00' },
		]);
		const html = documentHtml({ name: 'Standard A4', paper: 'a4', blocks: ourBlocks('deliveryChallan') }, data, {
			logoSrc: null,
			themeColor: '#0e6b5c',
			fontFaces: '',
		});
		expect(html).toContain('Part of tax invoice TI/26-27/000005 · parcel 1 of 2');
		expect(html).toContain('This parcel’s share of the invoice');
	});

	it('prints a rate each, IGST to another State, the delivery charge, and no tax a bill of supply or a LUT left out', () => {
		const row = challan().rows[0]!;
		const delivery = {
			...row,
			kind: 'delivery' as const,
			lineId: '',
			sku: '',
			title: 'Delivery charge',
			hsn: '',
			quantity: 0,
			ratePercent: 12,
			taxableINR: 107.14,
			cgstINR: 6.43,
			sgstINR: 6.43,
			totalINR: 120,
		};
		const two = deliveryChallanData(
			{ createdAt: AT.toISOString() },
			challan({ rows: [row, delivery], trackingNumber: '' }),
			seller,
		);
		expect(two.values['transport']).toBe('Delhivery');
		expect(two.rows).toHaveLength(1);
		expect(two.totals?.['totals']?.map((t) => t.label)).toEqual([
			'Taxable value',
			'CGST 2.5%',
			'SGST 2.5%',
			'CGST 6%',
			'SGST 6%',
			'Delivery (incl. GST)',
			'This parcel’s share of the invoice',
		]);
		const igst = { ...row, cgstINR: 0, sgstINR: 0, igstINR: 119.04 };
		const zero = { ...row, lineId: 'x', ratePercent: 12, cgstINR: 0, sgstINR: 0, igstINR: 0 };
		expect(
			deliveryChallanData(
				{ createdAt: AT.toISOString() },
				challan({ interState: true, rows: [igst, zero] }),
				seller,
			).totals?.['totals']?.map((t) => t.label),
		).toEqual(['Taxable value', 'IGST 5%', 'This parcel’s share of the invoice']);
		expect(
			deliveryChallanData({ createdAt: AT.toISOString() }, challan({ billOfSupply: true }), seller).totals?.[
				'totals'
			]?.map((t) => t.label),
		).toEqual(['Taxable value', 'This parcel’s share of the invoice']);
	});
});

describe('GET admin/orders/:id/delivery-challans/:challanId', () => {
	const reply = () => {
		const out = { headers: {} as Record<string, string>, body: null as unknown };
		const chain = {
			header: (name: string, value: string) => ((out.headers[name] = value), chain),
			send: (body: unknown) => ((out.body = body), chain),
		};
		return { out, chain: chain as never };
	};
	const formats = {
		sellerOf: vi.fn(async () => seller),
		renderActive: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
	};
	const shipments = [parcel('p0', 'red'), Shipment.parse({ ...parcel('p1', 'red'), challans: [challan()] })];
	const controller = (found: unknown) =>
		new OrderDocumentsController(
			formats as never,
			{ findById: async () => found } as never,
			{} as never,
			{} as never,
			{ listByOrder: async () => shipments } as never,
		);

	it('refuses an order or a challan it can’t find', async () => {
		await expect(controller(null).deliveryChallan('ord_x', 'dc_1', reply().chain)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		await expect(controller({ id: 'ord_1' }).deliveryChallan('ord_1', 'dc_9', reply().chain)).rejects.toThrow(
			'delivery_challan_not_found',
		);
	});

	it('prints it headed by the place the parcel left from, named by its number', async () => {
		const sent = reply();
		await controller({ id: 'ord_1' }).deliveryChallan('ord_1', 'dc_1', sent.chain);
		expect(formats.sellerOf).toHaveBeenCalledWith({
			doc: 'deliveryChallan',
			id: 'dc_1',
			locationId: 'loc_barasat',
			registrationId: 'gst_wb',
			issuedAt: AT.toISOString(),
		});
		expect(formats.renderActive).toHaveBeenCalledWith(
			'deliveryChallan',
			expect.objectContaining({ number: 'DC/26-27/000001' }),
		);
		expect(sent.out.headers['Content-Disposition']).toBe('inline; filename="DC-26-27-000001 delivery challan.pdf"');
		expect(sent.out.headers['Content-Type']).toBe('application/pdf');
		expect(sent.out.body).toBeInstanceOf(Buffer);
	});
});

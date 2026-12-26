import type { Order, TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { billedAddressOf, invoiceAddressText, shippedAddressOf } from '../src/invoicing/invoice-addresses';
import { buildEInvoiceJson, buildEWayBillJson, type EDocParty } from '../src/edocs/edoc-rules';
import { eDocBuyerOf, saleFromTaxInvoice } from '../src/invoicing/invoice-edoc';

type Held = NonNullable<Order['addresses']>['delivery'];
const exportOff = { abroadPolicy: 'exportOffIndianInvoice', homeCountry: 'IN' } as const;
const indiaOnly = { ...exportOff, abroadPolicy: 'indiaOnly' } as const;
const exportSales = { ...exportOff, abroadPolicy: 'standardExport' } as const;

const surat: Held = {
	fullName: 'Rang Mahal Textiles',
	line1: '14 Ring Road',
	line2: 'Second floor',
	city: 'Surat',
	state: 'Gujarat',
	postalCode: '395002',
	gstStateCode: '24',
	country: 'IN',
	countryCode: 'IN',
	savedAddressId: null,
};
const jaipur: Held = {
	...surat,
	fullName: 'Rang Mahal, Jaipur store',
	line1: '7 Johari Bazaar',
	line2: undefined,
	city: 'Jaipur',
	state: 'Rajasthan',
	postalCode: '302003',
	gstStateCode: '08',
};
const london: Held = {
	...surat,
	line1: '3 Drummond Street',
	line2: undefined,
	city: 'London',
	state: 'Greater London',
	postalCode: 'NW1 2HP',
	gstStateCode: undefined,
	country: 'GB',
	countryCode: 'GB',
};
const orderOf = (
	billing: Held | undefined,
	delivery: Held,
	more: Record<string, unknown> = {},
	gstin: string | null = '24AAKFR1234M1Z2',
) => ({ buyer: { gstin }, addresses: { billing, delivery, ...more } }) as unknown as Pick<Order, 'addresses' | 'buyer'>;

const suratKept = {
	name: 'Rang Mahal Textiles',
	line1: '14 Ring Road',
	line2: 'Second floor',
	city: 'Surat',
	postalCode: '395002',
	stateCode: '24',
};
const jaipurKept = {
	name: 'Rang Mahal, Jaipur store',
	line1: '7 Johari Bazaar',
	line2: null,
	city: 'Jaipur',
	postalCode: '302003',
	stateCode: '08',
};

describe('the two addresses of a tax invoice', () => {
	it('a business billed in one State and delivered to in another: each address whole', () => {
		const order = orderOf(surat, jaipur);
		expect(billedAddressOf(order, exportOff)).toEqual({ status: 'found', address: suratKept, exporting: false });
		expect(shippedAddressOf(order, suratKept, 'IN')).toEqual(jaipurKept);
	});

	it('the same place twice has no second address, however it was typed and whoever is named there', () => {
		const again = { ...surat, fullName: 'Reena Shah', line1: ' 14  RING road ', city: 'surat' };
		expect(shippedAddressOf(orderOf(surat, again), suratKept, 'IN')).toBeNull();
		expect(shippedAddressOf(orderOf(surat, { ...surat, line2: 'Third floor' }), suratKept, 'IN')).not.toBeNull();
	});

	it('a person’s own parcel to another State is billed where it goes (CA B1.1), so there is no second address', () => {
		const order = orderOf(surat, { ...jaipur, fullName: surat.fullName }, {}, null);
		const billed = { ...jaipurKept, name: 'Rang Mahal Textiles' };
		expect(billedAddressOf(order, exportOff)).toMatchObject({ address: billed });
		expect(shippedAddressOf(order, billed, 'IN')).toBeNull();
	});

	it('reads the State from its name when no code was kept, and says when it knows none', () => {
		const named = { ...surat, gstStateCode: undefined };
		expect(billedAddressOf(orderOf(named, jaipur), exportOff)).toMatchObject({ address: suratKept });
		const unnamed = { ...named, state: undefined };
		expect(billedAddressOf(orderOf(unnamed, jaipur), exportOff)).toMatchObject({ address: { stateCode: null } });
		const awayUnnamed = { ...jaipur, gstStateCode: undefined, state: 'Rajputana' };
		expect(shippedAddressOf(orderOf(surat, awayUnnamed), suratKept, 'IN')).toEqual({
			...jaipurKept,
			stateCode: null,
		});
	});

	it('a parcel abroad under export off is billed at an address in India, and names no second one (CA B3.2)', () => {
		const order = orderOf(surat, london);
		expect(billedAddressOf(order, exportOff)).toMatchObject({ address: suratKept, exporting: false });
		expect(shippedAddressOf(order, suratKept, 'IN')).toBeNull();
		// Both abroad: the address in India given at checkout, unless staff added one; else the invoice waits.
		const given = { ...jaipur, gstStateCode: undefined };
		expect(billedAddressOf(orderOf(london, london, { addressInIndia: given }), exportOff)).toMatchObject({
			address: jaipurKept,
		});
		const staff = { source: 'staff', address: surat };
		expect(
			billedAddressOf(orderOf(london, london, { addressInIndia: given, invoice: staff }), exportOff),
		).toMatchObject({ address: { city: 'Surat', stateCode: '24' } });
		expect(billedAddressOf(orderOf(london, london, { invoice: { source: 'none' } }), exportOff)).toEqual({
			status: 'refused',
			problem: 'invoice_address_needed',
		});
		expect(billedAddressOf(order, indiaOnly)).toEqual({ status: 'refused', problem: 'delivery_abroad' });
	});

	it('under standard export goods going abroad are billed where they go, and goods at home as any sale', () => {
		expect(billedAddressOf(orderOf(surat, london), exportSales)).toMatchObject({
			address: { city: 'London', postalCode: 'NW1 2HP', stateCode: '96' },
			exporting: true,
		});
		expect(billedAddressOf(orderOf(surat, jaipur), exportSales)).toMatchObject({
			address: suratKept,
			exporting: false,
		});
	});

	it('an order from before addresses, or before billing or all their parts were kept', () => {
		expect(billedAddressOf({ addresses: undefined, buyer: undefined }, exportOff)).toEqual({ status: 'none' });
		expect(shippedAddressOf({ addresses: undefined }, suratKept, 'IN')).toBeNull();
		expect(billedAddressOf(orderOf(undefined, surat), exportOff)).toMatchObject({ address: suratKept });
		const bare = { buyer: undefined, addresses: { delivery: { fullName: 'Reena Shah' } } } as unknown as Pick<
			Order,
			'addresses' | 'buyer'
		>;
		expect(billedAddressOf(bare, exportOff)).toEqual({
			status: 'found',
			address: { name: 'Reena Shah', line1: '', line2: null, city: '', postalCode: '', stateCode: null },
			exporting: false,
		});
	});

	it('prints on one line, without the parts it lacks', () => {
		expect(invoiceAddressText(suratKept)).toBe('14 Ring Road, Second floor, Surat, 395002');
		expect(invoiceAddressText({ ...jaipurKept, postalCode: '' })).toBe('7 Johari Bazaar, Jaipur');
	});
});

describe('the buyer of an e-invoice and an e-way bill', () => {
	const kolkata: Held = {
		...surat,
		fullName: 'Reena Shah',
		line1: '5 Zoo Road',
		line2: undefined,
		city: 'Kolkata',
		state: 'West Bengal',
		postalCode: '700 045',
		gstStateCode: '19',
	};
	/** What stands in a block for each address: its street, place, PIN and State. */
	const whole = (held: Held, stateCode: string) =>
		[held.line1, held.line2 ?? null, held.city, held.postalCode.replaceAll(' ', ''), stateCode].join(' | ');
	// Goods sent abroad as an export are billed to 96; a place abroad on a sale at home has no State at all.
	const known = [
		whole(surat, '24'),
		whole(jaipur, '08'),
		whole(kolkata, '19'),
		whole(london, '96'),
		whole(london, ''),
	];

	it('no block ever mixes two addresses, whoever buys, wherever it is billed and sent, new invoice or old', () => {
		const held = [surat, jaipur, kolkata, london];
		const seen = new Set<string>();
		const cases = [exportOff, indiaOnly, exportSales].flatMap((settings) =>
			['24AAKFR1234M1Z2', null].flatMap((gstin) =>
				held.flatMap((billing) => held.map((delivery) => ({ settings, gstin, billing, delivery }))),
			),
		);
		for (const { settings, gstin, billing, delivery } of cases) {
			const order = orderOf(billing, delivery, { addressInIndia: kolkata }, gstin);
			const billed = billedAddressOf(order, settings);
			// Only "India only" refuses, and only a parcel abroad.
			expect(billed.status).toBe(settings === indiaOnly && delivery === london ? 'refused' : 'found');
			if (billed.status !== 'found') continue;
			const { address } = billed;
			// As the invoice is issued: with no State known, in the seller's.
			const invoice = {
				buyer: { name: 'Rang Mahal Textiles LLP', gstin, address: '', stateCode: '24' },
				placeOfSupply: address.stateCode ?? '19',
			};
			const blocks = (keeps: object) => {
				const named = eDocBuyerOf({ ...invoice, ...keeps }, order, settings);
				const text = (party: EDocParty | null) =>
					party && [party.line1, party.line2, party.city, party.pin, party.stateCode].join(' | ');
				return named && { buyer: text(named.buyer), shipTo: text(named.shipTo) };
			};
			const shipped = shippedAddressOf(order, address, 'IN');
			const now = blocks({ billedTo: address, ...(shipped ? { shippedTo: shipped } : {}) });
			expect(known).toContain(now?.buyer);
			expect(now?.buyer?.endsWith(` ${address.stateCode ?? ''}`)).toBe(true);
			// The parcel's own address, whole, when it is another one in India; none for a parcel abroad.
			const goesTo = delivery === london ? null : known[held.indexOf(delivery)];
			expect(now?.shipTo).toBe(goesTo === now?.buyer ? null : goesTo);
			// An invoice from before both were kept: the same two blocks, or nothing at all.
			expect(blocks({})).toEqual(address.stateCode ? now : null);
			seen.add(now?.buyer ?? '');
		}
		expect([...seen].sort()).toEqual([...known].sort());
	});

	it('takes the invoice’s own copy first, and an older invoice’s address only in the invoice’s own State', () => {
		const buyer = { name: 'Rang Mahal Textiles LLP', gstin: null, address: '', stateCode: '24' };
		const contact = { mobile: { number: '9830012345' }, email: 'a@b.test', gstin: '24AAKFR1234M1Z2' };
		const order = { ...orderOf(surat, jaipur), buyer: contact } as never;
		const at = (invoice: object) => eDocBuyerOf({ buyer, ...invoice } as never, order, exportOff);
		expect(at({ placeOfSupply: '24' })?.buyer).toEqual({
			gstin: null,
			legalName: 'Rang Mahal Textiles LLP',
			line1: '14 Ring Road',
			line2: 'Second floor',
			city: 'Surat',
			pin: '395002',
			stateCode: '24',
			phone: '9830012345',
			email: 'a@b.test',
		});
		expect(at({ placeOfSupply: '08' })).toBeNull();
		expect(at({ placeOfSupply: '08', billedTo: jaipurKept })?.buyer).toMatchObject({
			city: 'Jaipur',
			pin: '302003',
		});
		// It keeps no second address, so there is none, whatever the order says now; an older invoice reads the order.
		expect(at({ placeOfSupply: '24', billedTo: suratKept })?.shipTo).toBeNull();
		expect(at({ placeOfSupply: '24' })?.shipTo).toEqual({
			gstin: null,
			legalName: 'Rang Mahal, Jaipur store',
			line1: '7 Johari Bazaar',
			line2: null,
			city: 'Jaipur',
			pin: '302003',
			stateCode: '08',
		});
		// No State was known when it was made: the block says so, and the check before sending refuses it.
		expect(at({ placeOfSupply: '19', billedTo: { ...jaipurKept, stateCode: null } })?.buyer.stateCode).toBe('');
		const bare = { addresses: undefined, buyer: undefined };
		expect(eDocBuyerOf({ buyer, placeOfSupply: '24' }, bare, exportOff)).toBeNull();
		expect(eDocBuyerOf({ buyer, placeOfSupply: '24', billedTo: suratKept }, bare, exportOff)?.buyer).toMatchObject({
			phone: null,
			email: null,
		});
	});

	it('sends both documents billed to one State and shipped to another, with the invoice’s own tax', () => {
		const order = orderOf(surat, jaipur);
		const ours = {
			gstin: '19DBYPS6736R1ZZ',
			legalName: 'K.R. Marketing',
			line1: 'KB Basu Road',
			city: 'Barasat',
			pin: '700124',
			stateCode: '19',
		};
		const documents = (over: object) => {
			// ₹21,000 with 5% inside: ₹20,000 and ₹1,000 of IGST, West Bengal to Gujarat.
			const invoice = {
				id: 'ti_1',
				number: 'TI/26-27/000001',
				date: '2026-11-23',
				gstRegistrationId: 'reg_wb',
				gstin: ours.gstin,
				locationId: 'loc_bar',
				orderId: 'ord_1',
				orderNumber: 'ST-2611-482207',
				seller: { name: 'K.R. Marketing', gstin: ours.gstin, address: 'Barasat', stateCode: '19' },
				buyer: { name: 'Rang Mahal Textiles LLP', gstin: '24AAKFR1234M1Z2', address: 'Surat', stateCode: '24' },
				placeOfSupply: '24',
				interState: true,
				lines: [
					{
						lineId: 'a',
						sku: 'S1',
						title: 'Saree',
						hsn: '5007',
						quantity: 1,
						unitPriceINR: 21_000,
						ratePercent: 5,
						taxableINR: 20_000,
						cgstINR: 0,
						sgstINR: 0,
						igstINR: 1_000,
						totalINR: 21_000,
					},
				],
				taxableINR: 20_000,
				cgstINR: 0,
				sgstINR: 0,
				igstINR: 1_000,
				roundOffINR: 0,
				totalINR: 21_000,
				shippingINR: 0,
				...over,
			} as unknown as TaxInvoice;
			const named = eDocBuyerOf(invoice, order, exportOff);
			const sale = saleFromTaxInvoice(invoice, {
				seller: ours,
				buyer: named?.buyer ?? ours,
				shipTo: named?.shipTo,
			});
			const partB = { mode: 'road', vehicleNo: 'WB02AK4410', vehicleType: 'regular', distanceKm: 1500 };
			return [buildEInvoiceJson(sale), buildEWayBillJson(sale, partB as never)] as const;
		};
		const [eInvoice, eWayBill] = documents({ billedTo: suratKept, shippedTo: jaipurKept });
		expect(eInvoice).toMatchObject({
			BuyerDtls: {
				Gstin: '24AAKFR1234M1Z2',
				Addr1: '14 Ring Road',
				Loc: 'Surat',
				Pin: 395002,
				Stcd: '24',
				Pos: '24',
			},
			ShipDtls: {
				Gstin: 'URP',
				LglNm: 'Rang Mahal, Jaipur store',
				Addr1: '7 Johari Bazaar',
				Loc: 'Jaipur',
				Pin: 302003,
				Stcd: '08',
			},
			ValDtls: { AssVal: 20_000, IgstVal: 1_000, CgstVal: 0, SgstVal: 0, TotInvVal: 21_000 },
		});
		// Billed to Gujarat (24), moving to Rajasthan (8): the government's transaction type 2, bill to and ship to.
		expect(eWayBill).toMatchObject({
			toGstin: '24AAKFR1234M1Z2',
			toTrdName: 'Rang Mahal Textiles LLP',
			toAddr1: '7 Johari Bazaar',
			toPlace: 'Jaipur',
			toPincode: 302003,
			toStateCode: 24,
			actToStateCode: 8,
			transactionType: 2,
			totalValue: 20_000,
			igstValue: 1_000,
			cgstValue: 0,
			totInvValue: 21_000,
		});
		// Shipped where it is billed: no "Ship to", an ordinary movement, and the very same tax.
		const [plainInvoice, plainBill] = documents({ billedTo: suratKept });
		expect(plainInvoice).not.toHaveProperty('ShipDtls');
		expect(plainInvoice['BuyerDtls']).toEqual(eInvoice['BuyerDtls']);
		expect(plainInvoice['ValDtls']).toEqual(eInvoice['ValDtls']);
		expect(plainBill).toMatchObject({
			toPincode: 395002,
			toStateCode: 24,
			actToStateCode: 24,
			transactionType: 1,
			igstValue: 1_000,
		});
	});
});

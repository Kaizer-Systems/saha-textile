import type { Order } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { billedAddressOf, invoiceAddressText, shippedAddressOf } from '../src/invoicing/invoice-addresses';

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

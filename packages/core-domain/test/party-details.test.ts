import type { Business, Order, OrderAddress, Supplier } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	accountsContact,
	businessOn,
	businessOnRecord,
	orderAt,
	orderForBuyer,
	partyFields,
	type PartyFields,
	supplierOnRecord,
} from '../src/details/party-details';

/**
 * A business or a supplier that changes its name, GSTIN or address ("When a detail changes", approved 31 Dec 2026): what
 * its papers print of it, and what an open order takes of the new details without losing the ones it was placed with.
 */
const MADE = '2026-04-01T05:00:00.000Z';
const OLD_AT = { line: '12 Example Street', city: 'Kolkata', pin: '700004' };
const business = (more: object = {}) =>
	({
		id: 'biz_1',
		legalName: 'Nila Traders',
		kind: 'regular',
		gstin: '19AABCS1234K1ZD',
		pan: 'AABCS1234K',
		stateCode: '19',
		stateName: 'West Bengal',
		registeredAddress: OLD_AT,
		contacts: [
			{ id: 'a', name: 'Nila', mobile: null, email: null },
			{
				id: 'b',
				name: 'Accounts',
				isAccounts: true,
				mobile: { countryCallingCode: '91', number: '9830012345' },
				email: 'accounts@example.com',
			},
		],
		roles: { supplier: false, customer: null },
		active: true,
		notes: null,
		createdAt: MADE,
		updatedAt: MADE,
		...more,
	}) as unknown as Business;

describe('what papers print of a business or a supplier', () => {
	it('is the record with the contact its messages go to', () => {
		expect(businessOnRecord(business())).toEqual({
			legalName: 'Nila Traders',
			gstin: '19AABCS1234K1ZD',
			pan: 'AABCS1234K',
			stateCode: '19',
			stateName: 'West Bengal',
			address: OLD_AT,
			phone: '+91 9830012345',
			email: 'accounts@example.com',
		});
		const nobody = business({ contacts: [{ id: 'a', name: 'Nila', mobile: null, email: null }] });
		expect(accountsContact(nobody)?.name).toBe('Nila');
		expect(businessOnRecord(nobody)).toMatchObject({ phone: null, email: null });
		expect(businessOnRecord({ ...nobody, contacts: [] })).toMatchObject({ phone: null, email: null });
	});

	it('is the same of a supplier, and only the details a change is asked for', () => {
		const supplier = {
			...{
				id: 'sup_1',
				legalName: 'Bose Mills',
				gstin: null,
				pan: null,
				stateCode: '19',
				stateName: 'West Bengal',
			},
			...{ address: OLD_AT, phone: null, email: 'mill@example.com', notes: 'Pays late' },
		} as unknown as Supplier;
		const held = supplierOnRecord(supplier);
		expect(held).toMatchObject({ legalName: 'Bose Mills', email: 'mill@example.com' });
		expect(held).not.toHaveProperty('notes');
		expect(Object.keys(partyFields(held))).toEqual(['legalName', 'gstin', 'pan', 'stateCode', 'address']);
	});

	it('is the business of the paper’s own day for a paper that reads the record', () => {
		const first = {
			...{ id: 'd1', from: null, recordedAt: MADE, recordedBy: null, kind: 'first' as const, reason: null },
			...partyFields(businessOnRecord(business())),
		};
		const second = {
			...{ ...first, id: 'd2', from: '2026-12-01', recordedAt: '2026-12-01T05:00:00.000Z', kind: 'day' as const },
			...{ legalName: 'Nila Traders LLP', address: { ...OLD_AT, line: '9 Example Lane' } },
		};
		const now = business({ legalName: 'Nila Traders LLP', details: [first, second] });
		const known = '2027-01-02T05:00:00.000Z';
		expect(businessOn(now, { day: '2026-11-30', known })).toMatchObject({
			legalName: 'Nila Traders',
			registeredAddress: OLD_AT,
		});
		expect(businessOn(now, { day: '2026-12-01', known })).toMatchObject({
			legalName: 'Nila Traders LLP',
			registeredAddress: { line: '9 Example Lane' },
		});
		expect(businessOn(business(), { day: '2026-11-30', known })).toEqual(business());
	});
});

describe('an open order whose business changed its details', () => {
	const was: PartyFields = partyFields(businessOnRecord(business()));
	const is: PartyFields = {
		legalName: 'Nila Traders LLP',
		gstin: '10AABCS1234K1ZV',
		pan: 'AABCS1234K',
		stateCode: '10',
		address: { line: '9 Example Lane', city: 'Patna', pin: '800001' },
	};
	const AT = '2027-01-02T06:00:00.000Z';
	const held = (more: Partial<OrderAddress> = {}) => ({
		fullName: 'Nila Traders',
		line1: ' 12 example  Street',
		landmark: 'Opposite the park',
		city: 'Kolkata',
		state: 'West Bengal',
		gstStateCode: '19',
		subdivisionCode: 'IN-WB',
		postalCode: '700004',
		country: 'India',
		countryCode: 'IN',
		savedAddressId: 'adr_1',
		...more,
	});
	const order = (addresses: object | null, buyer: object | null = { businessId: 'biz_1' }) =>
		({
			id: 'ord_1',
			orderNumber: 'ORD-1',
			currency: 'INR',
			lines: [],
			subtotalINR: 0,
			subtotalPaid: 0,
			totalINR: 0,
			totalPaid: 0,
			channel: 'admin',
			status: 'placed',
			...(buyer ? { buyer: { kind: 'business', name: 'Nila Traders', gstin: was.gstin, ...buyer } } : {}),
			...(addresses
				? {
						addresses: {
							billingSameAsDelivery: false,
							invoice: { source: 'billing', address: null },
							...addresses,
						},
					}
				: {}),
		}) as unknown as Order;
	const elsewhere = held({ line1: '4 Example Road', city: 'Howrah', postalCode: '711101' });

	it('takes the new name and GSTIN, and the new address where it was billed to the old one', () => {
		const before = order({
			billing: held(),
			delivery: { ...elsewhere, fullName: 'Rina Das' },
			billingSameAsDelivery: false,
			invoice: { source: 'billing', address: held() },
		});
		const moved = orderForBuyer(before, was, is, AT);
		expect(moved.buyer).toMatchObject({ name: 'Nila Traders LLP', gstin: is.gstin });
		expect(moved.addresses?.billing).toMatchObject({
			fullName: 'Nila Traders LLP',
			line1: '9 Example Lane',
			city: 'Patna',
			postalCode: '800001',
			state: 'Bihar',
			gstStateCode: '10',
			savedAddressId: null,
		});
		expect(moved.addresses?.billing).not.toHaveProperty('landmark');
		expect(moved.addresses?.billing).not.toHaveProperty('subdivisionCode');
		expect(moved.addresses?.invoice.address).toMatchObject({ gstStateCode: '10' });
		// The goods still go where they were to go.
		expect(moved.addresses?.delivery).toEqual(before.addresses?.delivery);
		expect(moved.buyerBefore).toEqual([
			{ until: AT, name: 'Nila Traders', gstin: was.gstin, billing: before.addresses?.billing },
		]);
	});

	it('is billed somewhere else than it is sent once the business moved, and not for a new name alone', () => {
		const same = order({ billing: held(), delivery: held(), billingSameAsDelivery: true });
		const moved = orderForBuyer(same, was, is, AT).addresses;
		expect([moved?.billingSameAsDelivery, moved?.delivery.city]).toEqual([false, 'Kolkata']);
		const named = orderForBuyer(same, was, { ...was, legalName: 'Nila Traders LLP' }, AT).addresses;
		expect(named?.billingSameAsDelivery).toBe(true);
		expect(named?.billing).toEqual({ ...same.addresses?.billing, fullName: 'Nila Traders LLP' });
		expect(named?.delivery).toEqual(named?.billing);
	});

	it('keeps an address that was not the registered one, and the name of a person on it', () => {
		const person = { fullName: 'Rina Das' };
		for (const other of [
			{ ...elsewhere, ...person },
			held({ ...person, line2: 'Second floor' }),
			held({ ...person, city: 'Howrah' }),
			// A row from before the postal code was kept.
			held({ ...person, postalCode: undefined }),
		]) {
			const before = order({ billing: other, delivery: other, billingSameAsDelivery: true });
			expect(orderForBuyer(before, was, is, AT).addresses).toEqual(before.addresses);
		}
		const unknown = orderForBuyer(
			order({ billing: held(), delivery: held() }),
			was,
			{ ...is, stateCode: '??' },
			AT,
		);
		expect(unknown.addresses?.billing.state).toBe('West Bengal');
		expect(unknown.addresses?.invoice.address).toBeNull();
	});

	it('leaves an order without a buyer as it is, and one saved long ago without what it lacks', () => {
		const nobody = order(null, null);
		expect(orderForBuyer(nobody, was, is, AT)).toBe(nobody);
		expect(orderForBuyer(order(null), was, is, AT)).toMatchObject({
			buyer: { name: 'Nila Traders LLP' },
			buyerBefore: [{ billing: null }],
		});
		const old = { ...order(null), addresses: { delivery: held() } } as unknown as Order;
		const moved = orderForBuyer(old, was, is, AT);
		expect(moved.addresses).toMatchObject({ delivery: { fullName: 'Nila Traders LLP', city: 'Kolkata' } });
		expect(moved.addresses).not.toHaveProperty('billing');
	});

	it('still says who the buyer was when a receipt was made', () => {
		const first = order({ billing: held(), delivery: elsewhere });
		expect(orderAt(first, AT)).toBe(first);
		const second = orderForBuyer(first, was, is, AT);
		const third = orderForBuyer(second, is, { ...is, legalName: 'Nila Silks LLP' }, '2027-01-05T06:00:00.000Z');
		const at = (moment: string) => {
			const { buyer, addresses } = orderAt(third, moment);
			return [buyer?.name, buyer?.gstin, addresses?.billing.city];
		};
		expect(at('2027-01-01T06:00:00.000Z')).toEqual(['Nila Traders', was.gstin, 'Kolkata']);
		expect(at('2027-01-03T06:00:00.000Z')).toEqual(['Nila Traders LLP', is.gstin, 'Patna']);
		expect(at('2027-01-06T06:00:00.000Z')).toEqual(['Nila Silks LLP', is.gstin, 'Patna']);
		const bare = orderForBuyer(order(null), was, is, AT);
		expect(orderAt(bare, MADE).buyer?.name).toBe('Nila Traders');
		expect(orderAt({ ...bare, buyer: undefined }, MADE).buyer).toBeUndefined();
	});
});

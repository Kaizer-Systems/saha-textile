import { describe, expect, it } from 'vitest';

import {
	ShopDetails,
	ShopDetailsWrite,
	gstinCheckCharacter,
	homeGstStateOf,
	shopDetailsMissing,
	shopOnDocument,
} from '../src';

const gstin = (state: string) => {
	const first14 = `${state}AAPFS4821K1Z`;
	return first14 + gstinCheckCharacter(first14);
};

const messages = (input: unknown) => {
	const result = ShopDetailsWrite.safeParse(input);
	return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}:${issue.message}`);
};

describe('shop details (R3-1)', () => {
	it('takes a phone and an email, each left empty or well formed, and nothing that is typed elsewhere', () => {
		expect(ShopDetailsWrite.parse({})).toEqual({ phone: '', email: '', expectedUpdatedAt: null });
		expect(ShopDetailsWrite.parse({ legalName: 'Typed here', phone: ' 9830012345 ' })).toEqual({
			phone: '9830012345',
			email: '',
			expectedUpdatedAt: null,
		});
		expect(messages({ phone: '+91 33 4000 0000', email: 'accounts@shop.example.test' })).toEqual([]);
		expect(messages({ phone: 'call us' })).toContain('phone:phone_shape');
		expect(messages({ phone: '12345' })).toEqual(['phone:phone_shape']);
		expect(messages({ email: 'accounts@' })).toEqual(['email:email_shape']);
	});

	it('reads the home State from the GSTIN and assumes none until one is saved (MC-05)', () => {
		expect(homeGstStateOf(null)).toBeNull();
		expect(homeGstStateOf({ gstin: null })).toBeNull();
		expect(homeGstStateOf({ gstin: '' })).toBeNull();
		expect(homeGstStateOf({ gstin: gstin('27') })).toBe('27');
		expect(homeGstStateOf({ gstin: ` ${gstin('19')}` })).toBe('19');
		// An unknown State code never becomes the home State.
		expect(homeGstStateOf({ gstin: '99AAPFS4821K1Z5' })).toBeNull();
	});

	it('lists what is missing and prints the shop as typed, trade name only when different', () => {
		expect(shopDetailsMissing(ShopDetails.parse({}))).toEqual(['gstin', 'legalName', 'address', 'city', 'pin']);
		const details = ShopDetails.parse({
			legalName: 'Saha Textile',
			tradeName: 'saha textile',
			gstin: gstin('19'),
			address: '14 Hazra Road\nKalighat',
			city: 'Kolkata',
			pin: '700026',
		});
		expect(shopOnDocument(details, 'Brand name')).toEqual({
			legalName: 'Saha Textile',
			tradeName: '',
			gstin: gstin('19'),
			addressLines: ['14 Hazra Road', 'Kalighat', 'Kolkata, West Bengal 700026'],
			phone: '',
			email: '',
		});
		expect(shopOnDocument(ShopDetails.parse({}), 'Brand name')).toMatchObject({
			legalName: 'Brand name',
			addressLines: [],
		});
	});
});

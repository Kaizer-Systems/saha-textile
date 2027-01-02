import { describe, expect, it } from 'vitest';

import { CreateCustomerRequest } from '../src/index';

const asha = {
	displayName: 'Asha Roy',
	email: 'asha@example.test',
	phone: '+919830012345',
	activationChannels: ['email'],
};
const home = {
	label: 'Home',
	fullName: 'Asha Roy',
	line1: '12 Lake Road',
	city: 'Kolkata',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '09830012345' },
};

describe('a new customer as staff add one', () => {
	it('may come without addresses, as the checkout’s pop-up sends one', () => {
		expect(CreateCustomerRequest.parse(asha)).toEqual(asha);
	});

	it('takes the addresses typed with them, each read as one saved alone is', () => {
		const { addresses } = CreateCustomerRequest.parse({ ...asha, addresses: [home, { ...home, isDefault: true }] });
		const mobile = { countryCallingCode: '91', number: '9830012345' };
		expect(addresses).toEqual([
			{ ...home, mobile, isDefault: false },
			{ ...home, mobile, isDefault: true },
		]);
	});

	it('names the address and its box when one can’t be read', () => {
		const wrong = { ...asha, addresses: [home, { ...home, line1: 'রাসবিহারী' }, { ...home, label: ' ' }] };
		const { error } = CreateCustomerRequest.safeParse(wrong);
		expect(error?.issues.map(({ path }) => path)).toEqual([
			['addresses', 1, 'line1'],
			['addresses', 2, 'label'],
		]);
		expect(error?.issues[0]?.message).toBe('english_letters_only');
	});
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import { toAccountUser } from '@data-access/adapters/customer-to-account-user';
import { ICustomerAddress } from '@data-access/interfaces/customer.interface';

import { savedAddressLine } from './saved-address';

import type { CountryListResponse } from '@saha-textile/contracts';

const row = (code: string, name: string) => ({ code, name }) as CountryListResponse['countries'][number];
const LIST: CountryListResponse = {
	version: 'v1',
	countries: [row('IN', 'India')],
	notOffered: [row('SM', 'San Marino')],
};

const saved = (parts: Partial<ICustomerAddress>) =>
	toAccountUser({
		id: 'cus_1',
		email: 'asha@example.com',
		emailVerified: true,
		phone: null,
		phoneVerified: false,
		status: 'active',
		identities: [],
		addresses: [
			{
				id: 'adr_1',
				fullName: 'Asha Roy',
				line1: '12 Park Street',
				line2: 'Park Circus',
				city: 'Kolkata',
				state: 'West Bengal',
				postalCode: '700016',
				country: 'IN',
				countryCode: 'IN',
				isDefault: true,
				...parts,
			},
		],
	}).address![0]!;

const noRegionNames = () =>
	vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
		throw new Error('no region names');
	});

afterEach(() => vi.restoreAllMocks());

describe('savedAddressLine', () => {
	it('names the country in the page’s language, never its code', () => {
		expect(savedAddressLine(saved({}), 'en', LIST)).toBe(
			'12 Park Street, Park Circus, Kolkata, West Bengal, India',
		);
		expect(savedAddressLine(saved({}), 'bn', LIST)).toBe(
			`12 Park Street, Park Circus, Kolkata, West Bengal, ${new Intl.DisplayNames(['bn'], { type: 'region' }).of('IN')}`,
		);
	});

	it('leaves out a part the address does not have', () => {
		const inSanMarino = { line2: '', city: 'San Marino', state: undefined, country: 'SM', countryCode: 'SM' };
		expect(savedAddressLine(saved(inSanMarino), 'en', LIST)).toBe('12 Park Street, San Marino, San Marino');
		expect(savedAddressLine(saved({ ...inSanMarino, state: ' ' }), 'en', LIST)).toBe(
			'12 Park Street, San Marino, San Marino',
		);
	});

	it('takes the list’s name in a browser that can’t name countries, also for one we don’t offer', () => {
		noRegionNames();
		const abroad = { line2: '', city: 'Serravalle', state: '', country: 'SM', countryCode: 'SM' };
		expect(savedAddressLine(saved(abroad), 'bn', LIST)).toBe('12 Park Street, Serravalle, San Marino');
		expect(savedAddressLine(saved({}), 'bn', LIST)).toContain('West Bengal, India');
	});

	it('keeps what an old row holds: a name, or a code nothing knows', () => {
		const old = { country: 'India', countryCode: undefined };
		expect(savedAddressLine(saved(old), 'en', LIST)).toContain('West Bengal, India');
		noRegionNames();
		expect(savedAddressLine(saved({ country: 'FR', countryCode: 'FR' }), 'en', LIST)).toContain('West Bengal, FR');
	});
});

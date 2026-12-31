import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { GeoCountry } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AdminCustomerAddressBookController } from '../src/addresses/address-book.controller';
import { AddressBookService } from '../src/addresses/address-book.service';
import { plainSteps } from './plain-steps';

const singapore: GeoCountry = {
	code: 'SG',
	name: 'Singapore',
	callingCode: '65',
	subdivisionLabel: 'state',
	postalCodeLabel: 'postcode',
	postalCodeRequired: false,
	postalCodePattern: null,
	mobileLengths: [8],
	hasSubdivisions: false,
} as unknown as GeoCountry;

const address = (countryCode: string) => ({
	label: 'Office',
	isDefault: false,
	fullName: 'Ananya Das',
	line1: '1 Raffles Place',
	city: 'Singapore',
	postalCode: '048616',
	countryCode,
	mobile: { countryCallingCode: '65', number: '81234567' },
});

function book(added: unknown = null) {
	return new AddressBookService(
		{
			country: async (code: string) => (code === 'SG' ? { ...singapore, subdivisions: [] } : null),
			pin: async () => null,
			mobileLengths: async () => [8],
		} as never,
		{ addAddress: async () => added } as never,
		{ refuseAddress: async () => undefined },
		plainSteps,
	);
}

describe('the address book: the last cases', () => {
	it('keeps no state for a country without states, and names no state part when none was picked', async () => {
		const checked = await book().check(address('SG') as never);
		expect(checked.state).toBe('');
		expect('subdivisionCode' in checked).toBe(false);
	});

	it('refuses an address in a country it does not know', async () => {
		await expect(book().check(address('ZZ') as never)).rejects.toThrow();
	});

	it('answers "not found" when the customer went while the address was being added', async () => {
		await expect(book(null).add('cus_gone', address('SG') as never)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('lays a change over the saved row, keeping its second line, landmark and state', async () => {
		const saved = {
			...address('SG'),
			id: 'adr_1',
			country: 'SG',
			line2: 'Level 4',
			landmark: 'Beside the bank',
			state: 'Central',
		};
		const written = vi.fn(async (_id: string, row: { id: string }) => ({ id: 'cus_1', addresses: [row] }));
		const service = (status: string) =>
			new AddressBookService(
				{
					country: async () => ({ ...singapore, subdivisions: [] }),
					pin: async () => null,
					mobileLengths: async () => [8],
				} as never,
				{
					findById: async () => ({ id: 'cus_1', status, addresses: [saved] }),
					replaceAddress: written,
				} as never,
				{ refuseAddress: async () => undefined },
				plainSteps,
			);
		await service('active').patch('cus_1', 'adr_1', { line1: '9 Raffles Place' });
		expect(written).toHaveBeenCalledWith(
			'cus_1',
			expect.objectContaining({
				id: 'adr_1',
				line1: '9 Raffles Place',
				line2: 'Level 4',
				landmark: 'Beside the bank',
				state: 'Central',
			}),
		);
		// A deleted account's rows are nobody's to change.
		written.mockClear();
		await expect(service('deleted').patch('cus_1', 'adr_1', { line1: '9 Raffles Place' })).rejects.toBeInstanceOf(
			NotFoundException,
		);
		expect(written).not.toHaveBeenCalled();
	});

	it('refuses to add an address for a customer who does not exist or was deleted', async () => {
		const add = vi.fn();
		const controller = (found: unknown) =>
			new AdminCustomerAddressBookController({ add } as never, { findById: async () => found } as never);
		const staff = { userId: 'adm_1' } as never;
		await expect(controller(null).add('cus_none', address('SG') as never, staff)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		await expect(
			controller({ id: 'cus_1', status: 'deleted' }).add('cus_1', address('SG') as never, staff),
		).rejects.toBeInstanceOf(NotFoundException);
		// Nobody signed in: the edit log would have nobody to name.
		await expect(
			controller({ id: 'cus_1', status: 'active' }).add('cus_1', address('SG') as never, undefined),
		).rejects.toBeInstanceOf(UnauthorizedException);
		expect(add).not.toHaveBeenCalled();
	});
});

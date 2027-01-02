import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { Address, Customer, GeoCountry, PinLookup } from '@saha-textile/contracts';
import { SavedAddressWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AddressBookService } from '../src/addresses/address-book.service';
import { plainSteps } from './plain-steps';

const india: GeoCountry = {
	code: 'IN',
	name: 'India',
	callingCode: '91',
	subdivisionLabel: 'state',
	postalCodeLabel: 'pin',
	postalCodeRequired: true,
	postalCodePattern: '\\d{6}',
	mobileLengths: [10],
	hasSubdivisions: true,
};
const uk: GeoCountry = {
	...india,
	code: 'GB',
	name: 'United Kingdom',
	callingCode: '44',
	subdivisionLabel: 'county',
	postalCodeLabel: 'postcode',
	postalCodePattern: '[A-Z]{1,2}\\d[A-Z\\d]? ?\\d[A-Z]{2}',
};
const subdivisions = {
	IN: [
		{ code: 'WB', name: 'West Bengal', gstStateCode: '19' },
		{ code: 'MH', name: 'Maharashtra', gstStateCode: '27' },
	],
	GB: [{ code: 'KEN', name: 'Kent', gstStateCode: null }],
} as const;

function service(pins: Record<string, PinLookup> | null = null) {
	const rows: Address[] = [];
	const customer = () => ({ id: 'cus_1', addresses: rows }) as unknown as Customer;
	const geo = {
		country: async (code: string) => {
			const country = code === 'IN' ? india : code === 'GB' ? uk : null;
			return country ? { ...country, subdivisions: [...subdivisions[code as 'IN' | 'GB']] } : null;
		},
		pin: async (pin: string) =>
			pins
				? (pins[pin] ?? {
						pin,
						found: false,
						city: null,
						subdivisionCode: null,
						state: null,
						gstStateCode: null,
						deliverable: null,
					})
				: null,
		mobileLengths: async (code: string) => (code === '91' ? [10] : code === '44' ? [10] : null),
	};
	const customers = {
		findById: async () => ({ ...customer(), addresses: rows }),
		addAddress: async (_id: string, address: Address) => {
			rows.push(address);
			return customer();
		},
		replaceAddress: async (_id: string, address: Address) => {
			const index = rows.findIndex((row) => row.id === address.id);
			if (index < 0) return customer();
			rows[index] = address;
			return customer();
		},
	};
	const refuseAddress = vi.fn(async () => undefined);
	return {
		book: new AddressBookService(geo as never, customers as never, { refuseAddress }, plainSteps),
		rows,
		refuseAddress,
	};
}

const kolkata = SavedAddressWrite.parse({
	label: 'Home',
	fullName: 'Ananya Das',
	line1: '12 Lake Road',
	city: 'Kolkata',
	subdivisionCode: 'WB',
	postalCode: '700029',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '09830012345' },
});

const codes = async (work: Promise<unknown>) => {
	try {
		await work;
		return [];
	} catch (error) {
		return ((error as { response?: { issues?: Array<{ code: string }> } }).response?.issues ?? []).map(
			(issue) => issue.code,
		);
	}
};

describe('saved addresses with the country rules (DEC-ADDRESS)', () => {
	it('fills the State and its GST code from the data, and keeps the mobile structured', async () => {
		const { book, rows } = service();
		await book.add('cus_1', kolkata);
		expect(rows[0]).toMatchObject({
			label: 'Home',
			state: 'West Bengal',
			gstStateCode: '19',
			country: 'IN',
			countryCode: 'IN',
			mobile: { countryCallingCode: '91', number: '9830012345' },
			phone: '+91 9830012345',
			altMobile: null,
		});
	});

	it('refuses a State outside the country, a bad PIN shape and a short Indian mobile, field by field', async () => {
		const { book } = service();
		const wrong = {
			...kolkata,
			subdivisionCode: 'KEN',
			postalCode: '7000',
			mobile: { countryCallingCode: '91', number: '98300' },
		};
		expect(await codes(book.add('cus_1', wrong))).toEqual([
			'state_not_in_country',
			'postal_code_shape',
			'mobile_india_ten_digits',
		]);
	});

	it('checks the addresses typed with a new customer as it checks one, and writes none of them itself', async () => {
		const { book, rows, refuseAddress } = service();
		expect(await book.checkedList([])).toEqual([]);
		const typed = [
			{ ...kolkata, isDefault: true },
			{ ...kolkata, label: 'Shop', isDefault: true },
			{ ...kolkata, label: 'Godown' },
		];
		const checked = await book.checkedList(typed);
		expect(checked).toMatchObject([
			{ label: 'Home', state: 'West Bengal', gstStateCode: '19', phone: '+91 9830012345', isDefault: false },
			{ label: 'Shop', isDefault: true },
			{ label: 'Godown', isDefault: false },
		]);
		expect(new Set(checked.map(({ id }) => id)).size).toBe(3);
		expect(refuseAddress).toHaveBeenCalledTimes(3);
		expect(rows).toEqual([]);
	});

	it('refuses every wrong address of a new customer at once, each box under its address’s place in the list', async () => {
		const { book, refuseAddress } = service();
		const country = { path: 'countryCode', message: 'We don’t offer it.', code: 'country_not_offered' };
		refuseAddress
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce(undefined)
			.mockRejectedValueOnce(new BadRequestException({ message: 'Validation failed', issues: [country] }));
		const wrong = { ...kolkata, subdivisionCode: 'KEN', postalCode: '7000' };
		const refusal = await book.checkedList([kolkata, wrong, kolkata]).catch((error: unknown) => error);
		expect(refusal).toBeInstanceOf(BadRequestException);
		expect((refusal as BadRequestException).getResponse()).toMatchObject({
			message: 'Validation failed',
			issues: [
				{ path: 'addresses.1.subdivisionCode', code: 'state_not_in_country' },
				{ path: 'addresses.1.postalCode', code: 'postal_code_shape' },
				{ ...country, path: 'addresses.2.countryCode' },
			],
		});
	});

	it('passes on a failure of the check itself: it says nothing about an address', async () => {
		for (const failure of [
			new Error('the database is away'),
			new ServiceUnavailableException('later'),
			new HttpException('later', 503),
		]) {
			const { book, refuseAddress } = service();
			refuseAddress.mockRejectedValueOnce(failure);
			await expect(book.checkedList([kolkata])).rejects.toBe(failure);
		}
	});

	it('checks the PIN against the State once the PIN directory is loaded', async () => {
		const pins = {
			'700029': {
				pin: '700029',
				found: true,
				city: 'Kolkata',
				subdivisionCode: 'WB',
				state: 'West Bengal',
				gstStateCode: '19',
				deliverable: null,
			},
		};
		const { book } = service(pins);
		expect(await codes(book.add('cus_1', kolkata))).toEqual([]);
		expect(await codes(book.add('cus_1', { ...kolkata, subdivisionCode: 'MH' }))).toEqual(['pin_state_mismatch']);
		expect(await codes(book.add('cus_1', { ...kolkata, postalCode: '999999' }))).toEqual(['pin_unknown']);
		// Without the directory, the PIN checks are skipped and nothing is refused for them.
		expect(await codes(service().book.add('cus_1', { ...kolkata, postalCode: '999999' }))).toEqual([]);
	});

	it('answers a repeated save with the customer, and says an address of a deleted customer is gone', async () => {
		const saved = { id: 'adr_1' };
		const of = (status: string) =>
			new AddressBookService(
				{} as never,
				{ findById: async () => ({ id: 'cus_1', status, addresses: [saved] }) } as never,
				{ refuseAddress: async () => undefined },
				plainSteps,
			);
		expect(await of('active').withAddress('cus_1', 'adr_1')).toMatchObject({ id: 'cus_1', addresses: [saved] });
		for (const [status, id] of [
			['deleted', 'adr_1'],
			['active', 'adr_2'],
		] as const)
			await expect(of(status).withAddress('cus_1', id)).rejects.toMatchObject({
				status: 404,
				response: { issues: [{ code: 'once_saved_removed' }] },
			});
	});

	it('replaces an address whole, so an Indian GST code never outlives a move to the UK', async () => {
		const { book, rows } = service();
		await book.add('cus_1', kolkata);
		const id = rows[0]?.id as string;
		await book.replace(
			'cus_1',
			id,
			SavedAddressWrite.parse({
				...kolkata,
				countryCode: 'GB',
				subdivisionCode: 'KEN',
				postalCode: 'CT1 2AB',
				city: 'Canterbury',
				mobile: { countryCallingCode: '44', number: '7700900123' },
			}),
		);
		expect(rows[0]).toMatchObject({
			id,
			country: 'GB',
			state: 'Kent',
			subdivisionCode: 'KEN',
			phone: '+44 7700900123',
		});
		expect(rows[0]?.gstStateCode).toBeUndefined();
		await expect(book.replace('cus_1', 'adr_missing', kolkata)).rejects.toMatchObject({
			response: { issues: [{ code: 'address_not_found' }] },
		});
	});

	it('refuses staff’s form made from an older copy of the customer, with the saved address untouched', async () => {
		const { book, rows } = service();
		await book.add('cus_1', kolkata);
		const id = rows[0]?.id as string;
		const staff = (expectedUpdatedAt: string | null) => ({ id: 'adm_1', expectedUpdatedAt });
		const moved = { ...kolkata, line1: '14 Lake Road' };
		expect(await codes(book.replace('cus_1', id, moved, staff('2026-12-31T10:00:00.000Z')))).toEqual([
			'stale_revision',
		]);
		expect(rows[0]?.line1).toBe('12 Lake Road');
		// The customer of this test has no time of its own, and the form says so.
		await book.replace('cus_1', id, moved, staff(null));
		expect(rows[0]?.line1).toBe('14 Lake Road');
	});
});

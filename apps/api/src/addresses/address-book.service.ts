import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	formatPhoneNumber,
	SavedAddressWrite,
	type Address,
	type AddressProblem,
	type Customer,
	type PostalAddressInput,
	type SavedAddressPatch,
} from '@saha-textile/contracts';
import {
	checkAddress,
	type AddressCountries,
	type CustomerRepository,
	type GeoDataPort,
} from '@saha-textile/core-domain';

import { CountryOffer } from '../countries/country-offer';
import { CUSTOMER_REPOSITORY, GEO_DATA_PORT } from '../infra/tokens';

/** An address after the checks, as saved addresses and orders keep it. */
export type CheckedPostalAddress = Omit<Address, 'id' | 'label' | 'isDefault'>;

/** Each problem as its own issue, on the field it is about, so the form marks the right box. */
export function addressRefusal(problems: ReadonlyArray<{ field: string; problem: AddressProblem }>) {
	return new BadRequestException({
		message: 'Validation failed',
		issues: problems.map((row) => ({ path: row.field, message: row.problem, code: row.problem })),
	});
}

/**
 * Saved addresses and every address typed at either checkout (`DEC-ADDRESS`, owner 2026-11-20):
 * the country limits the State list and sets the phone code (changeable for the phone only); a
 * mobile is required (10 digits in India, the country's own lengths abroad); in India the PIN code
 * must exist and match the State once the PIN directory is loaded. The State's name and GST code
 * come from the country data, never from the form.
 *
 * A country on Settings › Countries we don't offer is refused, as is a number of one (owner, 24 Dec 2026). An address
 * saved there before it was listed can still be corrected: what it already says may stay.
 */
@Injectable()
export class AddressBookService {
	constructor(
		@Inject(GEO_DATA_PORT) private readonly geo: GeoDataPort,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(CountryOffer) private readonly countries: Pick<CountryOffer, 'refuseAddress'>,
	) {}

	/** Refuses an address saved in a country no longer offered, or with a number of one, where it is picked for an order. */
	refuseNotOffered(address: AddressCountries): Promise<void> {
		return this.countries.refuseAddress(address);
	}

	/** Checks a typed address; `saved` is the one it changes, whose country may stay even when it is no longer offered. */
	async check(input: PostalAddressInput, saved: AddressCountries | null = null): Promise<CheckedPostalAddress> {
		await this.countries.refuseAddress(input, saved);
		const country = await this.geo.country(input.countryCode);
		const pin =
			input.countryCode === 'IN' && /^\d{6}$/.test(input.postalCode)
				? await this.geo.pin(input.postalCode)
				: null;
		const result = checkAddress(input, {
			country,
			subdivisions: country?.subdivisions ?? [],
			pin,
			mobileLengthsForCode: await this.geo.mobileLengths(input.mobile.countryCallingCode),
		});
		if (result.problems.length) throw addressRefusal(result.problems);
		return {
			fullName: input.fullName,
			line1: input.line1,
			line2: input.line2 ?? '',
			landmark: input.landmark ?? '',
			city: input.city,
			state: result.state ?? input.state ?? '',
			...(input.subdivisionCode ? { subdivisionCode: input.subdivisionCode } : {}),
			...(result.gstStateCode ? { gstStateCode: result.gstStateCode } : {}),
			postalCode: input.postalCode,
			country: input.countryCode,
			countryCode: input.countryCode,
			mobile: input.mobile,
			altMobile: input.altMobile ?? null,
			phone: formatPhoneNumber(input.mobile),
		};
	}

	async add(customerId: string, input: SavedAddressWrite): Promise<Customer> {
		const checked = await this.check(input);
		const updated = await this.customers.addAddress(customerId, {
			...checked,
			id: `adr_${randomUUID()}`,
			label: input.label,
			isDefault: input.isDefault,
		});
		if (!updated) throw new NotFoundException('Customer not found');
		return updated;
	}

	/**
	 * Changes some fields of one saved address: the fields sent are laid over the saved row and the WHOLE result is
	 * checked as a new address is, then written as `replace` writes. A row saved before the country rules (no country
	 * code, no mobile, no name) is refused with the fields it lacks, so it is corrected through the address form and
	 * never carried forward unchecked.
	 */
	async patch(customerId: string, addressId: string, patch: SavedAddressPatch): Promise<Customer> {
		const customer = await this.customers.findById(customerId);
		const row =
			customer?.status === 'deleted' ? undefined : customer?.addresses.find((one) => one.id === addressId);
		if (!row) throw new NotFoundException('Address not found');
		const sent = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
		const whole = SavedAddressWrite.safeParse({ ...savedAsWritten(row), ...sent });
		if (!whole.success) {
			throw new BadRequestException({
				message: 'Validation failed',
				issues: whole.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
			});
		}
		return this.write(customerId, row, whole.data);
	}

	/** Replaces every field of one saved address (an emptied field is cleared, not kept). */
	async replace(customerId: string, addressId: string, input: SavedAddressWrite): Promise<Customer> {
		const row = (await this.customers.findById(customerId))?.addresses.find((one) => one.id === addressId);
		if (!row) throw new NotFoundException('Address not found');
		return this.write(customerId, row, input);
	}

	private async write(customerId: string, saved: Address, input: SavedAddressWrite): Promise<Customer> {
		const addressId = saved.id;
		const checked = await this.check(input, saved);
		const updated = await this.customers.replaceAddress(customerId, {
			...checked,
			id: addressId,
			label: input.label,
			isDefault: input.isDefault,
		});
		if (!updated || !updated.addresses.some((row) => row.id === addressId)) {
			throw new NotFoundException('Address not found');
		}
		return updated;
	}
}

/**
 * A saved row in the shape the address form sends, so a patch can be laid over it. Only what the row holds is
 * carried; a field an older row never had stays missing, and the check of the whole names it.
 */
function savedAsWritten(row: Address): Record<string, unknown> {
	return {
		fullName: row.fullName,
		line1: row.line1,
		...(row.line2 ? { line2: row.line2 } : {}),
		...(row.landmark ? { landmark: row.landmark } : {}),
		city: row.city,
		...(row.state ? { state: row.state } : {}),
		...(row.subdivisionCode ? { subdivisionCode: row.subdivisionCode } : {}),
		postalCode: row.postalCode,
		...(row.countryCode ? { countryCode: row.countryCode } : {}),
		...(row.mobile ? { mobile: row.mobile } : {}),
		altMobile: row.altMobile ?? null,
		...(row.label ? { label: row.label } : {}),
		isDefault: row.isDefault,
	};
}

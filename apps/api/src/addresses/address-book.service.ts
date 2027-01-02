import { randomUUID } from 'node:crypto';

import { BadRequestException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	formatPhoneNumber,
	SavedAddressWrite,
	type Address,
	type AddressProblem,
	type AuditFieldDiff,
	type Customer,
	type PostalAddressInput,
	type SavedAddressPatch,
} from '@saha-textile/contracts';
import {
	checkAddress,
	type AddressCountries,
	type CustomerRepository,
	type GeoDataPort,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, type CodedRefusalIssue, refuseOlderCopy } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { CountryOffer } from '../countries/country-offer';
import {
	changedFields,
	NO_SETTINGS_LOG,
	type SettingsLine,
	SettingsLog,
	type SettingsSteps,
} from '../infra/settings-log';
import { CUSTOMER_REPOSITORY, GEO_DATA_PORT, TRANSACTION_MANAGER } from '../infra/tokens';

/** An address after the checks, as saved addresses and orders keep it. */
export type CheckedPostalAddress = Omit<Address, 'id' | 'label' | 'isDefault'>;

/** Each problem as its own issue, on the field it is about, so the form marks the right box. */
export function addressRefusal(problems: ReadonlyArray<{ field: string; problem: AddressProblem }>) {
	return new BadRequestException({
		message: 'Validation failed',
		issues: problems.map((row) => ({ path: row.field, message: row.problem, code: row.problem })),
	});
}

/** One address of an order: what the checkout's form says about it, and the address as the order keeps it. */
export interface OrderedAddress {
	/** `saveAs`: the name to save it by, when the form asks for that. A saved address has none. */
	choice: { kind: string; saveAs?: string | null } | null;
	address: CheckedPostalAddress & { savedAddressId?: string | null };
}

/** What a refused address is refused for, field by field; any other failure is passed on. */
function issuesOf(error: unknown): CodedRefusalIssue[] {
	const body = error instanceof HttpException ? error.getResponse() : null;
	if (!body || typeof body !== 'object' || !('issues' in body)) throw error;
	return body.issues as CodedRefusalIssue[];
}

/** The form staff replace an address with: who they are, and the customer's `updatedAt` as the form was filled. */
interface StaffForm {
	id: string;
	expectedUpdatedAt: string | null;
}

/**
 * Saved addresses and every address typed at either checkout (`DEC-ADDRESS`, owner 2026-11-20):
 * the country limits the State list and sets the phone code (changeable for the phone only); a
 * mobile is required (10 digits in India, the country's own lengths abroad); in India the PIN code
 * must exist and match the State once the PIN directory is loaded. The State's name and GST code
 * come from the country data, never from the form.
 *
 * A country on Settings › Countries we don't offer is refused, as is a number of one (owner, 24 Dec 2026). An address
 * saved there before it was listed stays as it is; to save it again, an offered country is picked.
 */
@Injectable()
export class AddressBookService {
	constructor(
		@Inject(GEO_DATA_PORT) private readonly geo: GeoDataPort,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(CountryOffer) private readonly countries: Pick<CountryOffer, 'refuseAddress'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
	) {}

	/** Refuses an address saved in a country no longer offered, or with a number of one, where it is picked for an order. */
	refuseNotOffered(address: AddressCountries): Promise<void> {
		return this.countries.refuseAddress(address);
	}

	/**
	 * Checks a typed address. `kept` is the address an order already has: an order placed before its country was listed
	 * keeps it. A saved address has no such right.
	 */
	async check(input: PostalAddressInput, kept: AddressCountries | null = null): Promise<CheckedPostalAddress> {
		await this.countries.refuseAddress(input, kept);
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

	/**
	 * The addresses typed with a customer who isn't saved yet, each checked as `add` checks one, ready to be written in the
	 * customer's own step. What is wrong is refused together, each field under its address's place in the list
	 * (`addresses.1.postalCode`), so the form can say it at that address.
	 */
	async checkedList(typed: readonly SavedAddressWrite[]): Promise<Address[]> {
		const defaultAt = typed.findLastIndex(({ isDefault }) => isDefault);
		const addresses: Address[] = [];
		const issues: CodedRefusalIssue[] = [];
		for (const [at, input] of typed.entries()) {
			try {
				const checked = await this.check(input);
				const isDefault = at === defaultAt;
				addresses.push({ ...checked, id: `adr_${randomUUID()}`, label: input.label, isDefault });
			} catch (error) {
				issues.push(...issuesOf(error).map((issue) => ({ ...issue, path: `addresses.${at}.${issue.path}` })));
			}
		}
		if (issues.length) throw new BadRequestException({ message: 'Validation failed', issues });
		return addresses;
	}

	/** `staff`: who adds it for the customer; null for the customer's own save. */
	async add(customerId: string, input: SavedAddressWrite, staff: string | null = null): Promise<Customer> {
		const checked = await this.check(input);
		const row = { ...checked, id: `adr_${randomUUID()}`, label: input.label, isDefault: input.isDefault };
		return addingOnce(
			this.transactions,
			'customerAddress',
			() => this.append(customerId, row, staff),
			() => ({ id: row.id }),
		);
	}

	/**
	 * Saves the addresses typed for an order when the form asked for it ("Save to my addresses"), in that order's own step:
	 * the order and its addresses are both there, or neither. They passed the order's check, so nothing checks them again,
	 * and the book never stops an order: an address it has already, whatever its name, is left out, and so is one of a
	 * customer who is gone. `staff`: who places the order for the customer; null when they do it themselves.
	 *
	 * Two copies on purpose: the order keeps its address as issued, and the book's follows what is changed there later.
	 */
	async keepFromOrder(
		customerId: string,
		ordered: readonly OrderedAddress[],
		staff: string | null = null,
	): Promise<void> {
		for (const { choice, address } of ordered) {
			if (!choice?.saveAs) continue;
			const customer = await this.customers.findById(customerId);
			if (!customer || customer.status === 'deleted') return;
			if (customer.addresses.some((row) => asOneLine(row) === asOneLine(address))) continue;
			const { savedAddressId: _none, ...typed } = address;
			const row = { ...typed, id: `adr_${randomUUID()}`, label: choice.saveAs, isDefault: false };
			await this.append(customerId, row, staff);
		}
	}

	private append(customerId: string, row: Address, staff: string | null): Promise<Customer> {
		return this.saved(customerId, 'customer.address.add', staff, async () => {
			const updated = await this.customers.addAddress(customerId, row);
			if (!updated)
				throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
			return updated;
		});
	}

	/** The customer whose saved address this is, as they are now: the second answer to a save of it. */
	async withAddress(customerId: string, addressId: string): Promise<Customer> {
		const customer = await this.customers.findById(customerId);
		const live = customer?.status === 'deleted' ? null : customer;
		return stillThere(live?.addresses.some(({ id }) => id === addressId) ? live : null);
	}

	/**
	 * What staff change in a customer's address book leaves a line in the edit log, in the save's own step: each field,
	 * from what to what. A customer's own change leaves none, as before.
	 */
	private saved(
		customerId: string,
		action: string,
		staff: string | StaffForm | null,
		save: () => Promise<Customer>,
	): Promise<Customer> {
		if (!staff) return save();
		const { id, expectedUpdatedAt } = typeof staff === 'string' ? { id: staff } : staff;
		return this.log.step(customerLine(action, customerId, id), async () => {
			const before = await this.customers.findById(customerId);
			if (expectedUpdatedAt !== undefined) refuseOlderCopy(expectedUpdatedAt, before?.updatedAt ?? null);
			const result = await save();
			return { result, entityId: customerId, diffs: customerChanges(before, result) };
		});
	}

	/**
	 * Changes some fields of one saved address: the fields sent are laid over the saved row and the WHOLE result is
	 * checked as a new address is, then written as `replace` writes. A row saved before the country rules (no country
	 * code, no mobile, no name) is refused with the fields it lacks, so it is corrected through the address form and
	 * never carried forward unchecked. The row is read in the step that writes it: a street saved at the same moment
	 * stays when this one only makes the address the default.
	 */
	patch(
		customerId: string,
		addressId: string,
		patch: SavedAddressPatch,
		staff: string | null = null,
	): Promise<Customer> {
		return this.transactions.withTransaction(() => this.laidOver(customerId, addressId, patch, staff));
	}

	private async laidOver(
		customerId: string,
		addressId: string,
		patch: SavedAddressPatch,
		staff: string | null,
	): Promise<Customer> {
		const customer = await this.customers.findById(customerId);
		const row =
			customer?.status === 'deleted' ? undefined : customer?.addresses.find((one) => one.id === addressId);
		if (!row) throw new NotFoundException(codedRefusal('address_not_found', 'Address not found', 'address'));
		const sent = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
		const whole = SavedAddressWrite.safeParse({ ...savedAsWritten(row), ...sent });
		if (!whole.success) {
			throw new BadRequestException({
				message: 'Validation failed',
				issues: whole.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
			});
		}
		return this.replace(customerId, addressId, whole.data, staff);
	}

	/**
	 * Replaces every field of one saved address (an emptied field is cleared, not kept). Staff's form names the customer
	 * it was made from, and an older one is refused in the same step.
	 */
	async replace(
		customerId: string,
		addressId: string,
		input: SavedAddressWrite,
		staff: string | StaffForm | null = null,
	): Promise<Customer> {
		const checked = await this.check(input);
		return this.saved(customerId, 'customer.address.update', staff, async () => {
			const updated = await this.customers.replaceAddress(customerId, {
				...checked,
				id: addressId,
				label: input.label,
				isDefault: input.isDefault,
			});
			if (!updated || !updated.addresses.some((row) => row.id === addressId)) {
				throw new NotFoundException(codedRefusal('address_not_found', 'Address not found', 'address'));
			}
			return updated;
		});
	}
}

/** What makes two addresses the same: who receives there, the place and the numbers, in capitals or not. Not the name it is saved by. */
function asOneLine(address: Omit<CheckedPostalAddress, 'country'>): string {
	const { fullName, line1, line2, landmark, city, state, subdivisionCode, postalCode, countryCode } = address;
	const place = [fullName, line1, line2, landmark, city, state, subdivisionCode, postalCode, countryCode];
	const numbers = [address.mobile, address.altMobile].map((phone) => phone && formatPhoneNumber(phone));
	return JSON.stringify([...place, ...numbers].map((part) => part?.trim().toLowerCase() ?? ''));
}

/** A change staff made to a customer, as the audit trail names it. */
export function customerLine(action: string, customerId: string, staff: string): SettingsLine {
	return { action, entityType: 'customer', by: staff, about: customerId, retentionTier: 'financial_security' };
}

/** What the customer's page saves: the name, the standing and the addresses. The sign-in address has a line of its own. */
export function customerChanges(before: Customer | null, after: Customer): AuditFieldDiff[] {
	const shown = (customer: Customer | null) =>
		customer && { displayName: customer.displayName, status: customer.status, addresses: customer.addresses };
	return changedFields(shown(before), shown(after));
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

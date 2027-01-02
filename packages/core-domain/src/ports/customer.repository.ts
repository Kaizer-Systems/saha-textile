import type { Address, Customer, CustomerListQuery, Paginated, CustomerStatus } from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** A customer identifier that the database enforces as unique. */
export type UniqueCustomerIdentifier = 'email' | 'phone';

/**
 * A write lost the race for an email or phone that must be unique.
 *
 * Raised by the persistence adapter when the unique index refuses, so callers can answer with
 * their own stable refusal instead of leaking a driver error as a 500.
 *
 * ## Why a check before the write is not enough
 *
 * Every caller that cares already looks the value up first — signup resolves ownership before
 * spending its proof, and a contact change tests the new value before sending a code. Those
 * lookups are courtesies: they give a good message early and cheaply. NONE of them closes the
 * window between reading and writing, and the window is real whenever two people race for one
 * address, which is exactly when it matters.
 *
 * So the index stays the arbiter and this is how its verdict travels. A pre-check that is
 * trusted as the decision is a check that will eventually be wrong under load.
 */
export class DuplicateIdentifierError extends Error {
	constructor(readonly field: UniqueCustomerIdentifier) {
		super(`A customer already holds that ${field}`);
		this.name = 'DuplicateIdentifierError';
	}
}

/** Credential bundle kept inside the infra boundary (hash never leaves it lightly). */
export interface CustomerCredential {
	customer: Customer;
	passwordHash: string | null;
}

/** Fields an admin may patch on a customer profile (no addresses, no secrets). */
export type CustomerUpdateInput = {
	displayName?: string;
	email?: string;
	phone?: string | null;
	status?: CustomerStatus;
	/** Only for an account that is active and has no moment kept, from before it was. */
	activatedAt?: string;
};

/**
 * A sign-in address staff change on a customer's behalf: each one from the value the account holds to the new one.
 * `from` is what the caller read; the write happens only while the account still holds it.
 */
export type SignInAddressChange = {
	email?: { from: string | null; to: string };
	phone?: { from: string | null; to: string };
};

/**
 * Public customer persistence (`customers` collection).
 *
 * Credential material is reachable only through `CustomerAuthRepository` — this port
 * deals in the sanitized `Customer` shape (`DEC-ACCOUNT-SEPARATION`).
 *
 * Soft-delete is `status: 'deleted'` (`customer.destroy`); unique email/phone indexes
 * exclude deleted rows so an address can be reclaimed after offboarding.
 */
export interface CustomerRepository {
	findById(id: string): Promise<Customer | null>;
	/**
	 * The customer as they are in this step, for a step that saves something about their email or mobile beside them. It
	 * also writes the customer's own row, so an address changed in the same moment meets this step: one of the two runs
	 * again and sees the other. Null when there is no such customer, or they are deleted.
	 */
	hold(id: string, context: TransactionContext): Promise<Customer | null>;
	/** Those of these ids that are not deleted, whatever else their status is. */
	findManyByIds(ids: readonly string[]): Promise<Customer[]>;
	findByEmail(email: string): Promise<Customer | null>;
	/**
	 * Resolves a customer by phone number.
	 *
	 * Phone became a first-class login credential under `DEC-SIGNUP-VERIFICATION`, so it must be
	 * resolvable the same way an email is. Soft-deleted rows are excluded by the same partial
	 * unique index that lets a released number be reclaimed.
	 *
	 * `typed` is the same phone as somebody typed it, for an account saved before numbers were read (`+4407700900123`).
	 * With both there, the account of `phone` is the one. It is one look-up whichever of them exists.
	 */
	findByPhone(phone: string, typed?: string): Promise<Customer | null>;
	findCredentialByEmail(email: string): Promise<CustomerCredential | null>;
	/** Paginated CRM directory with optional status filter and S1 prefix search. */
	list(query: CustomerListQuery): Promise<Paginated<Customer>>;
	create(customer: Customer): Promise<Customer>;
	update(customerId: string, patch: CustomerUpdateInput): Promise<Customer | null>;
	setStatus(customerId: string, status: CustomerStatus): Promise<Customer | null>;
	/**
	 * Moves a live customer's sign-in email or mobile on staff's word, in ONE write: the new value, its "proved" flag
	 * cleared (nobody has proved the new address), and the token version raised so every access token already issued
	 * is dead on its next request. The write is made only while the account still holds the `from` value, so two
	 * saves of the same change, on any number of API copies, change it once: the other is answered null and writes no
	 * audit row and sends no notice. Joins an open transaction. Throws `DuplicateIdentifierError` when another live
	 * customer holds the new value: the unique index decides, not a read beforehand.
	 */
	changeSignInAddress(customerId: string, change: SignInAddressChange): Promise<Customer | null>;
	/**
	 * Soft-deletes a live customer in ONE write (`DEC-CUSTOMER-SOFT-DELETE-OPS`).
	 *
	 * Records the status the customer had, so a restore can put it back, and bumps the token
	 * version, so every access token already issued is dead on its next request. Returns null when
	 * there is no live customer with that id — a second delete of the same row is not a delete.
	 */
	softDelete(customerId: string, at: string): Promise<Customer | null>;
	/**
	 * Restores a soft-deleted customer to the status recorded at delete time, or `disabled` for a
	 * row deleted before that status was recorded (owner choice 2026-11-03: an operator reviews
	 * those).
	 *
	 * Returns null when the row is not deleted. Throws `DuplicateIdentifierError` when another live
	 * customer now holds the email or phone: the restored row re-enters the unique indexes, so the
	 * index — not a read beforehand — decides who keeps the address.
	 */
	restore(customerId: string): Promise<Customer | null>;
	addAddress(customerId: string, address: Address): Promise<Customer | null>;
	updateAddress(customerId: string, addressId: string, patch: Partial<Omit<Address, 'id'>>): Promise<Customer | null>;
	deleteAddress(customerId: string, addressId: string): Promise<Customer | null>;
	/**
	 * Writes one saved address whole (`DEC-ADDRESS`): fields the new copy leaves out are gone, so a
	 * State code never outlives a change of country. Promoting it to default demotes the others.
	 */
	replaceAddress(customerId: string, address: Address): Promise<Customer | null>;
	/**
	 * Upserts the customer row.
	 *
	 * `customer.identities` is IGNORED. Identity links belong to `AuthIdentityRepository`, which
	 * attaches and detaches them one at a time; the field survives on `Customer` as a read
	 * projection, filled in on the way out. Accepting it here as well gave two writers to one
	 * collection, and the one that lived here replaced the whole set from whatever list a caller
	 * happened to hold.
	 */
	save(customer: Customer): Promise<Customer>;
	setPasswordHash(customerId: string, passwordHash: string): Promise<void>;
}

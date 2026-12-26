/**
 * The customer as OUR API returns it, mirroring `packages/contracts` `Customer`.
 *
 * Declared here rather than imported: neither Angular app depends on `@saha-textile/contracts`
 * — they consume the API over HTTP and hold their own view types, which is the same shape the
 * admin app follows. `check:route-contracts` is what keeps this honest against the real API.
 */
export interface ICustomerAddress {
	id: string;
	label?: string;
	fullName: string;
	line1: string;
	line2?: string;
	landmark?: string;
	city: string;
	state?: string;
	/** The State's code in its country's list (`WB`); rows saved before it existed hold only `state`. */
	subdivisionCode?: string;
	postalCode: string;
	country: string;
	/** The ISO code; rows saved before it existed hold only `country`. */
	countryCode?: string;
	/** Rows saved before the country rules hold only `phone`. */
	mobile?: ICustomerAddressPhone;
	altMobile?: ICustomerAddressPhone | null;
	phone?: string;
	isDefault: boolean;
}

/** A phone number as the server keeps it: the calling code and the number within that country, digits only. */
export interface ICustomerAddressPhone {
	countryCallingCode: string;
	number: string;
}

export interface ICustomerIdentity {
	provider: string;
	providerId?: string;
	email?: string;
}

export interface ICustomer {
	id: string;
	email: string | null;
	emailVerified: boolean;
	/** E.164, so it carries its own dial code. */
	phone: string | null;
	phoneVerified: boolean;
	displayName?: string;
	status: 'active' | 'pending' | 'disabled' | 'locked' | 'deleted';
	identities: ICustomerIdentity[];
	addresses: ICustomerAddress[];
	createdAt?: string;
	updatedAt?: string;
}

/** `GET /auth/storefront/me`. `user` is null for a guest. */
export interface IMeResponse {
	user: ICustomer | null;
}

import type { HttpContext } from '@angular/common/http';

import { Observable } from 'rxjs';

import type { SavedAddressWrite } from '@saha-textile/contracts';

export type CustomerStatus = 'active' | 'pending' | 'disabled' | 'locked' | 'deleted';

export type NotificationChannel = 'email' | 'sms' | 'whatsapp';

export interface CustomerAddress {
	id: string;
	label?: string;
	fullName: string;
	line1: string;
	line2?: string;
	city: string;
	state?: string;
	postalCode: string;
	country: string;
	phone?: string;
	isDefault: boolean;
}

export interface AdminCustomer {
	id: string;
	email: string | null;
	emailVerified: boolean;
	phone: string | null;
	phoneVerified: boolean;
	displayName?: string;
	status: CustomerStatus;
	/** When the customer finished signing up themselves; without it staff can't make the account active. */
	activatedAt?: string | null;
	addresses: CustomerAddress[];
	createdAt?: string;
	updatedAt?: string;
}

export interface AdminCustomerListResponse {
	items: AdminCustomer[];
	meta: {
		total: number;
		page: number;
		pageSize: number;
	};
}

export interface AdminCustomerListParams {
	page?: number;
	pageSize?: number;
	q?: string;
	/** The live directory never lists deleted customers; `listDeleted` is the recycle bin. */
	status?: Exclude<CustomerStatus, 'deleted'>;
}

/** Recycle-bin query (`GET /admin/customers/deleted`); the status is implied. */
export type AdminDeletedCustomerListParams = Omit<AdminCustomerListParams, 'status'>;

export interface CreateCustomerInput {
	displayName: string;
	email: string;
	phone: string;
	activationChannels: NotificationChannel[];
	/** The addresses typed with a new customer: saved with them in one step, or not at all. */
	addresses?: SavedAddressWrite[];
}

export interface UpdateCustomerInput {
	/** `updatedAt` of the customer the form was filled from: a save over somebody else's newer one is refused. */
	expectedUpdatedAt: string | null;
	displayName?: string;
	email?: string;
	phone?: string;
	status?: Exclude<CustomerStatus, 'deleted'>;
}

export interface CreateCustomerAddressInput {
	label?: string;
	fullName: string;
	line1: string;
	line2?: string;
	city: string;
	state: string;
	postalCode: string;
	country: string;
	phone: string;
	isDefault?: boolean;
}

export interface UpdateCustomerAddressInput {
	label?: string;
	fullName?: string;
	line1?: string;
	line2?: string;
	city?: string;
	state?: string;
	postalCode?: string;
	country?: string;
	phone?: string;
	isDefault?: boolean;
}

export interface ResendCustomerActivationInput {
	activationChannels: NotificationChannel[];
	/** `updatedAt` of the customer as staff saw them: an account somebody else disabled since is not put back to waiting. */
	expectedUpdatedAt: string | null;
}

export interface CustomerOrder {
	id: string;
	orderNumber: string;
	status: string;
	totalAmount: number;
	createdAt: string;
}

export interface CustomerOrdersListResponse {
	items: CustomerOrder[];
	meta: {
		total: number;
		page: number;
		pageSize: number;
		totalPages: number;
		hasNext: boolean;
		hasPrev: boolean;
	};
}

export interface CustomerOrdersListParams {
	page?: number;
	pageSize?: number;
	q?: string;
	startDate?: Date;
	endDate?: Date;
}

/**
 * Admin Customer CRM gateway — storefront account directory and activation.
 *
 * Separate from operator management (`AdminUsersGateway` / `/admin/users/**`).
 * Implements `DEC-ACCOUNT-SEPARATION` D3 customer surface.
 */
export abstract class AdminCustomersGateway {
	abstract list(params: AdminCustomerListParams): Observable<AdminCustomerListResponse>;

	abstract get(customerId: string): Observable<AdminCustomer>;

	/** `context`: what the form says of this save when it sends more than one (`once-saves.ts`). */
	abstract create(input: CreateCustomerInput, context?: HttpContext): Observable<AdminCustomer>;

	abstract update(customerId: string, input: UpdateCustomerInput): Observable<AdminCustomer>;

	abstract softDelete(customerId: string): Observable<AdminCustomer>;

	/** Soft-deleted customers. Needs `customer.restore` (`DEC-CUSTOMER-SOFT-DELETE-OPS`). */
	abstract listDeleted(params: AdminDeletedCustomerListParams): Observable<AdminCustomerListResponse>;

	/** Brings a deleted customer back with the status they had. Needs `customer.restore`. */
	abstract restore(customerId: string): Observable<AdminCustomer>;

	abstract resendActivation(customerId: string, input: ResendCustomerActivationInput): Observable<AdminCustomer>;

	abstract addAddress(
		customerId: string,
		input: CreateCustomerAddressInput,
		context?: HttpContext,
	): Observable<AdminCustomer>;

	abstract updateAddress(
		customerId: string,
		addressId: string,
		input: UpdateCustomerAddressInput,
	): Observable<AdminCustomer>;

	abstract deleteAddress(customerId: string, addressId: string): Observable<AdminCustomer>;

	abstract listOrders(customerId: string, params: CustomerOrdersListParams): Observable<CustomerOrdersListResponse>;
}

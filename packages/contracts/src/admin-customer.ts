import { z } from 'zod';

import { SavedAddressWrite } from './address-book';
import { EnglishName, filledFrom, Id, IsoDateTime, MAX_PAGE_SIZE, paginated } from './common';
import { AddressInput, Customer, CustomerStatus } from './customer';
import { NotificationChannel } from './notification';

/**
 * Query for `GET /admin/customers` — coerces string query params from HTTP.
 *
 * `q` is a case-insensitive tokenized contains search over email, phone, and displayName.
 * Each token must appear (in any order) as a substring in at least one of those fields.
 *
 * This is the DIRECTORY filter the repository understands, and it can name `status=deleted`.
 * The HTTP routes do not accept it as-is: `GET /admin/customers` takes
 * `LiveCustomerListQuery`, and soft-deleted rows are reached only through
 * `GET /admin/customers/deleted` (`customer.restore`, `DEC-CUSTOMER-SOFT-DELETE-OPS`). With no
 * status the directory is the live population, which is also the rule every report or export
 * follows: deleted customers appear only where they are explicitly asked for.
 */
export const CustomerListQuery = z.object({
	page: z.coerce.number().int().positive().default(1),
	pageSize: z.coerce.number().int().positive().max(MAX_PAGE_SIZE).default(24),
	q: z.string().trim().min(1).max(200).optional(),
	status: CustomerStatus.optional(),
	sort: z.enum(['displayName', 'createdAt']).optional(),
});
export type CustomerListQuery = z.infer<typeof CustomerListQuery>;

/**
 * Query for `GET /admin/customers` — the live directory.
 *
 * `status=deleted` is refused here rather than honoured: the recycle bin is its own route behind
 * its own permission, so holding `customer.index` alone never lists departed customers.
 */
export const LiveCustomerListQuery = CustomerListQuery.extend({
	status: CustomerStatus.exclude(['deleted']).optional(),
});
export type LiveCustomerListQuery = z.infer<typeof LiveCustomerListQuery>;

/** Query for `GET /admin/customers/deleted` — the recycle bin. The status is implied. */
export const DeletedCustomerListQuery = CustomerListQuery.omit({ status: true });
export type DeletedCustomerListQuery = z.infer<typeof DeletedCustomerListQuery>;

/** Paginated customer directory (`GET /admin/customers`). */
export const CustomerListResponse = paginated(Customer);
export type CustomerListResponse = z.infer<typeof CustomerListResponse>;

/**
 * Query for `GET /admin/customers/:customerId/orders`.
 *
 * Retrieves orders for a specific customer with optional filtering by search query,
 * date range, and pagination.
 */
export const CustomerOrdersQuery = z.object({
	page: z.coerce.number().int().positive().default(1),
	pageSize: z.coerce.number().int().positive().max(MAX_PAGE_SIZE).default(24),
	q: z.string().trim().min(1).max(200).optional(),
	startDate: z.coerce.date().optional(),
	endDate: z.coerce.date().optional(),
});
export type CustomerOrdersQuery = z.infer<typeof CustomerOrdersQuery>;

/** Paginated order list for a customer (`GET /admin/customers/:customerId/orders`). */
export const CustomerOrdersResponse = paginated(
	z.object({
		id: Id,
		orderNumber: z.string(),
		status: z.string(),
		totalAmount: z.number(),
		createdAt: IsoDateTime,
		/** The day of an order keyed later (`Order.orderedOn`): shown without a time. */
		orderedOn: z.string().optional(),
	}),
);
export type CustomerOrdersResponse = z.infer<typeof CustomerOrdersResponse>;

/**
 * Admin-created storefront account (`POST /admin/customers`).
 *
 * No password and no status: the account waits until the customer activates it with a one-time link, sent on the
 * selected channels (`customer_activation` template through `NotificationPort`).
 */
export const CreateCustomerRequest = z.object({
	displayName: EnglishName,
	email: z.email(),
	/** Required for CRM create (operator always collects a reachable phone). */
	phone: z.string().min(1).max(32),
	activationChannels: z.array(NotificationChannel).min(1),
	/**
	 * The addresses typed on the form, saved with the customer or not at all. Each is checked as one added later is, and a
	 * refusal names its place in this list (`addresses.1.postalCode`). Of several marked as the default the last one is it.
	 */
	addresses: z.array(SavedAddressWrite).optional(),
});
export type CreateCustomerRequest = z.infer<typeof CreateCustomerRequest>;

/**
 * The customer form (`PATCH /admin/customers/:customerId`). Soft-delete is `DELETE`, not here. `expectedUpdatedAt` is the
 * customer as the form was filled from them: the form sends the email and the mobile every time, so an older one would
 * give the account back to an address it no longer has. It is refused (`stale_revision`).
 */
export const UpdateCustomerRequest = z.object({
	expectedUpdatedAt: IsoDateTime.nullable(),
	displayName: EnglishName.optional(),
	email: z.email().optional(),
	/** When present, must be a non-empty phone — CRM edit always sends it. */
	phone: z.string().min(1).max(32).optional(),
	status: CustomerStatus.exclude(['deleted']).optional(),
});
export type UpdateCustomerRequest = z.infer<typeof UpdateCustomerRequest>;

/**
 * Address create body — server assigns `id`.
 * CRM always collects reachable phone + state; storefront `Address` stays looser.
 */
export const CreateCustomerAddressRequest = AddressInput.extend({
	phone: z.string().min(1).max(32),
	state: z.string().min(1),
});
export type CreateCustomerAddressRequest = z.infer<typeof CreateCustomerAddressRequest>;

/** Address patch — when phone/state are sent they must be non-empty. */
export const UpdateCustomerAddressRequest = AddressInput.partial().extend({
	phone: z.string().min(1).max(32).optional(),
	state: z.string().min(1).optional(),
});
export type UpdateCustomerAddressRequest = z.infer<typeof UpdateCustomerAddressRequest>;

/**
 * Re-send activation (`POST /admin/customers/:customerId/activation/resend`). Only for a customer who never finished
 * signing up; one staff disabled or locked waits for activation again with it, or the link could never open. Only then
 * is `expectedUpdatedAt` compared, the customer's own `updatedAt` as staff saw it: an account somebody else disabled
 * since is left as it is.
 *
 * Channels are optional on resend: omit to reuse the last set the service remembered
 * is not persisted yet, so callers should restate them. Min 1 when provided.
 */
export const ResendCustomerActivationRequest = z.object({
	activationChannels: z.array(NotificationChannel).min(1),
	...filledFrom,
});
export type ResendCustomerActivationRequest = z.infer<typeof ResendCustomerActivationRequest>;

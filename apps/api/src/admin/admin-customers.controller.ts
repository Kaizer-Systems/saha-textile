import {
	Body,
	Controller,
	Delete,
	ForbiddenException,
	Get,
	Param,
	Patch,
	Post,
	Query,
	Req,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	CreateCustomerRequest,
	type Customer,
	type CustomerListResponse,
	CustomerOrdersQuery,
	type CustomerOrdersResponse,
	DeletedCustomerListQuery,
	LiveCustomerListQuery,
	ResendCustomerActivationRequest,
	SavedAddressPatch,
	SavedAddressWrite,
	UpdateCustomerRequest,
} from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import { AddressBookService } from '../addresses/address-book.service';
import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { AdminCustomersService, type TypedAddresses } from './admin-customers.service';
import { CustomerLifecycleService, type LifecycleActor } from './customer-lifecycle.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Admin Customer CRM — directory, create/activate, profile/address edits, soft delete, and the
 * recycle bin with restore (`DEC-CUSTOMER-SOFT-DELETE-OPS`).
 *
 * Operators only reach this surface (`DEC-ACCOUNT-SEPARATION` D3). Storefront customers
 * never share `/admin/users/**`; those codes stay operator-scoped.
 */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound('customers belong to the company, not to a location')
@Controller('admin/customers')
export class AdminCustomersController {
	constructor(
		private readonly customers: AdminCustomersService,
		private readonly lifecycle: CustomerLifecycleService,
		/** Adding and changing an address: the address book's checks, as `address-book` and both checkouts use. */
		private readonly book: AddressBookService,
	) {}

	@Get()
	@RequirePermissions('customer.index')
	@ApiOperation({
		operationId: 'listCustomers',
		summary: 'Paginated live customer directory (optional search/status; never deleted customers)',
	})
	list(
		@Query(new ZodValidationPipe(LiveCustomerListQuery)) query: LiveCustomerListQuery,
	): Promise<CustomerListResponse> {
		return this.customers.list(query);
	}

	/**
	 * The recycle bin. Its own route, so the permission is declared where `check-route-authorization`
	 * can see it rather than decided from a query value inside a handler. Static, so it wins over
	 * `:customerId` regardless of declaration order.
	 */
	@Get('deleted')
	@RequirePermissions('customer.restore')
	@ApiOperation({ operationId: 'listDeletedCustomers', summary: 'Paginated soft-deleted customers (recycle bin)' })
	listDeleted(
		@Query(new ZodValidationPipe(DeletedCustomerListQuery)) query: DeletedCustomerListQuery,
	): Promise<CustomerListResponse> {
		return this.customers.list({ ...query, status: 'deleted' });
	}

	@Post()
	@AddsOnce<AdminCustomersController>('customer', ({ customers }, { id }) => customers.get(id))
	@RequirePermissions('customer.create')
	@ApiOperation({
		operationId: 'createCustomer',
		summary: 'Create a customer without password, with any addresses typed; mint activation on selected channels',
	})
	async create(
		@Body(new ZodValidationPipe(CreateCustomerRequest)) body: CreateCustomerRequest,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<Customer> {
		return this.customers.create(body, await this.typedWith(body.addresses ?? [], principal));
	}

	/** Addresses typed with a new customer ask for the permission, and pass the checks, of one added to a saved customer. */
	private async typedWith(
		typed: readonly SavedAddressWrite[],
		principal: AuthenticatedPrincipal | undefined,
	): Promise<TypedAddresses | null> {
		if (!typed.length) return null;
		if (!principal) throw new UnauthorizedException('Authentication required');
		if (!principal.permissions.includes('customer.update'))
			throw new ForbiddenException('Insufficient permissions');
		return { addresses: await this.book.checkedList(typed), staff: principal.userId };
	}

	@Get(':customerId')
	@RequirePermissions('customer.index')
	@ApiOperation({ operationId: 'getCustomer', summary: 'Customer detail' })
	get(@Param('customerId') customerId: string): Promise<Customer> {
		return this.customers.get(customerId);
	}

	@Get(':customerId/orders')
	@RequirePermissions('customer.index')
	@ApiOperation({ operationId: 'listCustomerOrders', summary: 'List orders for a specific customer' })
	listOrders(
		@Param('customerId') customerId: string,
		@Query(new ZodValidationPipe(CustomerOrdersQuery)) query: CustomerOrdersQuery,
	): Promise<CustomerOrdersResponse> {
		return this.customers.listOrders(customerId, query);
	}

	@Patch(':customerId')
	@RequirePermissions('customer.update')
	@ApiOperation({
		operationId: 'updateCustomer',
		summary: 'Patch customer profile fields; a changed sign-in email or mobile is its own audited step',
	})
	async update(
		@Param('customerId') customerId: string,
		@Body(new ZodValidationPipe(UpdateCustomerRequest)) body: UpdateCustomerRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		const { email, phone, expectedUpdatedAt, ...profile } = body;
		const actor = actorOf(principal, request);
		// The sign-in address has its own audited change, which the directory service never writes. The rest of the form
		// goes in the same step: all of it is saved, or none.
		return this.lifecycle.changeSignInAddress(customerId, { email, phone }, actor, {
			expectedUpdatedAt,
			save: () => this.customers.update(customerId, profile, actor.actorUserId),
		});
	}

	@Delete(':customerId')
	@RequirePermissions('customer.destroy')
	@ApiOperation({
		operationId: 'deleteCustomer',
		summary: 'Soft-delete a customer: ends sessions, revokes links and codes, releases Google/Facebook (audited)',
	})
	softDelete(
		@Param('customerId') customerId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		return this.lifecycle.softDelete(customerId, actorOf(principal, request));
	}

	@Post(':customerId/restore')
	@RequirePermissions('customer.restore')
	@ApiOperation({
		operationId: 'restoreCustomer',
		summary:
			'Restore a soft-deleted customer to its previous status; refused if the email/phone is taken (audited)',
	})
	restore(
		@Param('customerId') customerId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		return this.lifecycle.restore(customerId, actorOf(principal, request));
	}

	@Post(':customerId/activation/resend')
	@AddsOnce<AdminCustomersController>('customerActivation', ({ customers }, { params }) =>
		customers.get(String(params.customerId)),
	)
	@RequirePermissions('customer.update')
	@ApiOperation({
		operationId: 'resendCustomerActivation',
		summary: 'New activation links for a customer who never finished signing up; the account waits for them again',
	})
	resend(
		@Param('customerId') customerId: string,
		@Body(new ZodValidationPipe(ResendCustomerActivationRequest)) body: ResendCustomerActivationRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		return this.customers.resendActivation(customerId, body, actorOf(principal, request).actorUserId);
	}

	@Post(':customerId/addresses')
	@AddsOnce<AdminCustomersController>('customerAddress', ({ book }, { id, params }) =>
		book.withAddress(String(params.customerId), id),
	)
	@RequirePermissions('customer.update')
	@ApiOperation({
		operationId: 'addCustomerAddress',
		summary: 'Add a saved address, checked against the country rules',
	})
	async addAddress(
		@Param('customerId') customerId: string,
		@Body(new ZodValidationPipe(SavedAddressWrite)) body: SavedAddressWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		const { actorUserId } = actorOf(principal, request);
		await this.customers.get(customerId);
		return this.book.add(customerId, body, actorUserId);
	}

	@Patch(':customerId/addresses/:addressId')
	@RequirePermissions('customer.update')
	@ApiOperation({
		operationId: 'updateCustomerAddress',
		summary: 'Change some fields of a saved address; the whole address is checked again',
	})
	updateAddress(
		@Param('customerId') customerId: string,
		@Param('addressId') addressId: string,
		@Body(new ZodValidationPipe(SavedAddressPatch)) body: SavedAddressPatch,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		return this.book.patch(customerId, addressId, body, actorOf(principal, request).actorUserId);
	}

	@Delete(':customerId/addresses/:addressId')
	@RequirePermissions('customer.update')
	@ApiOperation({ operationId: 'deleteCustomerAddress', summary: 'Remove a saved address' })
	deleteAddress(
		@Param('customerId') customerId: string,
		@Param('addressId') addressId: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<Customer> {
		return this.customers.deleteAddress(customerId, addressId, actorOf(principal, request).actorUserId);
	}
}

function actorOf(principal: AuthenticatedPrincipal | undefined, request: FastifyRequest): LifecycleActor {
	if (!principal) throw new UnauthorizedException('Authentication required');
	return { actorUserId: principal.userId, requestId: typeof request.id === 'string' ? request.id : null };
}

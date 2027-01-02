import { Body, Controller, Inject, NotFoundException, Optional, Patch, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { type Customer, UpdateOwnProfileRequest } from '@saha-textile/contracts';
import type { AdminOrderRepository, CustomerRepository, TransactionManagerPort } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { ADMIN_ORDER_REPOSITORY, CUSTOMER_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';

/**
 * The signed-in customer's own profile.
 *
 * No customer id in the route: the owner comes from the session, so this cannot be pointed at
 * anybody else's account.
 *
 * What it accepts is deliberately narrow — see `UpdateOwnProfileRequest`. Email and phone are
 * login credentials, and moving one is how an attacker with a live session makes their access
 * permanent; that needs proof and verification, not a patch field.
 */
@ApiTags(API_TAGS.storefrontAccount)
@Controller('storefront/account/profile')
@Audience('storefront')
export class StorefrontProfileController {
	constructor(
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		/** Copy check 9: the customer's orders are found by their new name too. */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'addBuyerSearchName'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	@Patch()
	@ApiOperation({ operationId: 'updateOwnProfile', summary: "Change the current account's display name" })
	async update(
		@Body(new ZodValidationPipe(UpdateOwnProfileRequest)) body: UpdateOwnProfileRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<Customer> {
		if (!principal) throw new UnauthorizedException('Authentication required');

		const displayName = body.displayName.trim();
		return this.transactions.withTransaction(async (context) => {
			const updated = await this.customers.update(principal.userId, { displayName });
			if (!updated) throw new NotFoundException('Account not found');
			// Copy check 9: orders keep the name they were placed under and are found by the new one too, in the same step.
			await this.orders?.addBuyerSearchName({ customerId: principal.userId }, displayName, context);
			return updated;
		});
	}
}

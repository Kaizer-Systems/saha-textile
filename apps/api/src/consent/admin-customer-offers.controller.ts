import { Body, Controller, Get, Inject, Param, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdminCustomerOffersQuery,
	type AdminCustomerOffersResponse,
	AdminOffersStopRequest,
} from '@saha-textile/contracts';
import type { AdminUserRepository } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ADMIN_USER_REPOSITORY } from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { MarketingConsentService } from './marketing-consent.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Admin › Customer › Offers (consent brief, approved 23 Dec 2026): each channel's state and the history, which nobody
 * can edit or delete; and "Stop at the customer's request". Staff can stop offers, never start them: a yes given on the
 * phone cannot be proved.
 */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound('a customer’s consent to offers: customers belong to the company, not to a location')
@Controller('admin/customers/:customerId/offers')
export class AdminCustomerOffersController {
	constructor(
		private readonly consents: MarketingConsentService,
		@Inject(ADMIN_USER_REPOSITORY) private readonly staff: Pick<AdminUserRepository, 'findById'>,
	) {}

	@Get()
	@RequirePermissions('customer.index')
	@ApiOperation({ operationId: 'getCustomerOffers', summary: 'A customer’s offer switches and their history' })
	get(
		@Param('customerId') customerId: string,
		@Query(new ZodValidationPipe(AdminCustomerOffersQuery)) query: AdminCustomerOffersQuery,
	): Promise<AdminCustomerOffersResponse> {
		return this.consents.adminView(customerId, query);
	}

	@Post('stop')
	@RequirePermissions('customer.update')
	@ApiOperation({ operationId: 'stopCustomerOffers', summary: 'Stop offers at the customer’s request' })
	async stop(
		@Param('customerId') customerId: string,
		@Body(new ZodValidationPipe(AdminOffersStopRequest)) body: AdminOffersStopRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<AdminCustomerOffersResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		const user = await this.staff.findById(principal.userId);
		const name = user?.displayName?.trim() || user?.email || principal.userId;
		return this.consents.adminStop(customerId, body, { id: principal.userId, name }, { page: 1, pageSize: 20 });
	}
}

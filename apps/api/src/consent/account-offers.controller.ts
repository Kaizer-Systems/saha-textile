import { Body, Controller, Get, Put, Req, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AccountOffersResponse, AccountOffersUpdateRequest } from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { MarketingConsentService } from './marketing-consent.service';
import { consentMeta } from './request-meta';

/**
 * Account › Notifications: the signed-in customer's two offer switches, email and SMS (consent brief, approved 23 Dec
 * 2026). No customer id in the route: the owner comes from the session. A switch saves at once (double-submit CSRF).
 */
@ApiTags(API_TAGS.storefrontAccount)
@Controller('storefront/account/offers')
@Audience('storefront')
export class AccountOffersController {
	constructor(private readonly consents: MarketingConsentService) {}

	@Get()
	@ApiOperation({ operationId: 'getOwnOffers', summary: 'The account’s offer switches, email and SMS' })
	get(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<AccountOffersResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.consents.accountView(principal.userId);
	}

	@Put()
	@ApiOperation({ operationId: 'setOwnOffers', summary: 'Turn one offer switch on or off, saved at once' })
	set(
		@Body(new ZodValidationPipe(AccountOffersUpdateRequest)) body: AccountOffersUpdateRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<AccountOffersResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.consents.setFromAccount(principal.userId, body, consentMeta(request, body));
	}
}

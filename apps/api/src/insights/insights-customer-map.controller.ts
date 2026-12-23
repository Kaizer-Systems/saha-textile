import { Controller, Get, Header, Inject, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InsightQuery } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { InsightsCustomerMapService } from './insights-customer-map.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/**
 * The customer map of Insights (Customers tab). Needs `insights.index` and the Customers tab; figures
 * change with every order, so nothing is cached.
 */
@ApiTags(API_TAGS.insights)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/insights')
export class InsightsCustomerMapController {
	constructor(
		@Inject(InsightsCustomerMapService)
		private readonly customers: Pick<InsightsCustomerMapService, 'map'>,
	) {}

	@Get('customers/map')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsCustomerMap',
		summary: 'Customers State by State, placed where their orders were delivered, with their splits',
	})
	map(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightQuery)) query: InsightQuery,
	) {
		return this.customers.map(principal, query);
	}
}

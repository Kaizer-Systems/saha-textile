import { Controller, Get, Header, Inject, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InsightGlobeOrdersQuery, InsightGlobeQuery } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { InsightsGlobeService } from './insights-globe.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/**
 * The order globe on the Insights dashboard. Counts need `insights.index` and the Overview tab; a place's
 * orders also need `order.index`, as Admin › Orders does. Figures change with every order: nothing is cached.
 */
@ApiTags(API_TAGS.insights)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/insights/globe')
export class InsightsGlobeController {
	constructor(
		@Inject(InsightsGlobeService)
		private readonly globe: Pick<InsightsGlobeService, 'places' | 'orders'>,
	) {}

	@Get('places')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsGlobePlaces',
		summary: 'Orders per continent, country, State, city or postal code, counted where they ship to',
	})
	places(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightGlobeQuery)) query: InsightGlobeQuery,
	) {
		return this.globe.places(principal, query);
	}

	@Get('orders')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index', 'order.index')
	@ApiOperation({
		operationId: 'insightsGlobeOrders',
		summary: "A place's orders, newest first, with how many it has in the dates",
	})
	orders(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightGlobeOrdersQuery)) query: InsightGlobeOrdersQuery,
	) {
		return this.globe.orders(principal, query);
	}
}

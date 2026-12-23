import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	InsightBreakdownQuery,
	InsightEventsQuery,
	InsightQuery,
	InsightReorderQuery,
	InsightSeriesQuery,
	InsightSourceBreakdownQuery,
	InsightUnitEconomicsQuery,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { InsightsSalesService } from './insights-sales.service';
import { InsightsSourceService } from './insights-source.service';
import { InsightsStockService } from './insights-stock.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

const range = new ZodValidationPipe(InsightQuery);

/**
 * Business Insights figures (admin › Insights, owner-approved 2026-11-29). Every route needs
 * `insights.index`; the services also check the viewer's tabs and, for cost and books, `stock.cost`
 * and `accounts.index`. Figures change with every order, so nothing is cached.
 */
@ApiTags(API_TAGS.insights)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/insights')
export class InsightsController {
	constructor(
		private readonly sales: InsightsSalesService,
		private readonly stock: InsightsStockService,
		private readonly sources: InsightsSourceService,
	) {}

	/* ---- overview and builder ---- */

	@Get('overview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsOverview',
		summary: 'Tiles and their small trends for the dates and filters chosen',
	})
	overview(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.overview(principal, query);
	}

	@Get('series')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsSeries',
		summary: 'One figure over time, with the compare range moved onto the same days',
	})
	series(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightSeriesQuery)) query: InsightSeriesQuery,
	) {
		return this.sales.series(principal, query);
	}

	@Get('breakdown')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsBreakdown',
		summary: 'One figure grouped (and optionally split) by any dimension',
	})
	breakdown(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightBreakdownQuery)) query: InsightBreakdownQuery,
	) {
		return this.sales.breakdown(principal, query);
	}

	@Get('source-breakdown')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsSourceBreakdown',
		summary: 'Returns, stock, purchases or running costs grouped (and optionally split) for the chart builder',
	})
	sourceBreakdown(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightSourceBreakdownQuery)) query: InsightSourceBreakdownQuery,
	) {
		return this.sources.breakdown(principal, query);
	}

	/* ---- stock and products ---- */

	@Get('stock/restock')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsRestock',
		summary: 'Sarees running out soon, with when and how many to order (E6)',
	})
	restock(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.restock(principal);
	}

	@Get('stock/stock-outs')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsStockOuts', summary: 'Sarees sold out more than once in 90 days (E7)' })
	stockOuts(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.stockOuts(principal);
	}

	@Get('stock/ageing')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsAgeing', summary: 'Stock by kind and time since a piece last sold (E8)' })
	ageing(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.ageing(principal);
	}

	@Get('stock/cover')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsCover', summary: 'Weeks of stock by kind (D17)' })
	cover(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.cover(principal);
	}

	@Get('stock/sell-through')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsSellThrough',
		summary: 'Share of stock sold, this season against the last (D10)',
	})
	sellThrough(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.sellThrough(principal);
	}

	@Get('stock/fabric-colour')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsFabricColour', summary: 'Sell-through for each fabric and colour (D12)' })
	fabricColour(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.stock.fabricColour(principal, query);
	}

	@Get('stock/gmroi')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsGmroi', summary: 'Margin earned per rupee of stock, by kind (D11)' })
	gmroi(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.stock.gmroi(principal, query);
	}

	@Get('stock/missed')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsMissed', summary: 'Sales missed while sold out, by kind (D19)' })
	missed(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.stock.missed(principal, query);
	}

	@Get('stock/reorder')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsReorder',
		summary: "One saree's stock over four months with its reorder point (D16)",
	})
	reorder(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightReorderQuery)) query: InsightReorderQuery,
	) {
		return this.stock.reorder(principal, query.variant);
	}

	@Get('stock/suppliers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsSuppliers', summary: 'Supplier scorecard (D18)' })
	suppliers(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.stock.suppliers(principal, query);
	}

	@Get('products/abc')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsAbc', summary: 'Sarees in A, B, C and X, Y, Z (D7, D8)' })
	abc(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.stock.abc(principal, query);
	}

	@Get('products/rising')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsRising', summary: 'Sarees selling faster in the last two weeks (E4)' })
	rising(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.rising(principal);
	}

	@Get('products/portfolio')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsPortfolio', summary: 'Kinds by growth and margin (D9)' })
	portfolio(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.stock.portfolio(principal, query);
	}

	@Get('products/basket')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsBasket', summary: 'Kinds bought together (D14)' })
	basket(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.basket(principal, query);
	}

	@Get('products/order-values')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsOrderValues', summary: 'Order bills by kind, as dots (D13)' })
	orderValues(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.orderValues(principal, query);
	}

	@Get('products/return-reasons')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsReturnReasons', summary: 'Why things come back (D15)' })
	returnReasons(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.returnReasons(principal, query);
	}

	/* ---- sales ---- */

	@Get('sales/bridge')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsBridge', summary: 'Sales change split into volume, price and mix (D1)' })
	bridge(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.bridge(principal, query);
	}

	@Get('sales/calendar')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsCalendar', summary: 'Sales of every day of the last year (D2)' })
	calendar(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.calendar(principal);
	}

	@Get('sales/season-wheel')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsSeasonWheel', summary: 'Monthly sales of three financial years (D3)' })
	seasonWheel(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.seasonWheel(principal);
	}

	@Get('sales/festival-lift')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsFestivalLift',
		summary: 'How much busier each season is, in India and abroad (D4)',
	})
	festivalLift(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.festivalLift(principal);
	}

	@Get('sales/forecast')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsForecast', summary: 'The next eight weeks, estimated (D5)' })
	forecast(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.forecast(principal);
	}

	@Get('sales/events')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsEvents', summary: 'A sale event against what was expected without it (D6)' })
	events(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightEventsQuery)) query: InsightEventsQuery,
	) {
		return this.sales.events(principal, query.event);
	}

	/* ---- customers ---- */

	@Get('customers/rfm')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsRfm', summary: 'Customer groups by recency, frequency and money (D20)' })
	rfm(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.rfm(principal);
	}

	@Get('customers/cohorts')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsCohorts', summary: 'Do new customers come back (D21)' })
	cohorts(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.cohorts(principal);
	}

	@Get('customers/repeat-gap')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsRepeatGap', summary: 'Days between first and second orders (D22)' })
	repeatGap(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.sales.repeatGap(principal);
	}

	@Get('customers/abroad')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({
		operationId: 'insightsAbroad',
		summary: 'Sales abroad by country with PayPal fees and markup (D24)',
	})
	abroad(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.abroad(principal, query);
	}

	/* ---- money ---- */

	@Get('money/unit-economics')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsUnitEconomics', summary: 'What one average order leaves behind (D25)' })
	unitEconomics(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(InsightUnitEconomicsQuery)) query: InsightUnitEconomicsQuery,
	) {
		return this.sales.unitEconomics(principal, query);
	}

	@Get('money/profit')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsProfit', summary: 'From what customers paid down to profit (E14)' })
	profit(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.profit(principal, query);
	}

	@Get('money/costs')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsCosts', summary: 'Running costs by head (D27)' })
	costs(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.costs(principal, query);
	}

	/* ---- orders and demand ---- */

	@Get('orders/flow')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsFlow', summary: 'Orders from placing to doorstep (D28)' })
	flow(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.flow(principal, query);
	}

	@Get('orders/delivery')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsDelivery', summary: 'Delivery days by zone (D29)' })
	delivery(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.delivery(principal, query);
	}

	@Get('orders/returns-by-state')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsReturnsByState', summary: 'Returns and undelivered parcels by State (D30)' })
	returnsByState(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.returnsByState(principal, query);
	}

	@Get('demand/board')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsDemand', summary: 'Demand score per saree (D31)' })
	demand(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.demand(principal, query);
	}

	@Get('demand/search-misses')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('insights.index')
	@ApiOperation({ operationId: 'insightsSearchMisses', summary: 'Searches that found nothing (D32)' })
	searchMisses(@Principal() principal: AuthenticatedPrincipal | undefined, @Query(range) query: InsightQuery) {
		return this.sales.searchMisses(principal, query);
	}
}

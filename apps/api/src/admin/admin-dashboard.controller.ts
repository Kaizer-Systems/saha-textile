import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type DashboardCustomersResponse,
	DashboardMonthlyQuery,
	type DashboardMonthlyRevenueResponse,
	type DashboardOrdersResponse,
	DashboardPeriodQuery,
	type DashboardRecentOrdersResponse,
	type DashboardReviewsResponse,
	type DashboardRevenueResponse,
	type DashboardSalesByStoreResponse,
	type DashboardStockResponse,
	DashboardStockQuery,
	type DashboardTopProductsResponse,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { AdminDashboardService } from './admin-dashboard.service';
import { seeList } from '../locations/location-reach.guard';
import { EveryPlaceOnly, NotPlaceBound, WithinReach } from '../locations/place.decorator';

/**
 * Data for the widgets on the admin home page.
 *
 * Each route requires that widget's own permission, so a role the owner has not granted a
 * widget gets a `403` here, whatever the screen shows. Hiding the widget is convenience; this
 * is the control. The figures change with every order, so nothing is cached.
 */
@ApiTags(API_TAGS.insights)
@Audience('admin')
@Controller('admin/dashboard')
export class AdminDashboardController {
	constructor(private readonly dashboard: AdminDashboardService) {}

	@EveryPlaceOnly('see')
	@Get('revenue')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.revenue')
	@ApiOperation({ operationId: 'getDashboardRevenue', summary: 'Revenue for one period (Total Revenue tile)' })
	revenue(
		@Query(new ZodValidationPipe(DashboardPeriodQuery)) query: DashboardPeriodQuery,
	): Promise<DashboardRevenueResponse> {
		return this.dashboard.revenue(query);
	}

	@EveryPlaceOnly('see')
	@Get('revenue/monthly')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.revenue')
	@ApiOperation({
		operationId: 'getDashboardMonthlyRevenue',
		summary: 'Revenue, orders, returns and the same month last year, by month, for one period',
	})
	monthlyRevenue(
		@Query(new ZodValidationPipe(DashboardMonthlyQuery)) query: DashboardMonthlyQuery,
	): Promise<DashboardMonthlyRevenueResponse> {
		return this.dashboard.monthlyRevenue(query);
	}

	@EveryPlaceOnly('see')
	@Get('sales-by-store')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.revenue')
	@ApiOperation({ operationId: 'getDashboardSalesByStore', summary: 'The last 12 months of sales by store' })
	salesByStore(): Promise<DashboardSalesByStoreResponse> {
		return this.dashboard.salesByStore();
	}

	@EveryPlaceOnly('see')
	@Get('orders')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.orders')
	@ApiOperation({ operationId: 'getDashboardOrders', summary: 'Order count for one period (Total Orders tile)' })
	orders(
		@Query(new ZodValidationPipe(DashboardPeriodQuery)) query: DashboardPeriodQuery,
	): Promise<DashboardOrdersResponse> {
		return this.dashboard.orders(query);
	}

	@WithinReach('see')
	@Get('orders/recent')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.orders')
	@ApiOperation({ operationId: 'getDashboardRecentOrders', summary: 'The newest orders' })
	recentOrders(@Principal() principal?: AuthenticatedPrincipal): Promise<DashboardRecentOrdersResponse> {
		// A list of records: the orders of the locations the person may see.
		return this.dashboard.recentOrders(seeList(principal));
	}

	@NotPlaceBound('the count of customers: customers belong to the company, not to a location')
	@Get('customers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.customers')
	@ApiOperation({ operationId: 'getDashboardCustomers', summary: 'Customer count, leaving out deleted accounts' })
	customers(): Promise<DashboardCustomersResponse> {
		return this.dashboard.customerCount();
	}

	@EveryPlaceOnly('see')
	@Get('top-products')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.top_products')
	@ApiOperation({ operationId: 'getDashboardTopProducts', summary: 'Best sellers for one period' })
	topProducts(
		@Query(new ZodValidationPipe(DashboardPeriodQuery)) query: DashboardPeriodQuery,
	): Promise<DashboardTopProductsResponse> {
		return this.dashboard.topProducts(query);
	}

	@NotPlaceBound(
		'the lowest stock across the company: quantities are open to anyone who may see stock (owner, 7 Dec 2026)',
	)
	@Get('stock')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.stock')
	@ApiOperation({ operationId: 'getDashboardStock', summary: 'Live variants with the lowest stock' })
	stock(
		@Query(new ZodValidationPipe(DashboardStockQuery)) query: DashboardStockQuery,
	): Promise<DashboardStockResponse> {
		return this.dashboard.stock(query);
	}

	@NotPlaceBound('the newest product reviews: reviews belong to products, not to a location')
	@Get('reviews')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('dashboard.reviews')
	@ApiOperation({ operationId: 'getDashboardReviews', summary: 'The newest reviews, in any moderation state' })
	reviews(): Promise<DashboardReviewsResponse> {
		return this.dashboard.reviews();
	}
}

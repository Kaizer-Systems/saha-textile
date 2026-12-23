import { Controller, Get, Param, Query, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal } from '../auth/session.guard';
import { OrdersService } from './orders.service';
import { API_TAGS } from '../openapi-tags';

/**
 * The shopper's own orders. Both routes are authenticated by the global `SessionGuard` (there is no `@Public()`),
 * take only a storefront session, and read by the signed-in shopper's own id, so nobody reads another person's
 * order by guessing a number.
 *
 * `POST /orders`, `GET /orders`, `GET /orders/:id` and `PATCH /orders/:id/status` were removed on the owner's
 * written word of 23 Dec 2026 (audit D-12, B-19). Nothing in the shop or the admin called them: checkout makes
 * orders, and the admin reads and moves them through `/admin/orders`, under its permissions and place rules.
 */
@ApiTags(API_TAGS.orders)
@Audience('storefront')
@Controller('orders')
export class OrdersController {
	constructor(private readonly orders: OrdersService) {}

	@Get('mine')
	@ApiOperation({
		operationId: 'listMyShopOrders',
		summary: 'The signed-in shopper’s own orders, as the shop shows them',
	})
	mine(
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query('page') page?: string,
		@Query('pageSize') pageSize?: string,
	) {
		if (!principal || principal.audience !== 'storefront') throw new UnauthorizedException();
		const size = Math.min(50, Math.max(1, Number(pageSize) || 10));
		return this.orders.shopList(principal.userId, { page: Math.max(1, Number(page) || 1), pageSize: size });
	}

	@Get('mine/:orderNumber')
	@ApiOperation({ operationId: 'getMyShopOrder', summary: 'One of the signed-in shopper’s own orders' })
	mineOne(@Param('orderNumber') orderNumber: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		if (!principal || principal.audience !== 'storefront') throw new UnauthorizedException();
		return this.orders.shopView(principal.userId, orderNumber);
	}
}

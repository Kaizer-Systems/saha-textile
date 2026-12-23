import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { API_TAGS } from '../openapi-tags';
import { MoneyHeldService } from './money-held.service';
import { WithinReach } from '../locations/place.decorator';

/**
 * Where held money waits (Order to Invoice brief, round 4, pictures 29 and 31): a customer's or business account's orders
 * holding money for them, beside the "Owed by the customer" card's own reads. Needs the page's own view and Orders ›
 * View; staff who work at some places see only those places' orders.
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin')
export class MoneyHeldController {
	constructor(private readonly held: MoneyHeldService) {}

	@WithinReach('see')
	@Get('customers/:id/money-held')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('customer.index', 'order.index')
	@ApiOperation({ operationId: 'getCustomerMoneyHeld', summary: 'A customer’s orders holding money for them' })
	customer(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.held.forOwner(id, principal);
	}

	@WithinReach('see')
	@Get('businesses/:id/money-held')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('business.index', 'order.index')
	@ApiOperation({
		operationId: 'getBusinessMoneyHeld',
		summary: 'A business account’s orders holding money for them',
	})
	business(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.held.forOwner(id, principal);
	}
}

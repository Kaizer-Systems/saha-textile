import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RupeeOrderWrite } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AtPlace } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { RupeeOrderService } from './rupee-order.service';

/** "Switch to ₹" on an unpaid order in another currency (owner, 25 Dec 2026). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders')
export class RupeeOrderController {
	constructor(private readonly rupees: RupeeOrderService) {}

	@AtPlace('order', 'act')
	@Post(':id/switch-to-rupees')
	@HttpCode(200)
	// It cancels one order and makes another, so it needs both.
	@RequirePermissions('order.cancel', 'order.create')
	@ApiOperation({
		operationId: 'switchAdminOrderToRupees',
		summary: 'Cancel an unpaid order in another currency and make it again in rupees; answers with the new order',
	})
	switchToRupees(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(RupeeOrderWrite)) body: RupeeOrderWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.rupees.switch(id, body, {
			id: principal?.userId ?? null,
			name: null,
			...(principal?.reach ? { act: principal.reach.act } : {}),
		});
	}
}

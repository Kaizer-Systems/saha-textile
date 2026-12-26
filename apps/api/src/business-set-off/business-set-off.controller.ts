import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SetOffChoicesQuery, SetOffReverseWrite, SetOffWrite } from '@saha-textile/contracts';

import { actorOf } from '../admin-orders/admin-orders.controller';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { BusinessSetOffService } from './business-set-off.service';

/** Set-off between a business's two accounts (brief so02–so04), on its page in Customers › Businesses. */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound('a business’s set-offs are with the company, whichever location its orders and bills are for')
@Controller('admin/businesses')
export class AdminBusinessSetOffController {
	constructor(private readonly setOffs: BusinessSetOffService) {}

	@Get('set-off-switch')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('business.settle')
	@ApiOperation({
		operationId: 'getSetOffSwitch',
		summary:
			'Whether the company allows set-offs (Settings › Features), before an agreement is saved on a business',
	})
	async switched() {
		return { on: await this.setOffs.allowedNow() };
	}

	@Get(':id/set-off-choices')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('business.settle')
	@ApiOperation({
		operationId: 'getSetOffChoices',
		summary: 'What a set-off on one day could settle: unpaid bills, invoiced orders, and the most it can come to',
	})
	choices(@Param('id') id: string, @Query(new ZodValidationPipe(SetOffChoicesQuery)) query: SetOffChoicesQuery) {
		return this.setOffs.choices(id, query.on);
	}

	@Post(':id/set-offs')
	@RequirePermissions('business.settle')
	@ApiOperation({
		operationId: 'recordSetOff',
		summary: 'Record a set-off (JV number): its entry, both accounts, and the bills and orders it settles',
	})
	record(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SetOffWrite)) body: SetOffWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.setOffs.record(id, body, actorOf(principal));
	}

	@Post(':id/set-offs/:documentId/reverse')
	@HttpCode(200)
	@RequirePermissions('business.settle')
	@ApiOperation({
		operationId: 'reverseSetOff',
		summary: 'Undo a set-off on a day, with its reason: a reversing entry, and every bill and order as before',
	})
	undo(
		@Param('id') id: string,
		@Param('documentId') documentId: string,
		@Body(new ZodValidationPipe(SetOffReverseWrite)) body: SetOffReverseWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.setOffs.undo(id, documentId, body, actorOf(principal));
	}
}

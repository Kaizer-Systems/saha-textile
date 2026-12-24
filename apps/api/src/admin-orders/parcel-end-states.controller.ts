import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ParcelBackOnWayWrite } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AtPlace } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { ParcelEndStatesService } from './parcel-end-states.service';

/** A parcel marked delivered, come back or lost by mistake is set back to "on the way" (Order, Parcels). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders')
export class ParcelEndStatesController {
	constructor(private readonly parcels: ParcelEndStatesService) {}

	@AtPlace('order', 'act')
	@Post(':id/parcels/:shipmentId/back-on-way')
	@HttpCode(200)
	@RequirePermissions('order.ship')
	@ApiOperation({
		operationId: 'setAdminOrderParcelBackOnWay',
		summary: 'Set a parcel marked delivered, come back or lost by mistake back to on the way, with the reason',
	})
	backOnWay(
		@Param('id') id: string,
		@Param('shipmentId') shipmentId: string,
		@Body(new ZodValidationPipe(ParcelBackOnWayWrite)) body: ParcelBackOnWayWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.parcels.backOnWay(id, shipmentId, body, { id: principal?.userId ?? null, name: null });
	}
}

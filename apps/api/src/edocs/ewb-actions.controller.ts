import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	EWayBillActionsQuery,
	EWayBillCancelWrite,
	EWayBillExtendWrite,
	EWayBillPartBWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { EWayBillActionsService } from './ewb-actions.service';
import { AtPlace, EveryPlaceOnly } from '../locations/place.decorator';

/** E-way bill actions brief (approved 30 Nov 2026): Update vehicle, Extend and Cancel on an e-way bill already made. */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@Controller('admin/edocs')
export class EWayBillActionsController {
	constructor(private readonly actions: EWayBillActionsService) {}

	@AtPlace('order', 'see', 'orderId', 'query')
	@AtPlace('transfer', 'see', 'transferId', 'query')
	@Get('e-way-bills/actions')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'eWayBillActions',
		summary: "An order's or transfer's e-way bill and which of Update vehicle, Extend and Cancel are open now",
	})
	actionsFor(
		@Query(new ZodValidationPipe(EWayBillActionsQuery)) query: EWayBillActionsQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.actions.actionsFor(query, principal);
	}

	@EveryPlaceOnly('see')
	@Get('e-way-bills/ending')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'eWayBillsEnding',
		summary: 'E-way bills ending within a day, or ended within 8 hours, whose goods are still on their way (EW5)',
	})
	ending() {
		return this.actions.ending();
	}

	@AtPlace('eDocument', 'act')
	@Post(':id/e-way-bill/part-b')
	@HttpCode(200)
	@RequirePermissions('edocs.generate')
	@ApiOperation({
		operationId: 'eWayBillPartB',
		summary: 'A new vehicle or transport document for an e-way bill (EW2)',
	})
	partB(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(EWayBillPartBWrite)) body: EWayBillPartBWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.actions.partB(id, body, principal);
	}

	@AtPlace('eDocument', 'act')
	@Post(':id/e-way-bill/extend')
	@HttpCode(200)
	@RequirePermissions('edocs.generate')
	@ApiOperation({ operationId: 'eWayBillExtend', summary: "Extend an e-way bill's validity (EW3)" })
	extend(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(EWayBillExtendWrite)) body: EWayBillExtendWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.actions.extend(id, body, principal);
	}

	@AtPlace('eDocument', 'act')
	@Post(':id/e-way-bill/cancel')
	@HttpCode(200)
	@RequirePermissions('edocs.cancel')
	@ApiOperation({ operationId: 'eWayBillCancel', summary: 'Cancel an e-way bill within 24 hours (EW4)' })
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(EWayBillCancelWrite)) body: EWayBillCancelWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.actions.cancel(id, body, principal);
	}
}

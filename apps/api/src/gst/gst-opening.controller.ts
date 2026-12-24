import { Body, Controller, Get, Header, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GstOpeningQuery, GstOpeningWrite } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { GstOpeningService } from './gst-opening.service';

/** The credit a GSTIN's first GSTR-3B in the app starts from. */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/gst/opening')
export class GstOpeningController {
	constructor(private readonly opening: GstOpeningService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstOpening', summary: 'The credit a GSTIN’s first GSTR-3B here starts from' })
	view(@Query(new ZodValidationPipe(GstOpeningQuery)) query: GstOpeningQuery) {
		return this.opening.view(query);
	}

	@EveryPlaceOnly('act')
	@Post()
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'gstOpeningRecord',
		summary: 'Record the credit ledger after the last return filed elsewhere',
	})
	record(
		@Body(new ZodValidationPipe(GstOpeningWrite)) body: GstOpeningWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.opening.record(body, principal);
	}
}

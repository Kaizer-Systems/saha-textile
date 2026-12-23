import { Body, Controller, Get, Header, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GstLapsedCreditPost, GstLapsedCreditQuery } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GstLapsedCreditService } from './gst-lapsed-credit.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** Audit 2 C-07: credit lost under s.16(4), by GSTIN and GST year, and its write-off, one journal per bill. */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/gst/lapsed-credit')
export class GstLapsedCreditController {
	constructor(private readonly lapsed: GstLapsedCreditService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstLapsedCredit', summary: 'Credit lost under s.16(4) by GSTIN and GST year' })
	list(@Query(new ZodValidationPipe(GstLapsedCreditQuery)) query: GstLapsedCreditQuery) {
		return this.lapsed.list(query);
	}

	@EveryPlaceOnly('act')
	@Post()
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'gstLapsedCreditWriteOff',
		summary: 'Write a bill’s lost GST credit off to an expense',
	})
	writeOff(
		@Body(new ZodValidationPipe(GstLapsedCreditPost)) body: GstLapsedCreditPost,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.lapsed.writeOff(body, principal);
	}
}

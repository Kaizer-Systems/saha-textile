import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GstRatesQuery } from '@saha-textile/contracts';

import { Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GstReturnsService } from './gst-returns.service';

/**
 * Owner lock 12 Dec 2026: the GST rates a bill line can carry, from the RS-GST rule set, for the purchase entry and
 * expense bill forms (which keep no list of their own). Asked with the date the law tests: a supplier's bill date.
 */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@Controller('admin/accounts/gst/rates')
export class GstRatesController {
	constructor(private readonly gst: GstReturnsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['purchase.index', 'accounts.index'])
	@ApiOperation({ operationId: 'gstRates', summary: 'The GST rates in force on a day, from the RS-GST rule set' })
	rates(@Query(new ZodValidationPipe(GstRatesQuery)) query: GstRatesQuery) {
		return this.gst.rates(query);
	}
}

import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GstMonthQuery } from '@saha-textile/contracts';

import { Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GstByMonthService } from './gst-by-month.service';

/** Brief 26 B11: input and output tax by month for a GSTIN. */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/accounts/gst/by-month')
export class GstByMonthController {
	constructor(private readonly gst: GstByMonthService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstByMonth', summary: 'Input and output tax by month for a GSTIN (brief 26 B11)' })
	months(@Query(new ZodValidationPipe(GstMonthQuery)) query: GstMonthQuery) {
		return this.gst.months(query);
	}
}

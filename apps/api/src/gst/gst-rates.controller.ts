import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GstHsnRatesQuery, GstRatesQuery } from '@saha-textile/contracts';

import { Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GstReturnsService } from './gst-returns.service';
import { NotPlaceBound } from '../locations/place.decorator';

/**
 * Owner lock 12 Dec 2026: the GST rates a bill line can carry, from the RS-GST rule set, for the purchase entry and
 * expense bill forms (which keep no list of their own). Asked with the date the law tests: a supplier's bill date.
 */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@NotPlaceBound('GST rates are dated rule data of the whole company')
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

/**
 * Owner lock 12 Dec 2026: the GST rate of each HSN (or SAC) and price band in force on a supplier's bill date, from
 * RS-HSN-RATES, so the purchase entry form's live check and the purchase order form's estimate work a line's rate out
 * as the API does (core `hsnRateOn`).
 */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@NotPlaceBound('HSN rate bands are dated rule data of the whole company')
@Controller('admin/accounts/gst/hsn-rates')
export class GstHsnRatesController {
	constructor(private readonly gst: GstReturnsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['purchase.index', 'purchase_order.index', 'accounts.index'])
	@ApiOperation({ operationId: 'gstHsnRates', summary: 'GST rates by HSN and price band on a day (RS-HSN-RATES)' })
	hsnRates(@Query(new ZodValidationPipe(GstHsnRatesQuery)) query: GstHsnRatesQuery) {
		return this.gst.hsnRates(query);
	}
}

import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DateBoundsQuery, DateBoundsView } from '@saha-textile/contracts';
import type { PlaceReach } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, ResolvePermissions } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Reach, WithinReach } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { DateRulesService } from './date-rules.service';

/**
 * The days a date may hold, for the calendar that is about to show them. One route for every date field: each names the
 * rights of its own screen and its record's kind (`DateRecords`), and the service holds the person to both.
 */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@Controller('admin/date-rules')
export class DateRulesController {
	constructor(private readonly rules: DateRulesService) {}

	@Get('bounds')
	@ResolvePermissions()
	@WithinReach('see')
	@Header('Cache-Control', 'no-store')
	@Returns(DateBoundsView)
	@ApiOperation({ operationId: 'dateBounds', summary: 'The days a date field of a record may hold now' })
	bounds(
		@Query(new ZodValidationPipe(DateBoundsQuery)) query: DateBoundsQuery,
		@Principal() principal: AuthenticatedPrincipal,
		@Reach() reach: PlaceReach,
	): Promise<DateBoundsView> {
		return this.rules.bounds(query, principal, reach);
	}
}

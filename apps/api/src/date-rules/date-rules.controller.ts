import { Body, Controller, Get, Header, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	DateBoundsQuery,
	DateBoundsView,
	DateRulesView,
	DateRulesWrite,
	EmployeeDayRules,
} from '@saha-textile/contracts';
import type { PlaceReach } from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions, ResolvePermissions } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotPlaceBound, Reach, WithinReach } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { DateRulesSettingsService } from './date-rules-settings.service';
import { DateRulesService } from './date-rules.service';
import { PeopleDateRecords } from './records-people';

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

/** Settings › Date rules (Q12): the company's own numbers, with what the law and the books fix shown beside them. */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('the date rules are settings of the whole company')
@Controller('admin/settings/date-rules')
export class DateRulesSettingsController {
	constructor(private readonly settings: DateRulesSettingsService) {}

	@Get()
	@RequirePermissions('setting.index')
	@Header('Cache-Control', 'no-store')
	@Returns(DateRulesView)
	@ApiOperation({ operationId: 'getDateRules', summary: 'The date rules of the company, and those the law fixes' })
	get(): Promise<DateRulesView> {
		return this.settings.view();
	}

	@Put()
	@RequirePermissions('setting.edit')
	@Returns(DateRulesView)
	@ApiOperation({ operationId: 'saveDateRules', summary: 'Save the date rules of the company' })
	save(
		@Body(new ZodValidationPipe(DateRulesWrite)) body: DateRulesWrite,
		@Principal() principal: AuthenticatedPrincipal,
	): Promise<DateRulesView> {
		return this.settings.save(body, principal.userId);
	}
}

/** The ages for work, by the law's own dates: what the employee form judges a joining day and a birth date by. */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound('the ages for work hold for the whole company; payroll keeps its people without a place')
@Controller('admin/payroll/employees/day-rules')
export class EmployeeDayRulesController {
	constructor(private readonly people: PeopleDateRecords) {}

	@Get()
	@RequirePermissions('payroll.edit')
	@Header('Cache-Control', 'no-store')
	@Returns(EmployeeDayRules)
	@ApiOperation({ operationId: 'payrollEmployeeDayRules', summary: 'The ages for work, and India’s day' })
	get(): Promise<EmployeeDayRules> {
		return this.people.dayRules();
	}
}

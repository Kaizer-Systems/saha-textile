import { Body, Controller, Get, Header, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	OfferSmsHoursDraft,
	type OfferSmsHoursPage,
	type OfferSmsHoursPreview,
	OfferSmsHoursWrite,
	type OfferSmsWhen,
	OfferSmsWhenQuery,
	OfferSmsZoneWrite,
	type OfferSmsZones,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, type AuthenticatedPrincipal, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { OfferSmsHoursService } from './offer-sms-hours.service';

/**
 * Settings › Offer SMS hours (brief approved 24 Dec 2026). See Settings pages reads; Change Settings adds hours; the
 * service lets only the Administrator role change a country whose hours are set by law (India).
 */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('when offer SMS go to each country is one setting for the whole company')
@Controller('admin/offer-sms-hours')
export class AdminOfferSmsHoursController {
	constructor(private readonly hours: OfferSmsHoursService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'getOfferSmsHours',
		summary: 'Offer SMS hours by country: every dated row, ended ones too, and the public holiday lists',
	})
	page(@Principal() principal: AuthenticatedPrincipal): Promise<OfferSmsHoursPage> {
		return this.hours.page(principal.userId);
	}

	@Get('when')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'getOfferSmsWhen',
		summary: 'When offer SMS go to one country on one day, in each of its time zones',
	})
	when(@Query(new ZodValidationPipe(OfferSmsWhenQuery)) query: OfferSmsWhenQuery): Promise<OfferSmsWhen> {
		return this.hours.when(query.country, query.day);
	}

	@Post('preview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'previewOfferSmsHours',
		summary: 'What new hours would send, as they are typed; nothing is saved',
	})
	preview(
		@Body(new ZodValidationPipe(OfferSmsHoursDraft)) body: OfferSmsHoursDraft,
		@Principal() principal: AuthenticatedPrincipal,
	): Promise<OfferSmsHoursPreview> {
		return this.hours.preview(body, principal.userId);
	}

	@Post()
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'addOfferSmsHours',
		summary: 'New hours for a country from a date: a new dated row, the row before ends the day before (audited)',
	})
	add(
		@Body(new ZodValidationPipe(OfferSmsHoursWrite)) body: OfferSmsHoursWrite,
		@Principal() principal: AuthenticatedPrincipal,
	): Promise<OfferSmsHoursPage> {
		return this.hours.add(body, principal.userId);
	}

	@Put('zone')
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'setOfferSmsZone',
		summary: 'Set the time zone of a country the standard table has none for (audited)',
	})
	setZone(
		@Body(new ZodValidationPipe(OfferSmsZoneWrite)) body: OfferSmsZoneWrite,
		@Principal() principal: AuthenticatedPrincipal,
	): Promise<OfferSmsZones> {
		return this.hours.setZone(body, principal.userId);
	}
}

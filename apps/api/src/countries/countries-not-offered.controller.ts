import { Body, Controller, Delete, Get, Header, Param, Post, Put, Req, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CountriesNotOfferedResponse, CountryCode, CountryNotOfferedWrite } from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { CountriesNotOfferedService, type CountryListActor } from './countries-not-offered.service';

const codePipe = new ZodValidationPipe(CountryCode);
const writePipe = new ZodValidationPipe(CountryNotOfferedWrite);

/**
 * Settings › Countries we don't offer (owner, 24 Dec 2026). Read with See Settings pages; every change asks Change
 * Settings and answers the whole page again.
 */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('which countries the shop offers is one list for the whole company')
@Controller('admin/countries-not-offered')
export class CountriesNotOfferedController {
	constructor(private readonly countries: CountriesNotOfferedService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@Returns(CountriesNotOfferedResponse)
	@ApiOperation({
		operationId: 'getCountriesNotOffered',
		summary: 'The countries left out of every country and phone-code list, with what uses each today',
	})
	view(): Promise<CountriesNotOfferedResponse> {
		return this.countries.view();
	}

	@Post()
	@RequirePermissions('setting.edit')
	@Returns(CountriesNotOfferedResponse, 201)
	@ApiOperation({ operationId: 'addCountryNotOffered', summary: 'Stop offering a country (audited)' })
	add(
		@Body(writePipe) body: CountryNotOfferedWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<CountriesNotOfferedResponse> {
		return this.countries.add(actorOf(principal, request), body);
	}

	@Put(':code')
	@RequirePermissions('setting.edit')
	@Returns(CountriesNotOfferedResponse)
	@ApiOperation({
		operationId: 'changeCountryNotOffered',
		summary: 'Change a listed country’s note, or list another country in its place (audited)',
	})
	change(
		@Param('code', codePipe) code: string,
		@Body(writePipe) body: CountryNotOfferedWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<CountriesNotOfferedResponse> {
		return this.countries.change(actorOf(principal, request), code, body);
	}

	@Delete(':code')
	@RequirePermissions('setting.edit')
	@Returns(CountriesNotOfferedResponse)
	@ApiOperation({ operationId: 'removeCountryNotOffered', summary: 'Offer a country again (audited)' })
	remove(
		@Param('code', codePipe) code: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<CountriesNotOfferedResponse> {
		return this.countries.remove(actorOf(principal, request), code);
	}
}

function actorOf(principal: AuthenticatedPrincipal | undefined, request: FastifyRequest): CountryListActor {
	if (!principal) throw new UnauthorizedException('Authentication required');
	return { userId: principal.userId, requestId: typeof request.id === 'string' ? request.id : null };
}

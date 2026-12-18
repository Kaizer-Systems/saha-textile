import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	GovCorrectionDecisionWrite,
	GovCorrectionListQuery,
	GovCorrectionPaymentWrite,
	GovCorrectionWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GovCorrectionsService } from './gov-corrections.service';

/**
 * Accounts › Government corrections (E7, E9, E10): the register, one correction with its entries and history, Add a
 * correction, Add a payment and Record the decision. Reading needs accounts.index, changes accounts.post, and the
 * decision accounts.lock.
 */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/gov-corrections')
export class GovCorrectionsController {
	constructor(private readonly corrections: GovCorrectionsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listGovCorrections', summary: 'Government corrections, with every chip counted' })
	list(@Query(new ZodValidationPipe(GovCorrectionListQuery)) query: GovCorrectionListQuery) {
		return this.corrections.list(query);
	}

	@Post()
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'recordGovCorrection',
		summary: 'Add a correction filed with or demanded by the government',
	})
	record(
		@Body(new ZodValidationPipe(GovCorrectionWrite)) body: GovCorrectionWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.corrections.record(body, principal);
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'getGovCorrection', summary: 'One correction with its entries and history' })
	get(@Param('id') id: string) {
		return this.corrections.get(id);
	}

	@Put(':id')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'editGovCorrection', summary: 'Change a correction, its status or its appeal' })
	edit(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GovCorrectionWrite)) body: GovCorrectionWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.corrections.edit(id, body, principal);
	}

	@Post(':id/payments')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'payGovCorrection', summary: 'Add a payment, a payment under protest or a refund' })
	pay(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GovCorrectionPaymentWrite)) body: GovCorrectionPaymentWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.corrections.pay(id, body, principal);
	}

	@Post(':id/decision')
	@HttpCode(200)
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'decideGovCorrection', summary: 'Record the decision on an appeal' })
	decide(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GovCorrectionDecisionWrite)) body: GovCorrectionDecisionWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.corrections.decide(id, body, principal);
	}
}

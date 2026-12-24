import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	GstCalendarQuery,
	GstReturnFiledOutside,
	GstReturnPrepare,
	GstReturnStep,
	GstReversalGroundsQuery,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { GstReturnsService } from './gst-returns.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** GST returns from the books (accounts brief G3, G4). */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/gst/returns')
export class GstReturnsController {
	constructor(private readonly returns: GstReturnsService) {}

	@Get('calendar')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstCalendar', summary: 'A GSTIN’s returns with due dates and status' })
	calendar(@Query(new ZodValidationPipe(GstCalendarQuery)) query: GstCalendarQuery) {
		return this.returns.calendar(query);
	}

	@EveryPlaceOnly('act')
	@Post()
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'gstReturnPrepare', summary: 'Prepare a return from the books' })
	prepare(
		@Body(new ZodValidationPipe(GstReturnPrepare)) body: GstReturnPrepare,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.prepare(body, principal);
	}

	/** Someone who may approve returns records a return filed outside the app; the service asks that permission too. */
	@EveryPlaceOnly('act')
	@Post('filed-outside')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'gstReturnFiledOutside',
		summary: 'Record a return filed outside the app with the figures that were filed',
	})
	filedOutside(
		@Body(new ZodValidationPipe(GstReturnFiledOutside)) body: GstReturnFiledOutside,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.filedOutside(body, principal);
	}

	@Get('reversal-grounds')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstReversalGrounds', summary: 'The grounds input credit can be taken back on' })
	reversalGrounds(@Query(new ZodValidationPipe(GstReversalGroundsQuery)) query: GstReversalGroundsQuery) {
		return this.returns.reversalGrounds(query);
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstReturn', summary: 'A prepared return with its tables and checks' })
	get(@Param('id') id: string) {
		return this.returns.view(id);
	}

	@Get(':id/changes')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'gstReturnChanges', summary: 'What changed in the books since a draft' })
	changes(@Param('id') id: string) {
		return this.returns.changes(id);
	}

	@EveryPlaceOnly('act')
	@Post(':id/step')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'gstReturnStep', summary: 'Accountant checked, or approved by the CA' })
	step(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(GstReturnStep)) body: GstReturnStep,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.step(id, body, principal);
	}
}

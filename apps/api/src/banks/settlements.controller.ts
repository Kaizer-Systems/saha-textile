import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DocumentUndo, SettlementImportWrite, SettlementListQuery } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { SettlementsService } from './settlements.service';
import { AtPlace, EveryPlaceOnly, PlaceNamed } from '../locations/place.decorator';

/** Gateway payouts and courier COD remittances (accounts brief Q10). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/settlements')
export class SettlementsController {
	constructor(private readonly settlements: SettlementsService) {}

	@EveryPlaceOnly('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'settlements', summary: 'Payouts and COD remittances in a period' })
	list(@Query(new ZodValidationPipe(SettlementListQuery)) query: SettlementListQuery) {
		return this.settlements.list(query);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@AtPlace('bankAccount', 'act', 'bankAccountId', 'body')
	@Post('preview')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'settlementPreview',
		summary: 'A payout file’s payouts, matched, before saving',
	})
	preview(@Body(new ZodValidationPipe(SettlementImportWrite)) body: SettlementImportWrite) {
		return this.settlements.preview(body);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@AtPlace('bankAccount', 'act', 'bankAccountId', 'body')
	@Post()
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'settlementImport', summary: 'Import a payout file and post each payout' })
	import(
		@Body(new ZodValidationPipe(SettlementImportWrite)) body: SettlementImportWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.settlements.import(body, principal);
	}

	/** C-13, NB-04: a payout imported by mistake: its entry is turned round and its file can be imported again. */
	@AtPlace('settlement', 'act')
	@Post(':id/undo')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'settlementUndo', summary: 'Undo one imported payout' })
	undo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentUndo)) body: DocumentUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.settlements.undo(id, body, principal);
	}

	@AtPlace('settlement', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'settlement', summary: 'One payout with its rows' })
	get(@Param('id') id: string) {
		return this.settlements.get(id);
	}
}

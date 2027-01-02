import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	PurchaseReturnListQuery,
	PurchaseReturnSend,
	PurchaseReturnSettle,
	PurchaseReturnUpdate,
	PurchaseReturnWrite,
	ReturnableQuery,
	PurchaseReturnListResponse,
	PurchaseReturn,
	ReturnCreditNoteQuery,
	ReturnCreditNoteUse,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { PurchaseLocations } from './purchase-locations';
import { PurchaseReturnsService } from './purchase-returns.service';
import { actorOf } from './purchasing-support';
import { AtPlace, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** Purchase returns and debit notes (r01–r04). */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchase-returns')
export class PurchaseReturnsController {
	constructor(
		private readonly returns: PurchaseReturnsService,
		// V-19: the list shows the returns sent from the reader's locations.
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'listReach'>,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.index')
	@Returns(PurchaseReturnListResponse)
	@ApiOperation({
		operationId: 'listPurchaseReturns',
		summary: 'Returns and debit notes, drafts made by the goods check included',
	})
	async list(
		@Query(new ZodValidationPipe(PurchaseReturnListQuery)) query: PurchaseReturnListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.list(query, await this.places.listReach(principal));
	}

	@AtPlace('purchaseEntry', 'see', 'entryId', 'query')
	@Get('returnable')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.index')
	@ApiOperation({
		operationId: 'returnableLines',
		summary: 'Per entry line: received, returned before, free to return and why',
	})
	returnable(@Query(new ZodValidationPipe(ReturnableQuery)) query: ReturnableQuery) {
		return this.returns.returnable(
			query.entryId,
			query.kind,
			query.holdId ?? null,
			query.excludeReturnId ?? null,
			query.locationId ?? null,
		);
	}

	@AtPlace('purchaseEntry', 'see', 'entryId')
	@Get('for-entry/:entryId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.index')
	@ApiOperation({ operationId: 'purchaseReturnsForEntry', summary: "A purchase entry's returns (its Returns tab)" })
	forEntry(@Param('entryId') entryId: string) {
		return this.returns.forEntry(entryId);
	}

	@AtPlace('purchaseReturn', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.index')
	@Returns(PurchaseReturn)
	@ApiOperation({ operationId: 'getPurchaseReturn', summary: 'One return' })
	get(@Param('id') id: string) {
		return this.returns.get(id);
	}

	@AtPlace('purchaseReturn', 'see')
	@Get(':id/activity')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.index')
	@ApiOperation({ operationId: 'purchaseReturnActivity', summary: 'The audit trail in sentences' })
	activity(@Param('id') id: string) {
		return this.returns.activity(id);
	}

	@AtPlace('purchaseEntry', 'act', 'purchaseEntryId', 'body')
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Post()
	@AddsOnce<PurchaseReturnsController>('purchaseReturn', (returns, { id }) => returns.get(id))
	@HttpCode(200)
	@RequirePermissions('purchase_return.create')
	@Returns(PurchaseReturn)
	@ApiOperation({
		operationId: 'createPurchaseReturn',
		summary: 'A return draft from a posted entry; quantities are capped',
	})
	create(
		@Body(new ZodValidationPipe(PurchaseReturnWrite)) body: PurchaseReturnWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.returns.create(body, actorOf(principal), principal ?? null);
	}

	@AtPlace('purchaseReturn', 'act')
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Put(':id')
	@RequirePermissions('purchase_return.create')
	@Returns(PurchaseReturn)
	@ApiOperation({ operationId: 'updatePurchaseReturn', summary: 'Change a draft return' })
	update(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseReturnUpdate)) body: PurchaseReturnUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.returns.update(id, body, actorOf(principal), principal ?? null);
	}

	@AtPlace('purchaseReturn', 'act')
	@Delete(':id')
	@HttpCode(204)
	@RequirePermissions('purchase_return.create')
	@ApiOperation({ operationId: 'deletePurchaseReturn', summary: 'Delete a draft return' })
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.returns.remove(id, actorOf(principal));
	}

	@AtPlace('purchaseReturn', 'act')
	@Post(':id/send')
	@HttpCode(200)
	@RequirePermissions('purchase_return.send')
	@Returns(PurchaseReturn)
	@ApiOperation({
		operationId: 'sendPurchaseReturn',
		summary: 'Number the debit note, take goods out of stock; never twice',
	})
	send(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseReturnSend)) body: PurchaseReturnSend,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.returns.send(id, body, actorOf(principal), principal ?? null);
	}

	@AtPlace('purchaseReturn', 'see')
	@Get(':id/credit-note')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.settle')
	@Returns(ReturnCreditNoteUse)
	@ApiOperation({
		operationId: 'purchaseReturnCreditNoteUse',
		summary: 'What a supplier credit note already settles: its total, what is left, and each return it covers',
	})
	creditNote(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(ReturnCreditNoteQuery)) query: ReturnCreditNoteQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.returns.creditNoteUse(id, query, principal);
	}

	@AtPlace('purchaseReturn', 'act')
	@Post(':id/settle')
	@AddsOnce<PurchaseReturnsController>('purchaseReturnSettlement', (returns, { params }) =>
		returns.get(String(params['id'])),
	)
	@HttpCode(200)
	@RequirePermissions('purchase_return.settle')
	@Returns(PurchaseReturn)
	@ApiOperation({
		operationId: 'settlePurchaseReturn',
		summary: 'Credit note, refund, later bill or written off; part settlements stay open',
	})
	settle(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseReturnSettle)) body: PurchaseReturnSettle,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.returns.settle(id, body, actorOf(principal), principal);
	}
}

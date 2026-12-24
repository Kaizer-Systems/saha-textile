import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PurchaseReturn, PurchaseReturnWriteOffChecks, PurchaseReturnWriteOffWrite } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { mayPostWhenClosed } from '../ledger/may-post';
import { AtPlace } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { PurchaseReturnWriteOffService } from './purchase-return-write-off.service';

/** "The supplier will not take them back" on a return the goods check made, and its undo. */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchase-returns')
export class PurchaseReturnWriteOffController {
	constructor(private readonly writeOffs: PurchaseReturnWriteOffService) {}

	@AtPlace('purchaseReturn', 'see')
	@Get(':id/write-off')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.settle')
	@Returns(PurchaseReturnWriteOffChecks)
	@ApiOperation({
		operationId: 'purchaseReturnWriteOffChecks',
		summary: 'What writing off a goods check’s return, or undoing that, changes today',
	})
	checks(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.writeOffs.checks(id, mayPostWhenClosed(principal));
	}

	@AtPlace('purchaseReturn', 'act')
	@Post(':id/write-off')
	@HttpCode(200)
	@RequirePermissions('purchase_return.settle')
	@Returns(PurchaseReturn)
	@ApiOperation({
		operationId: 'purchaseReturnWriteOff',
		summary: 'Write off what the goods check kept out: the supplier will not take it back',
	})
	writeOff(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseReturnWriteOffWrite)) body: PurchaseReturnWriteOffWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.writeOffs.writeOff(id, body, principal);
	}

	@AtPlace('purchaseReturn', 'act')
	@Post(':id/write-off/undo')
	@HttpCode(200)
	@RequirePermissions('purchase_return.settle')
	@Returns(PurchaseReturn)
	@ApiOperation({
		operationId: 'purchaseReturnWriteOffUndo',
		summary: 'Undo the write-off of a goods check’s return',
	})
	undo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseReturnWriteOffWrite)) body: PurchaseReturnWriteOffWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.writeOffs.undo(id, body, principal);
	}
}

import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	PurchaseReturn,
	PurchaseReturnUndoChecks,
	PurchaseReturnUndoQuery,
	PurchaseReturnUndoWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { mayPostWhenClosed } from '../ledger/may-post';
import { API_TAGS } from '../openapi-tags';
import { PurchaseReturnUndoService } from './purchase-return-undo.service';
import { AtPlace } from '../locations/place.decorator';

/**
 * B7-ED5: cancel a sent purchase return with nothing settled (the goods never left, or the supplier sent them back).
 * Behind the person who may send returns; the store reach guard covers `/admin/purchase-returns/:id` as for the rest.
 */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchase-returns')
export class PurchaseReturnUndoController {
	constructor(private readonly undos: PurchaseReturnUndoService) {}

	@AtPlace('purchaseReturn', 'see')
	@Get(':id/undo')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_return.send')
	@Returns(PurchaseReturnUndoChecks)
	@ApiOperation({
		operationId: 'purchaseReturnUndoChecks',
		summary: 'What cancelling a sent return checks, for a day',
	})
	checks(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(PurchaseReturnUndoQuery)) query: PurchaseReturnUndoQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.undos.checks(id, query.on, mayPostWhenClosed(principal));
	}

	@AtPlace('purchaseReturn', 'act')
	@Post(':id/undo')
	@HttpCode(200)
	@RequirePermissions('purchase_return.send')
	@Returns(PurchaseReturn)
	@ApiOperation({
		operationId: 'purchaseReturnUndo',
		summary: 'Cancel a sent return with nothing settled: the goods never left, or came back',
	})
	undo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseReturnUndoWrite)) body: PurchaseReturnUndoWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.undos.undo(id, body, principal);
	}
}

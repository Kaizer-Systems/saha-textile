import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReceiptBounced, ReceiptEnteredWrongly } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AtPlace, NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import type { Actor } from './admin-orders.service';
import { ReceiptUndoService } from './receipt-undo.service';

/** Who acts, as the order controller hands them on (the place guard has checked the route's own mark). */
const actorOf = (principal: AuthenticatedPrincipal | undefined): Actor => ({
	id: principal?.userId ?? null,
	name: null,
	...(principal?.reach ? { act: principal.reach.act } : {}),
});

/** "Cheque bounced" and "Receipt entered wrongly" on an order payment a person typed in (audit A-31). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders')
export class OrderPaymentUndoController {
	constructor(private readonly undos: ReceiptUndoService) {}

	@AtPlace('order', 'act')
	@Post(':id/payments/:paymentId/bounced')
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'adminPaymentBounced',
		summary: 'Cheque bounced: a payment typed in by hand that came and failed is turned round on the return day',
	})
	bounced(
		@Param('id') id: string,
		@Param('paymentId') paymentId: string,
		@Body(new ZodValidationPipe(ReceiptBounced)) body: ReceiptBounced,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.undos.paymentBounced(id, paymentId, body, principal, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/payments/:paymentId/entered-wrongly')
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'adminPaymentEnteredWrongly',
		summary: 'Receipt entered wrongly: a payment typed in by hand that never happened is taken back',
	})
	enteredWrongly(
		@Param('id') id: string,
		@Param('paymentId') paymentId: string,
		@Body(new ZodValidationPipe(ReceiptEnteredWrongly)) body: ReceiptEnteredWrongly,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.undos.paymentEnteredWrongly(id, paymentId, body, principal, actorOf(principal));
	}
}

/** The same two actions on a business's receipt on account. */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound(
	'a business’s account is with the company: a receipt on account settled orders whichever location they went from, and taking it back reaches all of them',
)
@Controller('admin/businesses')
export class BusinessReceiptUndoController {
	constructor(private readonly undos: ReceiptUndoService) {}

	@Post(':id/receipts/:receiptId/bounced')
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'businessReceiptBounced',
		summary: 'Cheque bounced: a receipt on account whose money came and failed is turned round on the return day',
	})
	bounced(
		@Param('id') id: string,
		@Param('receiptId') receiptId: string,
		@Body(new ZodValidationPipe(ReceiptBounced)) body: ReceiptBounced,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.undos.receiptBounced(id, receiptId, body, principal, actorOf(principal));
	}

	@Post(':id/receipts/:receiptId/entered-wrongly')
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'businessReceiptEnteredWrongly',
		summary: 'Receipt entered wrongly: a receipt on account that never happened is taken back whole',
	})
	enteredWrongly(
		@Param('id') id: string,
		@Param('receiptId') receiptId: string,
		@Body(new ZodValidationPipe(ReceiptEnteredWrongly)) body: ReceiptEnteredWrongly,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.undos.receiptEnteredWrongly(id, receiptId, body, principal, actorOf(principal));
	}
}

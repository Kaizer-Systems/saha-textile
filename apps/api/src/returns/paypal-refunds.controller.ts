import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaypalRefundWrite } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { PaypalRefundsService } from './paypal-refunds.service';
import { AtPlace } from '../locations/place.decorator';

/** "Refunded in PayPal" (wallet brief W11): staff record a refund made inside PayPal, for the books only. */
@ApiTags(API_TAGS.payments)
@Audience('admin')
@Controller('admin/orders')
export class PaypalRefundsController {
	constructor(private readonly refunds: PaypalRefundsService) {}

	@AtPlace('order', 'see')
	@Get(':id/paypal-refunds')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({ operationId: 'listPaypalRefunds', summary: 'Refunds staff recorded as made inside PayPal' })
	list(@Param('id') id: string) {
		return this.refunds.listForOrder(id);
	}

	@AtPlace('order', 'act')
	@Post(':id/paypal-refunds')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'recordPaypalRefund',
		summary: 'Record a refund, dispute or chargeback made in PayPal',
	})
	record(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaypalRefundWrite)) body: PaypalRefundWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.refunds.record(id, body, principal?.userId ?? null);
	}
}

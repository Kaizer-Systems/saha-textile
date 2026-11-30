import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	PaymentChoicesQuery,
	PaymentProvidersQuery,
	PaymentMethodBankClear,
	PaymentMethodBankWrite,
	PaymentMethodEdit,
	PaymentMethodWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { PaymentMethodsService } from './payment-methods.service';

const actor = (principal: AuthenticatedPrincipal | undefined) => principal?.userId ?? null;

/**
 * Settings › Payment methods (brief 26 revision 9): reading needs `setting.index`, changes `setting.edit`. The lists a
 * payment screen offers are open to any admin who can reach that screen.
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/payment-methods')
export class AdminPaymentMethodsController {
	constructor(private readonly methods: PaymentMethodsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'listPaymentMethods', summary: 'Payment methods and what is inside each (F1)' })
	view() {
		return this.methods.view();
	}

	@Get('choices')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'paymentChoices',
		summary: 'The methods and instruments a payment screen offers (F3, F4)',
	})
	choices(@Query(new ZodValidationPipe(PaymentChoicesQuery)) query: PaymentChoicesQuery) {
		return this.methods.choices(query);
	}

	@Get('providers')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'paymentProviders',
		summary: 'Card machine providers or couriers whose payouts are imported (F5)',
	})
	providers(@Query(new ZodValidationPipe(PaymentProvidersQuery)) query: PaymentProvidersQuery) {
		return this.methods.providers(query.kind);
	}

	@Post()
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'addPaymentMethod', summary: 'Add a method, or a row inside one (F2)' })
	add(
		@Body(new ZodValidationPipe(PaymentMethodWrite)) body: PaymentMethodWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.add(body, actor(principal));
	}

	@Post(':id')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'editPaymentMethod', summary: 'Save a row, or move it (F2)' })
	edit(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodEdit)) body: PaymentMethodEdit,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.edit(id, body, actor(principal));
	}

	@Post(':id/bank')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'setPaymentMethodBank', summary: 'The bank a row pays into, from a day (F2)' })
	setBank(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodBankWrite)) body: PaymentMethodBankWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.setBank(id, body, actor(principal));
	}

	@Post(':id/bank/clear')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'clearPaymentMethodBank', summary: 'Take the bank from the level above again (F2)' })
	clearBank(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodBankClear)) body: PaymentMethodBankClear,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.clearBank(id, body.version, actor(principal));
	}

	@Post(':id/remove')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'removePaymentMethod', summary: 'Remove a row no payment used (F1)' })
	remove(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.methods.remove(id, actor(principal));
	}
}

import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	PaymentChoicesQuery,
	PaymentProvidersQuery,
	PaymentMethodBankClear,
	PaymentMethodBankWrite,
	PaymentMethodEdit,
	PaymentMethodFeesWrite,
	PaymentMethodWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { PaymentMethodsService } from './payment-methods.service';
import { NotPlaceBound, WithinReach } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

const actor = (principal: AuthenticatedPrincipal | undefined) => principal?.userId ?? null;

/**
 * Settings › Payment methods (brief 26 revision 9): reading needs `setting.index`, changes `setting.edit`. The lists a
 * payment screen offers are open to any admin who can reach that screen. Revision 11 (L3): a store manager sees and
 * changes only the rows at their own stores.
 */
@ApiTags(API_TAGS.payments)
@Audience('admin')
@WithinReach('act')
@Controller('admin/payment-methods')
export class AdminPaymentMethodsController {
	constructor(private readonly methods: PaymentMethodsService) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'listPaymentMethods', summary: 'Payment methods and what is inside each' })
	async view(@Principal() principal?: AuthenticatedPrincipal) {
		return this.methods.view(new Date(), await this.methods.who(principal));
	}

	@WithinReach('see')
	@Get('choices')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'paymentChoices',
		summary: 'The methods and instruments a payment screen offers (F3, F4)',
	})
	choices(@Query(new ZodValidationPipe(PaymentChoicesQuery)) query: PaymentChoicesQuery) {
		return this.methods.choices(query);
	}

	@NotPlaceBound('the list of payment providers the product knows; nothing of ours is read')
	@Get('providers')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'paymentProviders',
		summary: 'Card machine providers or couriers whose payouts are imported',
	})
	providers(@Query(new ZodValidationPipe(PaymentProvidersQuery)) query: PaymentProvidersQuery) {
		return this.methods.providers(query.kind);
	}

	@Post()
	@AddsOnce<AdminPaymentMethodsController>('paymentMethod', async ({ methods }, { id, principal }) =>
		methods.added(id, await methods.who(principal)),
	)
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'addPaymentMethod', summary: 'Add a method, or a row inside one' })
	async add(
		@Body(new ZodValidationPipe(PaymentMethodWrite)) body: PaymentMethodWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.add(body, actor(principal), new Date(), await this.methods.who(principal));
	}

	@Post(':id')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'editPaymentMethod', summary: 'Save a row, or move it' })
	async edit(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodEdit)) body: PaymentMethodEdit,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.edit(id, body, actor(principal), new Date(), await this.methods.who(principal));
	}

	@Post(':id/fees')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'setPaymentMethodFees', summary: 'Who sends its fee invoices, where charges go' })
	async fees(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodFeesWrite)) body: PaymentMethodFeesWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.setFees(id, body, actor(principal), new Date(), await this.methods.who(principal));
	}

	@Post(':id/bank')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'setPaymentMethodBank', summary: 'The bank a row pays into, from a day' })
	async setBank(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodBankWrite)) body: PaymentMethodBankWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.setBank(id, body, actor(principal), new Date(), await this.methods.who(principal));
	}

	@Post(':id/bank/clear')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'clearPaymentMethodBank', summary: 'Take the bank from the level above again' })
	async clearBank(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentMethodBankClear)) body: PaymentMethodBankClear,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.methods.clearBank(
			id,
			body.version,
			actor(principal),
			new Date(),
			await this.methods.who(principal),
		);
	}

	@Post(':id/remove')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'removePaymentMethod', summary: 'Remove a row no payment used' })
	async remove(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.methods.remove(id, actor(principal), new Date(), await this.methods.who(principal));
	}
}

import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AccountMoneyWrite,
	AdvanceUseWrite,
	Id,
	PartyOpeningPayWrite,
	PartyOpeningUndoWrite,
	PartyOpeningWrite,
} from '@saha-textile/contracts';

import { AccountMoneyService } from './account-money.service';
import { actorOf } from '../admin-orders/admin-orders.controller';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { EveryPlaceOnly } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { AdvanceUsesService } from './advance-uses.service';
import { PartyOpeningsService } from './party-openings.service';

/**
 * A customer's and a supplier's opening balances, on the supplier page and the business page: bills still unpaid when
 * the books started, and money paid ahead by either side.
 */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/businesses')
export class PartyOpeningsController {
	constructor(
		private readonly openings: PartyOpeningsService,
		private readonly money: AccountMoneyService,
	) {}

	@EveryPlaceOnly('see')
	@Get(':id/openings')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'partyOpenings',
		summary: 'What a customer or supplier owed, was owed or had paid ahead when the books started, bill by bill',
	})
	list(@Param('id') id: string) {
		return this.openings.list(id);
	}

	@EveryPlaceOnly('act')
	@Post(':id/openings')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'partyOpeningAdd',
		summary: 'Enter an opening bill or advance, on the day before the books start',
	})
	add(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PartyOpeningWrite)) body: PartyOpeningWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.openings.add(id, body, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/openings/:openingId/undo')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'partyOpeningUndo',
		summary: 'Undo an opening balance entered wrongly, while nothing was settled on it',
	})
	undo(
		@Param('id') id: string,
		@Param('openingId', new ZodValidationPipe(Id)) openingId: string,
		@Body(new ZodValidationPipe(PartyOpeningUndoWrite)) body: PartyOpeningUndoWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.openings.undo(id, openingId, body, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/openings/:openingId/pay')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'partyOpeningPay', summary: 'Pay a supplier’s opening bill, with a payment voucher' })
	pay(
		@Param('id') id: string,
		@Param('openingId', new ZodValidationPipe(Id)) openingId: string,
		@Body(new ZodValidationPipe(PartyOpeningPayWrite)) body: PartyOpeningPayWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.openings.pay(id, openingId, body, principal);
	}

	@EveryPlaceOnly('see')
	@Get(':id/account-money')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('business.settle')
	@ApiOperation({
		operationId: 'accountMoney',
		summary: 'A customer’s money lying on their account, and the orders and opening bills it can go on',
	})
	accountMoney(@Param('id') id: string) {
		return this.money.of(id);
	}

	@EveryPlaceOnly('act')
	@Post(':id/account-money')
	@RequirePermissions('business.settle')
	@ApiOperation({
		operationId: 'accountMoneyUse',
		summary: 'Put a customer’s account money on their orders and opening bills',
	})
	useAccountMoney(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AccountMoneyWrite)) body: AccountMoneyWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.money.use(id, body, actorOf(principal));
	}

	@EveryPlaceOnly('act')
	@Post(':id/account-money/:documentId/undo')
	@HttpCode(200)
	@RequirePermissions('business.settle')
	@ApiOperation({ operationId: 'accountMoneyUndo', summary: 'Take account money off the orders it was put on' })
	undoAccountMoney(
		@Param('id') id: string,
		@Param('documentId', new ZodValidationPipe(Id)) documentId: string,
		@Body(new ZodValidationPipe(PartyOpeningUndoWrite)) body: PartyOpeningUndoWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.money.undo(id, documentId, body.reason, actorOf(principal));
	}
}

/** A supplier's advance set against a purchase entry or an opening bill, on the supplier page. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/suppliers')
export class AdvanceUsesController {
	constructor(private readonly uses: AdvanceUsesService) {}

	@EveryPlaceOnly('act')
	@Post(':id/advance-uses')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'supplierAdvanceUse',
		summary: 'Set a purchase entry or an opening bill against the advance a supplier holds',
	})
	use(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AdvanceUseWrite)) body: AdvanceUseWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.uses.use(id, body, principal);
	}

	@EveryPlaceOnly('act')
	@Post(':id/advance-uses/:useId/undo')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'supplierAdvanceUseUndo',
		summary: 'Undo a set-off against the advance: the bill is owed again and the supplier holds the money again',
	})
	undo(
		@Param('id') id: string,
		@Param('useId', new ZodValidationPipe(Id)) useId: string,
		@Body(new ZodValidationPipe(PartyOpeningUndoWrite)) body: PartyOpeningUndoWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.uses.undo(id, useId, body, principal);
	}
}

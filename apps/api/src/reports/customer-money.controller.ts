import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { API_TAGS } from '../openapi-tags';
import { CustomerMoneyService } from './customer-money.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** "Customer money we hold" (Order to Invoice brief, picture 20), in Accounts › Reports. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/reports')
export class CustomerMoneyController {
	constructor(private readonly money: CustomerMoneyService) {}

	@Get('customer-money')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'reportCustomerMoney', summary: 'Every customer’s money we hold, tied to the books' })
	report(@Principal() principal?: AuthenticatedPrincipal) {
		return this.money.report(principal);
	}
}

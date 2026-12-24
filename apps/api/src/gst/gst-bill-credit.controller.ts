import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audience, RequirePermissions } from '../auth/session.guard';
import { AtPlace } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { CreditReturns } from './credit-returns';

/**
 * Whether a filed or approved GSTR-3B claimed a bill's input tax, for the pop-up that cancels the bill: cancelling it
 * gives that credit back in the next return, which the person is told before they confirm.
 */
@ApiTags(API_TAGS.gst)
@Audience('admin')
@Controller('admin/accounts/gst/bill-credit')
export class GstBillCreditController {
	constructor(private readonly credits: CreditReturns) {}

	@Get('purchase-entry/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['purchase.index', 'accounts.index'])
	@AtPlace('purchaseEntry', 'see')
	@ApiOperation({ operationId: 'gstPurchaseCredit', summary: 'The credit a GST return claimed on a purchase entry' })
	purchase(@Param('id') id: string) {
		return this.credits.onBill(id);
	}

	@Get('expense-bill/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@AtPlace('expenseBill', 'see')
	@ApiOperation({ operationId: 'gstExpenseCredit', summary: 'The credit a GST return claimed on an expense bill' })
	expense(@Param('id') id: string) {
		return this.credits.onExpenseBill(id);
	}
}

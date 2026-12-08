import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PayPageWalletPay, type PayPageWallet, type PayPageWalletResult } from '@saha-textile/contracts';

import { Public } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { PayPageWalletService } from './pay-page-wallet.service';

/**
 * The pay page's wallet step (delivery charges brief Q7): the link is the key, as for the pay page itself
 * (sahatextile.com/pay/<token>); the wallet it shows can only pay that same customer's order.
 */
@ApiTags(API_TAGS.checkout)
@Controller('storefront/pay')
export class PayPageWalletController {
	constructor(private readonly wallet: PayPageWalletService) {}

	@Get(':token/wallet')
	@Public()
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'getPayPageWallet', summary: 'The wallet step for a payment link' })
	view(@Param('token') token: string): Promise<PayPageWallet> {
		return this.wallet.view(token);
	}

	@Post(':token/wallet')
	@Public()
	@HttpCode(200)
	@ApiOperation({ operationId: 'payWithWalletOnPayPage', summary: 'Pay a payment link with the wallet ticked' })
	pay(
		@Param('token') token: string,
		@Body(new ZodValidationPipe(PayPageWalletPay)) body: PayPageWalletPay,
	): Promise<PayPageWalletResult> {
		return this.wallet.pay(token, body);
	}
}

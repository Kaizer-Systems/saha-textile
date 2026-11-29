import { Controller, Get, Header, Param, Query, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WalletListQuery, type WalletView } from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, Audience, RequirePermissions } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { WalletService } from './wallet.service';

/** The signed-in shopper's own wallet (My account › Wallet). The customer is the session; no id in the route. */
@ApiTags(API_TAGS.storefrontAccount)
@Controller('storefront/wallet')
@Audience('storefront')
export class StorefrontWalletController {
	constructor(private readonly wallet: WalletService) {}

	@Get()
	@Header('Cache-Control', 'private, no-store')
	@ApiOperation({ operationId: 'getMyWallet', summary: 'Your shop wallet: the balance and its entries' })
	view(
		@Query(new ZodValidationPipe(WalletListQuery)) query: WalletListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<WalletView> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return this.wallet.view(principal.userId, query);
	}
}

/** A customer's wallet on their admin page: read only; it moves only through refunds and orders. */
@ApiTags(API_TAGS.auth)
@Audience('admin')
@Controller('admin/customers')
export class AdminWalletController {
	constructor(private readonly wallet: WalletService) {}

	@Get(':id/wallet')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('customer.index')
	@ApiOperation({
		operationId: 'getCustomerWallet',
		summary: 'A customer’s shop wallet: the balance and its entries',
	})
	view(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(WalletListQuery)) query: WalletListQuery,
	): Promise<WalletView> {
		return this.wallet.view(id, query);
	}
}

import { Module } from '@nestjs/common';

import { AdminBusinessWalletController, AdminWalletController, StorefrontWalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

/** The customer wallet (owner, 29 Nov 2026). */
@Module({
	controllers: [StorefrontWalletController, AdminWalletController, AdminBusinessWalletController],
	providers: [WalletService],
	exports: [WalletService],
})
export class WalletModule {}

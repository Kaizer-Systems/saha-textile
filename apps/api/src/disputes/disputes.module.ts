import { Module } from '@nestjs/common';

import { LedgerModule } from '../ledger/ledger.module';
import { ReturnsModule } from '../returns/returns.module';
import { WalletModule } from '../wallet/wallet.module';
import { PaymentDisputesController } from './payment-disputes.controller';
import { PaymentDisputesService } from './payment-disputes.service';

/** Payment disputes and chargebacks (30 Nov 2026). */
@Module({
	imports: [LedgerModule, WalletModule, ReturnsModule],
	controllers: [PaymentDisputesController],
	providers: [PaymentDisputesService],
	exports: [PaymentDisputesService],
})
export class DisputesModule {}

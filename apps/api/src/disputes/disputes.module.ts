import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { DocumentsModule } from '../documents/documents.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { ReturnsModule } from '../returns/returns.module';
import { WalletModule } from '../wallet/wallet.module';
import { DisputeCheck } from './dispute-check';
import { PaymentDisputesController } from './payment-disputes.controller';
import { PaymentDisputesService } from './payment-disputes.service';

/** Payment disputes and chargebacks (30 Nov 2026). */
@Module({
	// The gateways (for the dispute check) come from the admin orders module.
	imports: [LedgerModule, WalletModule, ReturnsModule, AdminOrdersModule, OrdersSetupModule, DocumentsModule],
	controllers: [PaymentDisputesController],
	providers: [PaymentDisputesService, DisputeCheck],
	exports: [PaymentDisputesService],
})
export class DisputesModule {}

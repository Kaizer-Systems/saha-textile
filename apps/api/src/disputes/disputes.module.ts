import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { CashModule } from '../cash/cash.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { ReturnsModule } from '../returns/returns.module';
import { WalletModule } from '../wallet/wallet.module';
import { DisputeCheck } from './dispute-check';
import { PaymentDisputesController } from './payment-disputes.controller';
import { PaymentDisputesService } from './payment-disputes.service';
import { RefundReask } from './refund-reask';

/** Payment disputes and chargebacks (30 Nov 2026). */
@Module({
	// The gateways (for the dispute check) come from the admin orders module. LocationsModule: the Worklist's rows for
	// refunds with no answer follow the store access of whoever reads them.
	imports: [
		LedgerModule,
		WalletModule,
		ReturnsModule,
		AdminOrdersModule,
		OrdersSetupModule,
		DocumentsModule,
		LocationsModule,
		// A-65: cash paid back after a lost dispute, against the limit on cash from one person.
		CashModule,
		// Part 9: the days of a dispute.
		DateRulesModule,
	],
	controllers: [PaymentDisputesController],
	// RefundReask (audit L-09): the timed re-ask of refunds still waiting for their gateway, and their Worklist rows.
	providers: [PaymentDisputesService, DisputeCheck, RefundReask],
	exports: [PaymentDisputesService],
})
export class DisputesModule {}

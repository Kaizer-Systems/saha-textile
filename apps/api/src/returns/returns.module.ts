import { Module } from '@nestjs/common';

import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { DocumentsModule } from '../documents/documents.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { WalletModule } from '../wallet/wallet.module';
import { PaypalRefundsController } from './paypal-refunds.controller';
import { PaypalRefundsService } from './paypal-refunds.service';
import { CancelAndRefundController, RefundVouchersController } from './refund-vouchers.controller';
import { RefundVouchersService } from './refund-vouchers.service';
import { SetOffService } from './set-off.service';
import { CreditNotesController, ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';

/** Returns, credit notes and debit notes (accounts brief B), refund vouchers (C), and refunds made in PayPal (W11). */
@Module({
	imports: [LedgerModule, OrdersSetupModule, DocumentsModule, AdminOrdersModule, WalletModule],
	controllers: [
		ReturnsController,
		CreditNotesController,
		CancelAndRefundController,
		RefundVouchersController,
		PaypalRefundsController,
	],
	providers: [ReturnsService, RefundVouchersService, PaypalRefundsService, SetOffService],
	exports: [ReturnsService, RefundVouchersService, SetOffService],
})
export class ReturnsModule {}

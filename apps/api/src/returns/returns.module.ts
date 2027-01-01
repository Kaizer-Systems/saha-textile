import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { AdminOrdersModule } from '../admin-orders/admin-orders.module';
import { CashModule } from '../cash/cash.module';
import { CommissionModule } from '../commission/commission.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { LedgerModule } from '../ledger/ledger.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { WalletModule } from '../wallet/wallet.module';
import { GiftCardsModule } from '../gift-cards/gift-cards.module';
import { GstModule } from '../gst/gst.module';
import { GiftCardBuyerRefundController, GiftCardBuyerRefundService } from './gift-card-buyer-refund';
import { PaypalRefundsController } from './paypal-refunds.controller';
import { PaypalRefundsService } from './paypal-refunds.service';
import { CancelAndRefundController, RefundVouchersController } from './refund-vouchers.controller';
import { RefundVouchersService } from './refund-vouchers.service';
import { SetOffService } from './set-off.service';
import { CreditNotesController, ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';

/** Returns, credit notes and debit notes (accounts brief B), refund vouchers (C), and refunds made in PayPal (W11). */
@Module({
	imports: [
		LedgerModule,
		OrdersSetupModule,
		DocumentsModule,
		AdminOrdersModule,
		// R4-18: a refund in cash leaves only a cash box of the person's own locations (`CashPayments`).
		CashModule,
		// Salesman and commission brief (S7): a credit note takes back, or gives back, its bill's commission.
		CommissionModule,
		WalletModule,
		GiftCardsModule,
		// A-73: which locations share the invoice's GST registration, for a return handed in at another store.
		GstModule,
		// The s.34(2) credit-note limit is read from RS-GST.
		AccountsTemplatesModule,
		// Part 9: the days of a refund made in PayPal and of the courier's money.
		DateRulesModule,
	],
	controllers: [
		ReturnsController,
		CreditNotesController,
		CancelAndRefundController,
		RefundVouchersController,
		PaypalRefundsController,
		GiftCardBuyerRefundController,
	],
	providers: [ReturnsService, RefundVouchersService, PaypalRefundsService, SetOffService, GiftCardBuyerRefundService],
	exports: [ReturnsService, RefundVouchersService, SetOffService],
})
export class ReturnsModule {}

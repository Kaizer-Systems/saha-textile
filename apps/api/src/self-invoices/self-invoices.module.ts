import { Module } from '@nestjs/common';

import { AccountsTemplatesModule } from '../accounts-templates/accounts-templates.module';
import { CashModule } from '../cash/cash.module';
import { DateRulesModule } from '../date-rules/date-rules.module';
import { DocumentsModule } from '../documents/documents.module';
import { LedgerModule } from '../ledger/ledger.module';
import { LocationsModule } from '../locations/locations.module';
import { OrdersSetupModule } from '../orders-setup/orders-setup.module';
import { PurchasingModule } from '../purchasing/purchasing.module';
import {
	PaymentVouchersController,
	PurchasePaymentVouchersController,
	SelfInvoicesController,
} from './self-invoices.controller';
import { SelfInvoicesService } from './self-invoices.service';

/** Self-invoices and payment vouchers (accounts brief D, decision D5). */
@Module({
	imports: [
		AccountsTemplatesModule,
		// The cash a payment leaves, and the limit on cash to one person in a day.
		CashModule,
		DateRulesModule,
		DocumentsModule,
		LedgerModule,
		LocationsModule,
		OrdersSetupModule,
		PurchasingModule,
	],
	controllers: [SelfInvoicesController, PaymentVouchersController, PurchasePaymentVouchersController],
	providers: [SelfInvoicesService],
})
export class SelfInvoicesModule {}
